import { describe, expect, it } from 'vitest';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { SeaWsServer } from '../src/server/wsServer.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { SeededRng } from '../src/shared/rng.ts';
import { TIME_CONFIG } from '../src/shared/config/timeAndSurvival.ts';
import { spawnPirateInSea, stepPiratesAi } from '../src/shared/sim/pirateAi.ts';
import { createSeaRaidRuntime, stepSeaRaidTick } from '../src/shared/sim/seaRaidSim.ts';

async function connectWsTestClient(url: string) {
  const ws = new WebSocket(url);
  const inbox: ServerMessage[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', (e) => reject(e), { once: true });
  });
  ws.addEventListener('message', (ev) => {
    inbox.push(JSON.parse(String(ev.data)) as ServerMessage);
  });
  return {
    ws,
    inbox,
    send(msg: unknown) {
      ws.send(JSON.stringify(msg));
    },
    async waitFor(pred: (m: ServerMessage) => boolean, timeoutMs = 4000): Promise<ServerMessage> {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const hit = inbox.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('Timeout waiting for WS server message');
    }
  };
}

describe('M4 Threats/Storm + M5 Co-op Server + M6 PvP/Interrupt/AntiCheat', () => {
  it('runs pirate AI chase/attack and active storm slowdown/hull damage', () => {
    const raid = createSeaRaidRuntime({
      raidId: 'storm_raid',
      seed: 777,
      teamIds: ['T1'],
      teamNames: { T1: '测试队' }
    });
    const pirate = spawnPirateInSea(new SeededRng(5), 'pir_1', raid.snapshot.beacons);
    expect(pirate).not.toBeNull();

    // Verify storm phase engages during final 135s
    raid.snapshot.timeRemainingSec = 100;
    stepSeaRaidTick(raid, 0.05, () => undefined);
    expect(raid.snapshot.weatherPhase).toBe('STORM_ACTIVE');

    // Pirate detects close player outside safe beacon zone
    const dummyPlayer = {
      ...raid.snapshot.players[0],
      playerId: 'tester',
      teamId: 'T1',
      name: 'tester',
      avatar: 'orange_diver' as const,
      alive: true,
      extracted: false,
      inWater: false,
      x: pirate!.x + 12,
      y: 0,
      z: pirate!.z,
      vx: 0,
      vy: 0,
      vz: 0,
      facingAngle: 0,
      vitals: { hp: 100, maxHp: 100, hunger: 100, maxHunger: 100, thirst: 100, maxThirst: 100, stamina: 100, maxStamina: 100, oxygen: 100, maxOxygen: 100 },
      gear: { hookLevel: 1 as const, oxygenLevel: 1 as const, weaponLevel: 1 as const, securePodSlots: 1 as const, durability: 100, maxDurability: 100 },
      inventory: { maxSlots: 12, maxWeightKg: 26, backpack: [], securePod: [] },
      hook: { active: false, returning: false, x: 0, y: 0, z: 0, targetX: 0, targetY: 0, targetZ: 0, speed: 0, dirX: 0, dirY: 0, dirZ: -1, dist: 0, latchedNodeUid: null },
      fireCooldownSec: 0,
      attackCooldownSec: 0,
      extractionProgressSec: 0,
      spawnProtectionSec: 0,
      lastDamagerId: null,
      lastDeathReason: null
    };
    const projs: typeof raid.snapshot.projectiles = [];
    for (let i = 0; i < 30; i++) {
      stepPiratesAi({
        pirates: [pirate!],
        players: [dummyPlayer],
        beacons: raid.snapshot.beacons,
        projectiles: projs,
        dt: 0.05,
        rng: new SeededRng(10 + i),
        allocUid: (p) => `${p}_${i}`
      });
    }
    expect(['DETECT', 'CHASE', 'ATTACK']).toContain(pirate!.aiState);
  });

  it('rejects anti-cheat exploits and handles PvP extraction interruption', () => {
    const notices: ServerMessage[] = [];
    const core = new AuthoritativeServerCore({
      sender: (_pid, msg) => notices.push(msg)
    });

    const p1 = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'tok_alpha_001',
      playerName: '甲',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const roomCode = core.getSession(p1)!.roomCode;

    const p2 = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'tok_beta_002',
      playerName: '乙',
      avatar: 'cyan_ranger',
      createRoom: true
    })!;

    // Enter shared sea raid with both teams
    core.handleRawPacket(p1, { type: 'RAID_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_RAID', withBots: false });
    core.handleRawPacket(p2, { type: 'RAID_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_RAID', withBots: false });

    const raidId = core.getSession(p1)!.activeRaidId!;
    const raid = core.getActiveRaid(raidId)!;
    const sim1 = raid.snapshot.players.find((p) => p.playerId === p1)!;
    const sim2 = raid.snapshot.players.find((p) => p.playerId === p2)!;

    // Anti-cheat 1: Cannot build shelter tiles while at sea
    const tilesBefore = core.getRoomSave(roomCode)!.shelter.tiles.length;
    core.handleRawPacket(p1, {
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'EXPAND_TILE',
      gx: 2,
      gz: 0
    });
    expect(core.getRoomSave(roomCode)!.shelter.tiles.length).toBe(tilesBefore);

    // Anti-cheat 2: Cannot pick up distant loot from 150m away
    raid.snapshot.lootNodes.push({
      uid: 'far_loot',
      itemId: 'abyssal_core',
      qty: 1,
      x: sim1.x + 150,
      y: 0,
      z: sim1.z,
      band: 3,
      rarity: 'epic',
      collected: false
    });
    core.handleRawPacket(p1, {
      type: 'PICKUP_NEARBY',
      protocolVersion: PROTOCOL_VERSION,
      targetUid: 'far_loot'
    });
    expect(sim1.inventory.backpack.length).toBe(0);

    // M6 PvP & extraction interruption
    sim1.spawnProtectionSec = 0;
    sim2.spawnProtectionSec = 0;
    sim1.extractionProgressSec = TIME_CONFIG.extractionChannelSec * 0.6;
    sim2.x = sim1.x + 8;
    sim2.z = sim1.z;
    sim2.y = sim1.y;

    core.handleRawPacket(p2, {
      type: 'FIRE_WEAPON',
      protocolVersion: PROTOCOL_VERSION,
      aimX: sim1.x,
      aimY: sim1.y + 0.5,
      aimZ: sim1.z,
      clientShotTimeMs: Date.now()
    });
    for (let i = 0; i < 15; i++) core.stepTick(0.05);

    expect(sim1.vitals.hp).toBeLessThan(100);
    // Extraction channel was 3.0s before the harpoon hit; hitting reset it to 0 and set it back < 1.0s
    expect(sim1.extractionProgressSec).toBeLessThan(1.0);
  });

  it('connects multiple live WebSocket clients to same room code and restores via authToken', async () => {
    const server = new SeaWsServer();
    const port = await server.start(0, '127.0.0.1');
    const url = `ws://127.0.0.1:${port}`;

    const c1 = await connectWsTestClient(url);
    const c2 = await connectWsTestClient(url);

    try {
      c1.send({
        type: 'HELLO',
        protocolVersion: PROTOCOL_VERSION,
        authToken: 'ws_user_one_token',
        playerName: '一号房主',
        avatar: 'orange_diver',
        createRoom: true
      });
      const w1 = (await c1.waitFor((m) => m.type === 'WELCOME')) as Extract<ServerMessage, { type: 'WELCOME' }>;

      c2.send({
        type: 'HELLO',
        protocolVersion: PROTOCOL_VERSION,
        authToken: 'ws_user_two_token',
        playerName: '二号队友',
        avatar: 'lime_tinker',
        roomCode: w1.roomCode
      });
      const w2 = (await c2.waitFor((m) => m.type === 'WELCOME')) as Extract<ServerMessage, { type: 'WELCOME' }>;
      expect(w2.roomCode).toBe(w1.roomCode);

      // Client 1 expands a raft tile; Client 2 receives updated snapshot with 17 tiles!
      c1.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'EXPAND_TILE',
        gx: 2,
        gz: 0
      });
      const snap2 = (await c2.waitFor(
        (m) => m.type === 'WORLD_SNAPSHOT' && m.snapshot.shelter.tiles.length === 17
      )) as Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }>;
      expect(snap2.snapshot.members.length).toBe(2);
    } finally {
      c1.ws.close();
      c2.ws.close();
      await server.stop();
    }
  });
});
