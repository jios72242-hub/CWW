import { describe, expect, it } from 'vitest';
import { computeRaidStaticsSig } from '../src/shared/protocol/snapshotWire.ts';
import { mergeRaidStatics } from '../src/client/net/snapshotMerge.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { SeaWsServer } from '../src/server/wsServer.ts';
import type {
  AuthoritativeWorldSnapshot,
  SeaPoiState,
  WorldLootNode
} from '../src/shared/types.ts';

type SnapshotMsg = Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }>;

function lootNode(uid: string, over: Partial<WorldLootNode> = {}): WorldLootNode {
  return {
    uid,
    itemId: 'driftwood',
    qty: 2,
    x: 10,
    y: 0,
    z: -5,
    band: 1,
    rarity: 'common',
    collected: false,
    ...over
  } as WorldLootNode;
}

function seaPoi(uid: string, over: Partial<SeaPoiState> = {}): SeaPoiState {
  return {
    uid,
    kind: 'sunken_store',
    name: '沉没便利店',
    x: 40,
    z: 40,
    radius: 6,
    looted: false,
    progressSec: 0,
    channelRequiredSec: 8,
    rewardHint: '',
    ...over
  };
}

function raidSnapshot(
  raidId: string,
  lootNodes: WorldLootNode[] | undefined,
  pois: SeaPoiState[] | undefined
): AuthoritativeWorldSnapshot {
  return {
    protocolVersion: PROTOCOL_VERSION,
    serverTimeMs: 1,
    tick: 1,
    roomCode: 'WIRE01',
    youPlayerId: 'p1',
    youTeamId: 't1',
    mode: 'SEA_RAID',
    lastAckInputSeq: 0,
    members: [],
    shelter: {} as AuthoritativeWorldSnapshot['shelter'],
    selfGear: {} as AuthoritativeWorldSnapshot['selfGear'],
    unlockedHookLv2: false,
    selfVitals: {} as AuthoritativeWorldSnapshot['selfVitals'],
    selfInventory: {} as AuthoritativeWorldSnapshot['selfInventory'],
    selfPos: { x: 0, y: 0, z: 0, vx: 0, vz: 0, facingAngle: 0 },
    raid: {
      raidId,
      lootNodes,
      pois
    } as AuthoritativeWorldSnapshot['raid']
  };
}

function connectClient(url: string): Promise<{
  ws: WebSocket;
  inbox: SnapshotMsg[];
  send: (msg: unknown) => void;
  waitFor: (pred: (msg: SnapshotMsg) => boolean, timeoutMs?: number) => Promise<SnapshotMsg>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox: SnapshotMsg[] = [];
    const waiters: Array<(msg: SnapshotMsg) => void> = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as ServerMessage;
      if (msg.type !== 'WORLD_SNAPSHOT') return;
      inbox.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) waiters[i](msg);
    });
    ws.addEventListener('open', () =>
      resolve({
        ws,
        inbox,
        send: (msg: unknown) => ws.send(JSON.stringify(msg)),
        waitFor: (pred, timeoutMs = 4000) => {
          const existing = inbox.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('Timed out waiting for snapshot')), timeoutMs);
            waiters.push((msg) => {
              if (!pred(msg)) return;
              clearTimeout(timer);
              res(msg);
            });
          });
        }
      })
    );
    ws.addEventListener('error', () => reject(new Error('WebSocket error')));
  });
}

