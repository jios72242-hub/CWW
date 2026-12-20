import fs from 'node:fs';
import * as nodeModule from 'node:module';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { FixedStepLoop } from '../src/server/fixedStepLoop.ts';
import { negotiatePermessageDeflate, SeaWsServer } from '../src/server/wsServer.ts';
import { LocalLoopbackTransport } from '../src/client/net/transport.ts';
import { SnapshotInterpolator } from '../src/client/net/interpolator.ts';
import {
  normalizeRoomCode,
  parseClientMessage,
  PROTOCOL_VERSION,
  type ServerMessage
} from '../src/shared/protocol/messages.ts';
import { SnapshotDecoder, SnapshotEncoder } from '../src/shared/protocol/snapshotCodec.ts';
import {
  applyShelterHot,
  roundFloatReplacer,
  roundHotReplacer,
  splitShelterForWire
} from '../src/shared/protocol/snapshotWire.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { tryAddCaptive } from '../src/shared/sim/powerSystem.ts';
import { placeBuilding } from '../src/shared/sim/shelterSim.ts';
import type { AuthoritativeWorldSnapshot, BuildingKind, ItemId, ShelterState } from '../src/shared/types.ts';

type SnapshotMsg = Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }>;

const hello = (authToken: string, extra: Record<string, unknown> = {}) => ({
  type: 'HELLO',
  protocolVersion: PROTOCOL_VERSION,
  authToken,
  playerName: '架构测试',
  avatar: 'orange_diver',
  ...extra
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A shelter with buildings, captives and the defense loop running, like a mid-game save. */
function makeBusyRoom(core: AuthoritativeServerCore, token: string): { pid: string; code: string; shelter: ShelterState } {
  const pid = core.handleRawPacket(null, hello(token, { createRoom: true }))!;
  const code = core.getSession(pid)!.roomCode;
  const shelter = core.getRoomSave(code)!.shelter;
  shelter.tutorial.completed = true;
  for (const itemId of ['driftwood', 'polymer_scrap', 'scrap_alloy', 'rope_bundle', 'glass_shard', 'copper_wire']) {
    shelter.storage.push({ itemId: itemId as ItemId, qty: 200 });
  }
  const spots = [[1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [0, 2], [-2, 0], [0, -2]];
  const kinds: BuildingKind[] = ['water_purifier', 'salt_rack', 'fishing_net', 'crop_planter', 'storage_chest', 'dormitory'];
  for (const kind of kinds) {
    for (const [gx, gz] of spots) {
      if (placeBuilding(shelter, kind, gx, gz).ok) break;
    }
  }
  tryAddCaptive(shelter, '阿海', 1);
  tryAddCaptive(shelter, '阿山', 2);
  return { pid, code, shelter };
}

/** Deep equality where numbers may differ by wire rounding (2 decimals on the hot path). */
function expectWireEqual(actual: unknown, expected: unknown, path = 'shelter'): void {
  if (typeof expected === 'number') {
    expect(typeof actual, path).toBe('number');
    expect(Math.abs((actual as number) - expected), path).toBeLessThanOrEqual(0.0051);
    return;
  }
  if (expected === null || typeof expected !== 'object') {
    expect(actual, path).toEqual(expected);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), path).toBe(true);
    expect((actual as unknown[]).length, `${path}.length`).toBe(expected.length);
    expected.forEach((v, i) => expectWireEqual((actual as unknown[])[i], v, `${path}[${i}]`));
    return;
  }
  const a = actual as Record<string, unknown>;
  const e = expected as Record<string, unknown>;
  expect(Object.keys(a).sort(), path).toEqual(Object.keys(e).sort());
  for (const k of Object.keys(e)) expectWireEqual(a[k], e[k], `${path}.${k}`);
}

const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('P0-1 · shelter wire: structure is sent rarely, per-tick fields every frame', () => {
  it('structure + hot columns rebuild the exact shelter', () => {
    const core = new AuthoritativeServerCore();
    const { code, shelter } = makeBusyRoom(core, 'arch_roundtrip');
    for (let i = 0; i < 400; i++) core.stepTick(0.05);
    expect(shelter.buildings.length).toBeGreaterThan(2);
    expect(shelter.captives?.length ?? 0).toBeGreaterThan(0);

    const { struct, hot } = splitShelterForWire(shelter);
    const rebuilt = JSON.parse(JSON.stringify(struct, roundFloatReplacer)) as ShelterState;
    expect(applyShelterHot(rebuilt, JSON.parse(JSON.stringify(hot, roundHotReplacer)))).toBe(true);
    expectWireEqual(rebuilt, plain(core.getRoomSave(code)!.shelter));
  });

  it('a busy shelter with a fish wave re-sends its structure only on real changes', () => {
    const core = new AuthoritativeServerCore();
    const { code } = makeBusyRoom(core, 'arch_churn');
    const versions = new Set<number>();
    for (let i = 0; i < 1200; i++) {
      core.stepTick(0.05);
      versions.add(core.getShelterWire(code)!.version);
    }
    // Before the split the version moved on every one of these 1200 ticks.
    expect(versions.size).toBeLessThan(20);
  });

  it('a wire-v2 peer decodes the same shelter the server holds, frame after frame', () => {
    const encoder = new SnapshotEncoder(false);
    const decoder = new SnapshotDecoder();
    let texts = 0;
    let structTexts = 0;
    let latest: SnapshotMsg | null = null;
    const core: AuthoritativeServerCore = new AuthoritativeServerCore({
      sender: (_pid, msg) => {
        const text = encoder.encode(msg, (c) => core.getShelterWire(c), Date.now());
        if (msg.type === 'WORLD_SNAPSHOT') {
          texts += 1;
          if (text.includes('"tiles":[')) structTexts += 1;
        }
        const decoded = decoder.decode(text);
        if (decoded?.type === 'WORLD_SNAPSHOT') latest = decoded;
      }
    });
    const raw = hello('arch_codec', { createRoom: true, shelterWire: 2 });
    encoder.onHello(raw);
    const { code } = makeBusyRoom(core, 'arch_codec');
    for (let i = 1; i <= 400; i++) {
      core.stepTick(0.05);
      if (i % 50 === 0) {
        expect(latest).not.toBeNull();
        expectWireEqual(plain(latest!.snapshot.shelter), plain(core.getRoomSave(code)!.shelter));
      }
    }
    expect(decoder.misalignedFrames).toBe(0);
    expect(structTexts / texts).toBeLessThan(0.05);
  });

  it('peers that never announced wire v2 keep getting complete snapshots', () => {
    const encoder = new SnapshotEncoder(false);
    const decoder = new SnapshotDecoder();
    const shelters: ShelterState[] = [];
    const core: AuthoritativeServerCore = new AuthoritativeServerCore({
      sender: (_pid, msg) => {
        if (msg.type !== 'WORLD_SNAPSHOT') return;
        const text = encoder.encode(msg, (c) => core.getShelterWire(c), Date.now());
        expect(text).toContain('"tiles":[');
        const decoded = decoder.decode(text) as SnapshotMsg | null;
        shelters.push(decoded!.snapshot.shelter);
      }
    });
    encoder.onHello(hello('arch_legacy', { supportsDeltaShelter: true }));
    makeBusyRoom(core, 'arch_legacy');
    for (let i = 0; i < 10; i++) core.stepTick(0.05);
    expect(shelters.length).toBeGreaterThan(5);
  });

  it('a decoder that joined mid-stream waits for the structure instead of inventing a shelter', () => {
    const encoder = new SnapshotEncoder(true);
    const texts: string[] = [];
    const core: AuthoritativeServerCore = new AuthoritativeServerCore({
      sender: (_pid, msg) => {
        if (msg.type === 'WORLD_SNAPSHOT') texts.push(encoder.encode(msg, (c) => core.getShelterWire(c), Date.now()));
      }
    });
    makeBusyRoom(core, 'arch_midstream');
    for (let i = 0; i < 5; i++) core.stepTick(0.05);
    const late = new SnapshotDecoder();
    expect(late.decode(texts[texts.length - 1])).toBeNull();
  });
});

describe('P1-5 / P1-6 · single-player uses the same codec and interpolates', () => {
  it('the local loopback hands out copies, never live server state', () => {
    const transport = new LocalLoopbackTransport();
    const snaps: SnapshotMsg[] = [];
    transport.onMessage((m) => {
      if (m.type === 'WORLD_SNAPSHOT') snaps.push(m);
    });
    transport.connect({ authToken: 'arch_local_copy', playerName: '单机', avatar: 'orange_diver', roomCode: 'ARCH01' });
    transport.send({ type: 'RAID_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_RAID', withBots: false });
    for (let i = 0; i < 6; i++) transport.stepLocal(0.05);

    const core = (transport as unknown as { core: AuthoritativeServerCore }).core;
    const live = core.getRoomSave('ARCH01')!.shelter;
    const a = snaps[snaps.length - 2].snapshot;
    const b = snaps[snaps.length - 1].snapshot;
    expect(b.raid).not.toBeNull();
    expect(b.raid!.players[0]).not.toBe(a.raid!.players[0]);
    expect(b.shelter).not.toBe(live);

    const storageBefore = live.storage.length;
    b.shelter.storage.length = 0;
    b.raid!.players[0].x = 9999;
    transport.stepLocal(0.05);
    expect(live.storage.length).toBe(storageBefore);
    expect(snaps[snaps.length - 1].snapshot.raid!.players[0].x).not.toBe(9999);
  });

  it('interpolates pirates and sharks even when snapshots share the entity objects', () => {
    const pirate = { uid: 'pir1', x: 0, z: 0, facingAngle: 0 };
    const shark = { uid: 'shk1', x: 0, z: 0, angle: 0 };
    const snap = () =>
      ({
        mode: 'SEA_RAID',
        selfPos: { x: 0, y: 0, z: 0, facingAngle: 0 },
        members: [],
        raid: { players: [], pirates: [pirate], projectiles: [], sharks: [shark] }
      }) as unknown as AuthoritativeWorldSnapshot;
    const interp = new SnapshotInterpolator();
    interp.pushSnapshot(snap(), 0);
    pirate.x = 10;
    shark.z = 20;
    interp.pushSnapshot(snap(), 50);
    expect(interp.interpolatePirate(pirate as never, 0.5).x).toBeCloseTo(5);
    expect(interp.interpolateShark(shark as never, 0.5).z).toBeCloseTo(10);
  });
});

describe('P0-2 / P0-3 · room codes and room creation', () => {
  it('normalises the spellings a player may type and refuses the rest', () => {
    expect(normalizeRoomCode(' abc 123 ')).toBe('ABC123');
    expect(normalizeRoomCode('abc-123')).toBe('ABC123');
    expect(normalizeRoomCode('AB')).toBeNull();
    expect(normalizeRoomCode('ABC_123')).toBeNull();
    expect(normalizeRoomCode('ABCDEFGHI')).toBeNull();
    expect(normalizeRoomCode('../etc')).toBeNull();
    expect(normalizeRoomCode('房间123')).toBeNull();
    expect(parseClientMessage(hello('arch_parse_bad', { roomCode: 'ABC_123' })).ok).toBe(false);
  });

  it('two spellings of one code land in the same room (one save file, one live room)', () => {
    const store = new MemorySaveStore();
    const core = new AuthoritativeServerCore({ store });
    const a = core.handleRawPacket(null, hello('arch_alias_a', { roomCode: 'abc 123' }))!;
    const b = core.handleRawPacket(null, hello('arch_alias_b', { roomCode: 'ABC123' }))!;
    expect(core.getSession(a)!.roomCode).toBe('ABC123');
    expect(core.getSession(b)!.roomCode).toBe('ABC123');
    expect(Object.keys(core.getRoomSave('ABC123')!.profiles).length).toBe(2);
  });

  it('a strict server answers ROOM_NOT_FOUND instead of creating the room', () => {
    const store = new MemorySaveStore();
    const saveSpy = vi.spyOn(store, 'saveRoom');
    const core = new AuthoritativeServerCore({ store, createMissingRooms: false });
    const replies: ServerMessage[] = [];
    const pid = core.handleRawPacket(null, hello('arch_strict', { roomCode: 'NOPE42' }), undefined, (m) => replies.push(m));
    expect(pid).toBeNull();
    expect(replies.map((m) => (m.type === 'ERROR_NOTICE' ? m.code : m.type))).toEqual(['ROOM_NOT_FOUND']);
    expect(core.getRoomSave('NOPE42')).toBeNull();
    for (let i = 0; i < 1300; i++) core.stepTick(0.05);
    expect(saveSpy).not.toHaveBeenCalled();

    const host = core.handleRawPacket(null, hello('arch_strict_host', { createRoom: true }))!;
    const code = core.getSession(host)!.roomCode;
    const guest = core.handleRawPacket(null, hello('arch_strict_guest', { roomCode: code }))!;
    expect(core.getSession(guest)!.roomCode).toBe(code);
  });

  it('budgets new rooms per minute', () => {
    let now = 1_000_000;
    const core = new AuthoritativeServerCore({ nowMsFn: () => now, maxRoomCreatesPerMinute: 2 });
    const codes: string[] = [];
    const replies: ServerMessage[] = [];
    for (const t of ['arch_budget_1', 'arch_budget_2', 'arch_budget_3']) {
      const pid = core.handleRawPacket(null, hello(t, { createRoom: true }), undefined, (m) => replies.push(m));
      if (pid) codes.push(core.getSession(pid)!.roomCode);
    }
    expect(codes.length).toBe(2);
    expect(replies.some((m) => m.type === 'ERROR_NOTICE' && m.code === 'SERVER_BUSY')).toBe(true);
    now += 61_000;
    expect(core.handleRawPacket(null, hello('arch_budget_4', { createRoom: true }))).not.toBeNull();
  });

  it('ROOM_FULL reaches the refused connection', () => {
    const core = new AuthoritativeServerCore();
    const host = core.handleRawPacket(null, hello('arch_full_0', { createRoom: true }))!;
    const code = core.getSession(host)!.roomCode;
    let refused: ServerMessage | null = null;
    for (let i = 1; i < 10 && !refused; i++) {
      core.handleRawPacket(null, hello(`arch_full_${i}`, { roomCode: code }), undefined, (m) => {
        if (m.type === 'ERROR_NOTICE') refused = m;
      });
    }
    expect(refused).not.toBeNull();
    expect((refused as unknown as { code: string }).code).toBe('ROOM_FULL');
  });
});

describe('P0-4 · one failing room or raid does not stop the server', () => {
  it('isolates a throwing room and freezes it after repeated failures', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const core = new AuthoritativeServerCore();
    const bad = makeBusyRoom(core, 'arch_fault_bad');
    const good = makeBusyRoom(core, 'arch_fault_good');
    const internals = core as unknown as { stepRoom: (room: { roomCode: string }, dt: number) => void };
    const original = internals.stepRoom.bind(core);
    internals.stepRoom = (room, dt) => {
      if (room.roomCode === bad.code) throw new Error('boom');
      original(room, dt);
    };
    const t0 = good.shelter.worldTimeSec;
    expect(() => {
      for (let i = 0; i < 80; i++) core.stepTick(0.05);
    }).not.toThrow();
    expect(good.shelter.worldTimeSec).toBeGreaterThan(t0 + 3);
    const badRuntime = (core as unknown as { rooms: Map<string, { faulted?: boolean }> }).rooms.get(bad.code)!;
    expect(badRuntime.faulted).toBe(true);
  });

  it('a raid that keeps throwing sends its players home with their backpack', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const core = new AuthoritativeServerCore();
    const { pid } = makeBusyRoom(core, 'arch_fault_raid');
    core.handleRawPacket(pid, { type: 'RAID_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_RAID', withBots: false });
    const session = core.getSession(pid)!;
    expect(session.mode).toBe('SEA_RAID');
    session.profile.inventory.backpack.push({ itemId: 'driftwood', qty: 3 });
    const internals = core as unknown as { stepRaid: () => void };
    internals.stepRaid = () => {
      throw new Error('raid boom');
    };
    expect(() => {
      for (let i = 0; i < 80; i++) core.stepTick(0.05);
    }).not.toThrow();
    expect(session.mode).toBe('SHELTER');
    expect(session.activeRaidId).toBeNull();
    expect(session.profile.inventory.backpack.some((s) => s.itemId === 'driftwood' && s.qty >= 3)).toBe(true);
  });
});

