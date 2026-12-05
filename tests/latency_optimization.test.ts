import { describe, expect, it } from 'vitest';
import { SnapshotInterpolator } from '../src/client/net/interpolator.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { SeaWsServer } from '../src/server/wsServer.ts';
import type { AuthoritativeWorldSnapshot, ClientInputState } from '../src/shared/types.ts';

function connectRawWsClient(url: string): Promise<{
  ws: WebSocket;
  inbox: Array<{ msg: ServerMessage; rawBytes: number; rawText: string }>;
  send: (msg: unknown) => void;
  waitFor: (
    pred: (entry: { msg: ServerMessage; rawBytes: number; rawText: string }) => boolean,
    timeoutMs?: number
  ) => Promise<{ msg: ServerMessage; rawBytes: number; rawText: string }>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox: Array<{ msg: ServerMessage; rawBytes: number; rawText: string }> = [];
    const waiters: Array<(entry: { msg: ServerMessage; rawBytes: number; rawText: string }) => void> = [];

    ws.addEventListener('message', (ev) => {
      const rawText = String(ev.data);
      const entry = {
        msg: JSON.parse(rawText) as ServerMessage,
        rawBytes: Buffer.byteLength(rawText, 'utf8'),
        rawText
      };
      inbox.push(entry);
      for (let i = waiters.length - 1; i >= 0; i--) {
        waiters[i](entry);
      }
    });

    ws.addEventListener('open', () => {
      resolve({
        ws,
        inbox,
        send: (msg: unknown) => ws.send(JSON.stringify(msg)),
        waitFor: (pred, timeoutMs = 4000) => {
          const existing = inbox.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.indexOf(onEntry);
              if (idx >= 0) waiters.splice(idx, 1);
              rej(new Error('Timed out waiting for WS message'));
            }, timeoutMs);
            const onEntry = (entry: { msg: ServerMessage; rawBytes: number; rawText: string }) => {
              if (!pred(entry)) return;
              clearTimeout(timer);
              const idx = waiters.indexOf(onEntry);
              if (idx >= 0) waiters.splice(idx, 1);
              res(entry);
            };
            waiters.push(onEntry);
          });
        }
      });
    });

    ws.addEventListener('error', (err) => reject(err));
  });
}

function makeSeaSnapshot(
  x: number,
  z: number,
  lastAckInputSeq: number,
  boatLevel: 1 | 2 | 3 | 4 = 1
): AuthoritativeWorldSnapshot {
  return {
    protocolVersion: 1,
    serverTimeMs: Date.now(),
    tick: 100,
    roomCode: 'LAT01',
    youPlayerId: 'p1',
    youTeamId: 't1',
    mode: 'SEA_RAID',
    lastAckInputSeq,
    members: [],
    shelter: {
      tiles: [{ gx: 0, gz: 0, tier: 1, hp: 100, maxHp: 100 }],
      buildings: [],
      walls: [],
      storage: [],
      weatherPhase: 'CLEAR',
      weatherTimerSec: 60,
      stormIntensity: 0,
      totalRaidsCompleted: 0,
      totalExtractedValue: 0,
      progression: { xp: 0, campLevel: 1 },
      tutorial: { step: 'DONE', completed: true }
    },
    selfGear: {
      hookLevel: 1,
      oxygenLevel: 1,
      weaponLevel: 1,
      boatLevel,
      securePodSlots: 1,
      durability: 100,
      maxDurability: 100
    },
    unlockedHookLv2: true,
    selfVitals: {
      hp: 100,
      maxHp: 100,
      hunger: 100,
      thirst: 100,
      oxygen: 100,
      maxOxygen: 100,
      stamina: 100,
      maxStamina: 100
    },
    selfInventory: {
      maxSlots: 8,
      maxWeightKg: 40,
      backpack: [],
      securePod: []
    },
    selfPos: { x, y: 0, z, vx: 0, vz: -10.5, facingAngle: Math.PI },
    raid: null
  } as unknown as AuthoritativeWorldSnapshot;
}