function waitForClose(ws: WebSocket, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    ws.addEventListener('close', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

describe('snapshot wire (P1)', () => {
  it('signs raid statics by content, not by time', () => {
    const nodes = [lootNode('n1'), lootNode('n2')];
    const pois = [seaPoi('p1')];
    const base = computeRaidStaticsSig(nodes, pois);

    expect(computeRaidStaticsSig([lootNode('n1'), lootNode('n2')], [seaPoi('p1')])).toBe(base);
    // A collected node leaves the visible set.
    expect(computeRaidStaticsSig([lootNode('n1')], pois)).not.toBe(base);
    // Quantity changes matter.
    expect(computeRaidStaticsSig([lootNode('n1'), lootNode('n2', { qty: 3 })], pois)).not.toBe(base);
    // POI state matters, with channel progress quantised to 0.5s.
    expect(computeRaidStaticsSig(nodes, [seaPoi('p1', { looted: true })])).not.toBe(base);
    expect(computeRaidStaticsSig(nodes, [seaPoi('p1', { progressSec: 0.1 })])).toBe(base);
    expect(computeRaidStaticsSig(nodes, [seaPoi('p1', { progressSec: 0.6 })])).not.toBe(base);
  });

  it('refills omitted raid statics from the last full payload', () => {
    const full = raidSnapshot('raid_1', [lootNode('n1')], [seaPoi('p1')]);
    const cache = mergeRaidStatics(full, null);
    expect(cache?.lootNodes.map((n) => n.uid)).toEqual(['n1']);

    const omitted = raidSnapshot('raid_1', undefined, undefined);
    const merged = mergeRaidStatics(omitted, cache);
    expect(omitted.raid!.lootNodes.map((n) => n.uid)).toEqual(['n1']);
    expect(omitted.raid!.pois!.map((p) => p.uid)).toEqual(['p1']);
    expect(merged).toBe(cache);

    // Another raid never inherits stale lists.
    const other = raidSnapshot('raid_2', undefined, undefined);
    mergeRaidStatics(other, cache);
    expect(other.raid!.lootNodes).toEqual([]);
    expect(other.raid!.pois).toEqual([]);
  });

  it('keeps the shelter version stable across clock-only ticks and bumps it on structural change', () => {
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: () => {},
      nowMsFn: () => 1_700_000_000_000
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'tok-wire',
      playerName: '线路测试',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const code = core.getSession(pid)!.roomCode;

    const first = core.getShelterWire(code)!;
    expect(first.version).toBeGreaterThanOrEqual(1);
    core.stepTick(0.05);
    const second = core.getShelterWire(code)!;
    expect(second.version).toBe(first.version);
    expect(second.structJson).toBe(first.structJson);

    // Structural change: one more deck tile.
    core.getRoomSave(code)!.shelter.tiles.push({ gx: 5, gz: 5, tier: 1, hp: 100, maxHp: 100 });
    core.stepTick(0.05);
    const third = core.getShelterWire(code)!;
    expect(third.version).toBe(first.version + 1);
    expect(third.structJson).not.toBe(first.structJson);
    // Within one tick the payload is computed once and reused.
    expect(core.getShelterWire(code)).toEqual(third);
  });

  it('omits unchanged raid statics for delta clients and keeps legacy clients full', async () => {
    const server = new SeaWsServer();
    const port = await server.start(0, '127.0.0.1');
    const url = `ws://127.0.0.1:${port}`;
    const delta = await connectClient(url);
    const legacy = await connectClient(url);

    try {
      delta.send({
        type: 'HELLO',
        protocolVersion: PROTOCOL_VERSION,
        authToken: 'wire_delta',
        playerName: '差量客户端',
        avatar: 'orange_diver',
        createRoom: true,
        shelterWire: 2
      });
      await delta.waitFor(() => true);
      delta.send({
        type: 'RAID_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'START_RAID',
        withBots: false
      });
      const firstRaid = await delta.waitFor((m) => m.snapshot.raid !== null);
      expect(firstRaid.snapshot.raid!.lootNodes).toBeDefined();
      expect(typeof firstRaid.snapshot.raid!.staticsSig).toBe('number');
      const firstIdx = delta.inbox.indexOf(firstRaid);

      const omitted = await delta.waitFor(
        (m) => delta.inbox.indexOf(m) > firstIdx && m.snapshot.raid?.lootNodes === undefined
      );
      // Loot can spawn within auto-scoop range of the boat, which changes the statics right after
      // the first frame. A trimmed frame refers to the latest full one, so compare with that.
      const raid = delta.inbox
        .slice(firstIdx, delta.inbox.indexOf(omitted))
        .filter((m) => m.snapshot.raid?.lootNodes !== undefined)
        .at(-1)!.snapshot.raid!;
      expect(omitted.snapshot.raid!.staticsSig).toBe(raid.staticsSig);
      // The client-side merge turns the trimmed frame back into a complete snapshot.
      const merged = mergeRaidStatics(omitted.snapshot, {
        raidId: raid.raidId,
        lootNodes: raid.lootNodes!,
        pois: raid.pois ?? []
      });
      expect(merged?.lootNodes).toBe(raid.lootNodes);
      expect(merged?.pois).toEqual(raid.pois ?? []);

      legacy.send({
        type: 'HELLO',
        protocolVersion: PROTOCOL_VERSION,
        authToken: 'wire_legacy',
        playerName: '旧客户端',
        avatar: 'cyan_ranger',
        roomCode: firstRaid.snapshot.roomCode
      });
      legacy.send({
        type: 'RAID_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'START_RAID',
        withBots: false
      });
      const legacyRaid = await legacy.waitFor((m) => m.snapshot.raid !== null);
      const legacyIdx = legacy.inbox.indexOf(legacyRaid);
      const legacyNext = await legacy.waitFor((m) => legacy.inbox.indexOf(m) > legacyIdx);
      expect(legacyNext.snapshot.raid!.lootNodes).toBeDefined();
    } finally {
      delta.ws.close();
      legacy.ws.close();
      await server.stop();
    }
  });

  it('drops connections that stop sending', async () => {
    const server = new SeaWsServer(undefined, { heartbeatTimeoutMs: 200, heartbeatIntervalMs: 50 });
    const port = await server.start(0, '127.0.0.1');
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((res, rej) => {
      ws.addEventListener('open', () => res());
      ws.addEventListener('error', () => rej(new Error('WebSocket error')));
    });
    expect(await waitForClose(ws, 3000)).toBe(true);
    await server.stop();
  });

  it('closes connections that flood frames', async () => {
    const server = new SeaWsServer(undefined, { maxMessagesPerSec: 5, killMessagesPerSec: 10 });
    const port = await server.start(0, '127.0.0.1');
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((res, rej) => {
      ws.addEventListener('open', () => res());
      ws.addEventListener('error', () => rej(new Error('WebSocket error')));
    });
    ws.send(
      JSON.stringify({
        type: 'HELLO',
        protocolVersion: PROTOCOL_VERSION,
        authToken: 'wire_flood',
        playerName: '洪泛测试',
        avatar: 'orange_diver',
        createRoom: true
      })
    );
    for (let i = 0; i < 20; i++) {
      ws.send(JSON.stringify({ type: 'PING', protocolVersion: PROTOCOL_VERSION, clientTimeMs: Date.now() }));
    }
    expect(await waitForClose(ws, 3000)).toBe(true);
    await server.stop();
  });

  it('drops frames beyond the per-second budget without closing the connection', async () => {
    const server = new SeaWsServer(undefined, { maxMessagesPerSec: 2, killMessagesPerSec: 1000 });
    const port = await server.start(0, '127.0.0.1');
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((res, rej) => {
      ws.addEventListener('open', () => res());
      ws.addEventListener('error', () => rej(new Error('WebSocket error')));
    });
    ws.send(
      JSON.stringify({
        type: 'HELLO',
        protocolVersion: PROTOCOL_VERSION,
        authToken: 'wire_drop',
        playerName: '限流测试',
        avatar: 'orange_diver',
        createRoom: true
      })
    );
    for (let i = 0; i < 20; i++) {
      ws.send(JSON.stringify({ type: 'PING', protocolVersion: PROTOCOL_VERSION, clientTimeMs: Date.now() }));
    }
    expect(await waitForClose(ws, 500)).toBe(false);
    ws.close();
    await server.stop();
  });

  it('refuses connections beyond the cap', async () => {
    const server = new SeaWsServer(undefined, { maxConnections: 1 });
    const port = await server.start(0, '127.0.0.1');
    const url = `ws://127.0.0.1:${port}`;
    const first = new WebSocket(url);
    await new Promise<void>((res, rej) => {
      first.addEventListener('open', () => res());
      first.addEventListener('error', () => rej(new Error('WebSocket error')));
    });

    const second = new WebSocket(url);
    const refused = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 3000);
      const done = (value: boolean) => {
        clearTimeout(timer);
        resolve(value);
      };
      second.addEventListener('open', () => done(false));
      second.addEventListener('error', () => done(true));
      second.addEventListener('close', () => done(true));
    });
    expect(refused).toBe(true);

    first.close();
    await server.stop();
  });
});