describe('P1-8 · fixed-step server tick', () => {
  it('late wakes do not lose ticks, long stalls are not replayed', () => {
    let now = 0;
    let steps = 0;
    const overruns: number[] = [];
    const loop = new FixedStepLoop(50, () => (steps += 1), { now: () => now, onOverrun: (ms) => overruns.push(ms) });
    loop.start();
    loop.stop(); // drive it by hand
    // Every wake is 3ms late: a plain setInterval would lose ~6% of the ticks.
    for (now = 53; now <= 10_000; now += 53) loop.runDue(now);
    loop.runDue(10_000);
    expect(steps).toBe(200);
    expect(overruns).toEqual([]);

    const before = steps;
    now = 15_000; // a 5 s stall
    loop.runDue(now);
    expect(steps - before).toBe(4);
    expect(overruns.length).toBe(1);
    now += 50;
    loop.runDue(now);
    expect(steps - before).toBe(5);
  });
});

// ---- raw WebSocket client (Node's WebSocket cannot send compressed or malformed frames) ----

const DEFLATE_TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);

interface RawFrame {
  opcode: number;
  compressed: boolean;
  payload: Buffer;
}

interface RawClient {
  handshake: string;
  frames: RawFrame[];
  closed: Promise<void>;
  send(text: string, opts?: { compress?: boolean; rawPayload?: Buffer }): void;
  waitFor(pred: (text: string) => boolean, timeoutMs?: number): Promise<string>;
  text(f: RawFrame): string;
  destroy(): void;
}