describe('Multiplayer latency optimizations', () => {
  it('replays unacknowledged inputs under 200ms RTT without rubber-banding for Lv.1 and Lv.4 boats', () => {
    for (const [boatLevel, boatSpeed] of [
      [1, 10.5],
      [4, 10.5 * 1.38]
    ] as const) {
      const interp = new SnapshotInterpolator();
      interp.pushSnapshot(makeSeaSnapshot(0, 0, 0, boatLevel), 0);

      let seq = 0;
      let trueServerZ = 0;
      const inFlightServerAcks: Array<{ deliverAtMs: number; ackSeq: number; z: number }> = [];
      let accumSec = 0;
      const dt = 1 / 60;
      let maxAbsError = 0;

      // Sail continuously for 1.5s under 200ms RTT (100ms each way)
      for (let frame = 1; frame <= 90; frame++) {
        const nowMs = frame * (1000 / 60);
        const inp: ClientInputState = {
          seq,
          moveX: 0,
          moveZ: -1,
          diveDelta: 0,
          sprint: false,
          extractHold: false
        };
        interp.stepLocalPrediction(inp, dt);
        trueServerZ -= boatSpeed * dt;

        accumSec += dt;
        if (accumSec >= 0.05) {
          accumSec -= 0.05;
          seq += 1;
          inp.seq = seq;
          interp.recordSentInput(inp, nowMs);
          inFlightServerAcks.push({
            deliverAtMs: nowMs + 200,
            ackSeq: seq,
            z: trueServerZ
          });
        }

        while (inFlightServerAcks.length > 0 && inFlightServerAcks[0].deliverAtMs <= nowMs) {
          const ack = inFlightServerAcks.shift()!;
          interp.pushSnapshot(makeSeaSnapshot(0, ack.z, ack.ackSeq, boatLevel), nowMs);
        }

        if (frame >= 20) {
          const predZ = interp.getPredictedSelfPos().z;
          maxAbsError = Math.max(maxAbsError, Math.abs(predZ - trueServerZ));
        }
      }

      // With input-ack replay, predicted pose matches live client state instead of dragging 200ms behind.
      expect(maxAbsError).toBeLessThan(0.35);

      // Flush remaining server acks while idle: must not rubber-band backwards.
      const stopZ = interp.getPredictedSelfPos().z;
      const idle: ClientInputState = {
        seq,
        moveX: 0,
        moveZ: 0,
        diveDelta: 0,
        sprint: false,
        extractHold: false
      };
      let tMs = 1500;
      while (inFlightServerAcks.length > 0) {
        const ack = inFlightServerAcks.shift()!;
        tMs = Math.max(tMs + 16, ack.deliverAtMs);
        interp.pushSnapshot(makeSeaSnapshot(0, ack.z, ack.ackSeq, boatLevel), tMs);
        interp.stepLocalPrediction(idle, dt);
      }
      expect(Math.abs(interp.getPredictedSelfPos().z - stopZ)).toBeLessThan(0.15);
    }
  });

  it('elides unchanged shelter in delta-capable WS clients, re-sends on change, rounds floats, and keeps legacy clients full', async () => {
    const server = new SeaWsServer();
    const port = await server.start(0, '127.0.0.1');
    const url = `ws://127.0.0.1:${port}`;

    const deltaClient = await connectRawWsClient(url);
    const legacyClient = await connectRawWsClient(url);

    try {
      deltaClient.send({
        type: 'HELLO',
        protocolVersion: PROTOCOL_VERSION,
        authToken: 'lat_delta_client',
        playerName: '优化客户端',
        avatar: 'orange_diver',
        createRoom: true,
        supportsDeltaShelter: true
      });
      const w1 = (await deltaClient.waitFor((e) => e.msg.type === 'WELCOME')).msg as Extract<
        ServerMessage,
        { type: 'WELCOME' }
      >;
      const firstDeltaEntry = await deltaClient.waitFor((e) => e.msg.type === 'WORLD_SNAPSHOT');
      const firstSnapMsg = firstDeltaEntry.msg as Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }>;
      expect(firstSnapMsg.snapshot.shelter).toBeDefined();
      expect(Number.isInteger(firstSnapMsg.snapshot.serverTimeMs)).toBe(true);

      // Subsequent unchanged snapshot omits shelter for deltaClient
      const prevCount = deltaClient.inbox.length;
      const nextDeltaEntry = await deltaClient.waitFor(
        (e, ) => e.msg.type === 'WORLD_SNAPSHOT' && deltaClient.inbox.indexOf(e) >= prevCount
      );
      const nextSnapMsg = nextDeltaEntry.msg as Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }>;
      expect(nextSnapMsg.snapshot.shelter).toBeUndefined();
      expect(nextDeltaEntry.rawBytes).toBeLessThan(firstDeltaEntry.rawBytes * 0.6);

      // Legacy client in the same room still receives full shelter on every snapshot
      legacyClient.send({
        type: 'HELLO',
        protocolVersion: PROTOCOL_VERSION,
        authToken: 'lat_legacy_client',
        playerName: '旧客户端',
        avatar: 'cyan_ranger',
        roomCode: w1.roomCode
      });
      await legacyClient.waitFor((e) => e.msg.type === 'WELCOME');
      const leg1 = await legacyClient.waitFor((e) => e.msg.type === 'WORLD_SNAPSHOT');
      const leg1Idx = legacyClient.inbox.indexOf(leg1);
      const leg2 = await legacyClient.waitFor(
        (e) => e.msg.type === 'WORLD_SNAPSHOT' && legacyClient.inbox.indexOf(e) > leg1Idx
      );
      expect((leg2.msg as Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }>).snapshot.shelter).toBeDefined();

      // Mutating shelter causes deltaClient to immediately receive the updated shelter
      deltaClient.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'EXPAND_TILE',
        gx: 2,
        gz: 0
      });
      const updatedDelta = await deltaClient.waitFor(
        (e) =>
          e.msg.type === 'WORLD_SNAPSHOT' &&
          Boolean(e.msg.snapshot.shelter) &&
          e.msg.snapshot.shelter.tiles.length === 17
      );
      expect((updatedDelta.msg as Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }>).snapshot.shelter.tiles.length).toBe(17);

      // Verify wire float precision rounding helper behavior via move input producing fractional coordinates
      deltaClient.send({
        type: 'INPUT_FRAME',
        protocolVersion: PROTOCOL_VERSION,
        input: { seq: 2, moveX: 0.37, moveZ: -0.71, diveDelta: 0, sprint: false, extractHold: false }
      });
      const moved = await deltaClient.waitFor(
        (e) => e.msg.type === 'WORLD_SNAPSHOT' && e.msg.snapshot.lastAckInputSeq === 2 && e.msg.snapshot.selfPos.x !== 0
      );
      const xStr = String((moved.msg as Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }>).snapshot.selfPos.x);
      const frac = xStr.split('.')[1] ?? '';
      expect(frac.length).toBeLessThanOrEqual(3);
    } finally {
      deltaClient.ws.close();
      legacyClient.ws.close();
      await server.stop();
    }
  });
});