function rawConnect(port: number, extensions?: string): Promise<RawClient> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let handshake: string | null = null;
    const frames: RawFrame[] = [];
    const waiters: Array<() => void> = [];
    let closeResolve!: () => void;
    const closed = new Promise<void>((r) => (closeResolve = r));
    socket.on('close', () => closeResolve());
    socket.on('error', () => undefined);
    const text = (f: RawFrame) =>
      (f.compressed
        ? zlib.inflateRawSync(Buffer.concat([f.payload, DEFLATE_TAIL]), { finishFlush: zlib.constants.Z_SYNC_FLUSH })
        : f.payload
      ).toString('utf8');
    const client: RawClient = {
      handshake: '',
      frames,
      closed,
      text,
      destroy: () => socket.destroy(),
      send(t, opts = {}) {
        let payload = opts.rawPayload ?? Buffer.from(t, 'utf8');
        if (opts.compress && !opts.rawPayload) {
          payload = zlib.deflateRawSync(payload, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
          payload = payload.subarray(0, payload.length - 4);
        }
        const mask = Buffer.from([1, 2, 3, 4]);
        const head =
          payload.length < 126
            ? Buffer.from([0x81 | (opts.compress ? 0x40 : 0), 0x80 | payload.length])
            : Buffer.from([0x81 | (opts.compress ? 0x40 : 0), 0x80 | 126, payload.length >> 8, payload.length & 0xff]);
        const masked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
        socket.write(Buffer.concat([head, mask, masked]));
      },
      waitFor(pred, timeoutMs = 3000) {
        return new Promise((res, rej) => {
          const check = () => {
            for (const f of frames) {
              if (f.opcode !== 0x1) continue;
              const t = text(f);
              if (pred(t)) return res(t), true;
            }
            return false;
          };
          if (check()) return;
          const timer = setTimeout(() => rej(new Error('timed out waiting for frame')), timeoutMs);
          waiters.push(() => {
            if (check()) clearTimeout(timer);
          });
        });
      }
    };
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (handshake === null) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        handshake = buf.subarray(0, end).toString('latin1');
        client.handshake = handshake;
        buf = buf.subarray(end + 4);
        if (!handshake.startsWith('HTTP/1.1 101')) return reject(new Error(handshake));
        resolve(client);
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) return;
        frames.push({ opcode: buf[0] & 0x0f, compressed: (buf[0] & 0x40) !== 0, payload: buf.subarray(off, off + len) });
        buf = buf.subarray(off + len);
        for (const w of [...waiters]) w();
      }
    });
    socket.write(
      'GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n' +
        (extensions ? `Sec-WebSocket-Extensions: ${extensions}\r\n` : '') +
        '\r\n'
    );
  });
}

describe('P0-1 · permessage-deflate and the public server limits', () => {
  it('negotiates only offers it can honour', () => {
    expect(negotiatePermessageDeflate('permessage-deflate; client_max_window_bits')?.response).toBe(
      'permessage-deflate; server_no_context_takeover; client_no_context_takeover'
    );
    expect(negotiatePermessageDeflate('permessage-deflate; server_max_window_bits=10')?.params.serverWindowBits).toBe(10);
    expect(negotiatePermessageDeflate('permessage-deflate; server_max_window_bits=8')).toBeNull();
    expect(negotiatePermessageDeflate('x-webkit-deflate-frame')).toBeNull();
    expect(negotiatePermessageDeflate(undefined)).toBeNull();
  });

  it('compresses snapshots and reads compressed client frames', async () => {
    const server = new SeaWsServer();
    const port = await server.start(0, '127.0.0.1');
    const c = await rawConnect(port, 'permessage-deflate; client_max_window_bits');
    try {
      expect(c.handshake).toMatch(/Sec-WebSocket-Extensions: permessage-deflate/i);
      c.send(JSON.stringify(hello('arch_deflate', { createRoom: true, shelterWire: 2 })), { compress: true });
      await c.waitFor((t) => t.includes('"WELCOME"'));
      await c.waitFor((t) => t.includes('"WORLD_SNAPSHOT"'));
      expect(c.frames.some((f) => f.compressed)).toBe(true);
    } finally {
      c.destroy();
      await server.stop();
    }
  });

  it('closes connections that send RSV1 without deflate, or a decompression bomb', async () => {
    const server = new SeaWsServer();
    const port = await server.start(0, '127.0.0.1');
    const plainClient = await rawConnect(port);
    const bombClient = await rawConnect(port, 'permessage-deflate');
    try {
      expect(plainClient.handshake).not.toMatch(/Sec-WebSocket-Extensions/i);
      plainClient.send(JSON.stringify(hello('arch_rsv1', { createRoom: true })), { compress: true });
      await plainClient.closed;

      const bomb = zlib.deflateRawSync(Buffer.from(`{"type":"PING","pad":"${' '.repeat(1_000_000)}"}`), {
        finishFlush: zlib.constants.Z_SYNC_FLUSH
      });
      expect(bomb.length).toBeLessThan(60 * 1024);
      bombClient.send('', { compress: true, rawPayload: bomb.subarray(0, bomb.length - 4) });
      await bombClient.closed;
    } finally {
      plainClient.destroy();
      bombClient.destroy();
      await server.stop();
    }
  });

  it('refuses unknown rooms and HELLO floods on one connection', async () => {
    const server = new SeaWsServer(new MemorySaveStore());
    const port = await server.start(0, '127.0.0.1');
    const c = await rawConnect(port);
    try {
      c.send(JSON.stringify(hello('arch_ws_unknown', { roomCode: 'ZZZ999' })));
      expect(await c.waitFor((t) => t.includes('ERROR_NOTICE'))).toContain('ROOM_NOT_FOUND');
      expect(server.core.getRoomSave('ZZZ999')).toBeNull();
      c.send(JSON.stringify(hello('arch_ws_unknown', { createRoom: true })));
      expect(await c.waitFor((t) => t.includes('RATE_LIMITED'))).toContain('RATE_LIMITED');
    } finally {
      c.destroy();
      await server.stop();
    }
  });
});

describe('server code runs under plain Node', () => {
  // Production starts the server with `node src/server/index.ts` (type stripping only), which
  // rejects parameter properties, enums and namespaces. Vitest/tsc accept them, so check here.
  const strip = (nodeModule as { stripTypeScriptTypes?: (code: string) => string }).stripTypeScriptTypes;
  it.skipIf(!strip)('src/server and src/shared use only erasable TypeScript', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ts')) files.push(p);
      }
    };
    walk(path.resolve('src/server'));
    walk(path.resolve('src/shared'));
    const failures: string[] = [];
    for (const f of files) {
      try {
        strip!(fs.readFileSync(f, 'utf8'));
      } catch (err) {
        failures.push(`${path.relative(process.cwd(), f)}: ${(err as Error).message.split('\n')[0]}`);
      }
    }
    expect(failures).toEqual([]);
    expect(files.length).toBeGreaterThan(20);
  });
});
