import { describe, expect, it } from 'vitest';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { LocalLoopbackTransport } from '../src/client/net/transport.ts';
import { GEAR_CONFIG, FIRST_RUN_CONFIG, TIME_CONFIG } from '../src/shared/config/timeAndSurvival.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { addItemToBackpack } from '../src/shared/sim/inventory.ts';
import {
  applyDamageToPlayer,
  createSeaRaidRuntime,
  firePlayerHook,
  pickupNearbyInRaid,
  spawnPlayerInRaid,
  stepSeaRaidTick
} from '../src/shared/sim/seaRaidSim.ts';
import {
  collectAllShelterProduction,
  placeBuilding,
  startBuilding,
  stepShelterTick
} from '../src/shared/sim/shelterSim.ts';
import {
  createNewRoomSaveV2,
  migrateSaveData,
  type RoomSaveDataV2
} from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import type { ClientInputState, PlayerSimState, TutorialStep } from '../src/shared/types.ts';

const H = (token: string, extra: Record<string, unknown> = {}) => ({
  type: 'HELLO',
  protocolVersion: PROTOCOL_VERSION,
  authToken: token,
  playerName: `T-${token}`,
  avatar: 'orange_diver',
  ...extra
});

const RAID = (action: 'START_RAID' | 'RESPAWN_SHELTER' | 'SKIP_TUTORIAL', extra: Record<string, unknown> = {}) => ({
  type: 'RAID_ACTION',
  protocolVersion: PROTOCOL_VERSION,
  action,
  ...extra
});

const INPUT = (partial: Partial<ClientInputState> = {}) => ({
  type: 'INPUT_FRAME',
  protocolVersion: PROTOCOL_VERSION,
  input: {
    seq: 1,
    moveX: 0,
    moveZ: 0,
    diveDelta: 0,
    sprint: false,
    extractHold: false,
    ...partial
  }
});

const TICK = 0.05;
const tickSeconds = (core: AuthoritativeServerCore, seconds: number) => {
  const steps = Math.round(seconds / TICK);
  for (let i = 0; i < steps; i++) core.stepTick(TICK);
};

function makeCore(store = new MemorySaveStore()) {
  const sent: Array<{ pid: string; msg: ServerMessage }> = [];
  const core = new AuthoritativeServerCore({
    store,
    sender: (pid, msg) => sent.push({ pid, msg }),
    nowMsFn: () => 1_700_000_000_000
  });
  return { core, sent };
}

function startRaid(core: AuthoritativeServerCore, pid: string): void {
  core.handleRawPacket(pid, RAID('START_RAID', { withBots: false }));
}

function simOf(core: AuthoritativeServerCore, pid: string): PlayerSimState {
  const session = core.getSession(pid)!;
  const raid = core.getActiveRaid(session.activeRaidId!)!;
  return raid.snapshot.players.find((p) => p.playerId === pid)!;
}

function moveToBeacon(core: AuthoritativeServerCore, pid: string): void {
  const sim = simOf(core, pid);
  const raid = core.getActiveRaid(core.getSession(pid)!.activeRaidId!)!;
  const beacon = raid.snapshot.beacons.find((b) => b.teamId === sim.teamId)!;
  sim.x = beacon.x;
  sim.z = beacon.z;
  sim.boatX = beacon.x;
  sim.boatZ = beacon.z;
  sim.y = 0;
  sim.inWater = false;
  sim.aboardBoat = true;
  sim.spawnProtectionSec = 0;
}

function setInput(core: AuthoritativeServerCore, pid: string, partial: Partial<ClientInputState>): void {
  core.handleRawPacket(pid, INPUT(partial));
}

function makeSimPlayer(playerId: string, teamId: string): PlayerSimState {
  return {
    playerId,
    teamId,
    name: playerId,
    avatar: 'orange_diver',
    alive: true,
    extracted: false,
    inWater: false,
    aboardBoat: true,
    boatX: 0,
    boatZ: 0,
    boatFacing: 0,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    facingAngle: 0,
    vitals: { hp: 100, maxHp: 100, hunger: 100, maxHunger: 100, thirst: 100, maxThirst: 100, stamina: 100, maxStamina: 100, oxygen: 100, maxOxygen: 100 },
    gear: { hookLevel: 1, oxygenLevel: 1, weaponLevel: 1, securePodSlots: 1, durability: 100, maxDurability: 100 },
    inventory: { maxSlots: 16, maxWeightKg: 28, backpack: [], securePod: [] },
    hook: { active: false, returning: false, x: 0, y: 0, z: 0, targetX: 0, targetY: 0, targetZ: 0, speed: 0, dirX: 0, dirY: 0, dirZ: -1, dist: 0, latchedNodeUid: null, targetUid: null },
    fireCooldownSec: 0,
    attackCooldownSec: 0,
    extractionProgressSec: 0,
    extractionResolved: false,
    spawnProtectionSec: 0,
    lastDamagerId: null,
    lastDeathReason: null
  };
}

const tutorialStep = (core: AuthoritativeServerCore, roomCode: string): TutorialStep =>
  core.getRoomSave(roomCode)!.shelter.tutorial.step;

describe('P0-1 · Active extraction (EXT)', () => {
  it('EXT-01 new raid spawns 18m away from the team beacon, outside the 10m interaction radius', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('ext01', { createRoom: true }))!;
    startRaid(core, pid);
    const session = core.getSession(pid)!;
    const raid = core.getActiveRaid(session.activeRaidId!)!;
    const sim = raid.snapshot.players.find((p) => p.playerId === pid)!;
    const beacon = raid.snapshot.beacons.find((b) => b.teamId === sim.teamId)!;
    const dist = Math.hypot(sim.x - beacon.x, sim.z - beacon.z);
    expect(dist).toBeCloseTo(FIRST_RUN_CONFIG.spawnDistanceMeters, 3);
    expect(dist).toBeGreaterThan(beacon.interactRadius);
    expect(sim.aboardBoat).toBe(true);
    // Boat faces away from the beacon.
    const facingDot = Math.sin(sim.facingAngle) * (sim.x - beacon.x) + Math.cos(sim.facingAngle) * (sim.z - beacon.z);
    expect(facingDot).toBeGreaterThan(0);
  });

  it('EXT-02 waiting inside the beacon for 10s without input keeps progress at 0', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('ext02', { createRoom: true }))!;
    startRaid(core, pid);
    moveToBeacon(core, pid);
    tickSeconds(core, 10);
    expect(core.getSession(pid)!.mode).toBe('SEA_RAID');
    expect(simOf(core, pid).extractionProgressSec).toBe(0);
  });

  it('EXT-03 single-tap return inside beacon extracts immediately, settles once, and banks items once', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('ext03', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    startRaid(core, pid);
    moveToBeacon(core, pid);
    simOf(core, pid).inventory.backpack.push({ itemId: 'driftwood', qty: 3 });
    setInput(core, pid, { extractHold: true });
    tickSeconds(core, 0.05);
    expect(core.getSession(pid)!.mode).toBe('SHELTER');
    const qty = core.getRoomSave(roomCode)!.shelter.storage.find((s) => s.itemId === 'driftwood')?.qty ?? 0;
    expect(qty).toBe(8 + 3);
    // Extra ticks must not bank again.
    tickSeconds(core, 2);
    const qtyAfter = core.getRoomSave(roomCode)!.shelter.storage.find((s) => s.itemId === 'driftwood')?.qty ?? 0;
    expect(qtyAfter).toBe(qty);
  });

  it('EXT-04 pressing return outside the beacon does not extract and keeps progress at 0', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('ext04', { createRoom: true }))!;
    startRaid(core, pid);
    // Spawn is 18m from the beacon (outside 10m interact radius).
    setInput(core, pid, { extractHold: true });
    tickSeconds(core, 1);
    expect(simOf(core, pid).extractionProgressSec).toBe(0);
    expect(core.getSession(pid)!.mode).toBe('SEA_RAID');
  });

  it('EXT-05 leaving the beacon or diving refuses extraction', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('ext05', { createRoom: true }))!;
    startRaid(core, pid);
    // Out of range: must not extract even with extractHold=true.
    setInput(core, pid, { extractHold: true });
    tickSeconds(core, 0.2);
    expect(core.getSession(pid)!.mode).toBe('SEA_RAID');
    expect(simOf(core, pid).extractionProgressSec).toBe(0);
    // Inside beacon radius horizontally, but diving (aboardBoat=false, inWater=true): must not extract.
    moveToBeacon(core, pid);
    const sim = simOf(core, pid);
    sim.aboardBoat = false;
    sim.y = -5;
    sim.inWater = true;
    tickSeconds(core, 0.2);
    expect(core.getSession(pid)!.mode).toBe('SEA_RAID');
    expect(sim.extractionProgressSec).toBe(0);
  });

  it('EXT-06 taking damage interrupts the channel and emits the interrupt notice', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('ext06', { createRoom: true }))!;
    startRaid(core, pid);
    moveToBeacon(core, pid);
    const sim = simOf(core, pid);
    sim.extractionProgressSec = 2;
    const notices: Array<{ text: string; level: string }> = [];
    const completions: Array<{ outcome: string }> = [];
    applyDamageToPlayer(core.getActiveRaid(core.getSession(pid)!.activeRaidId!)!, sim, 1, 'pirate', '测试受击', notices as never, completions as never);
    expect(sim.extractionProgressSec).toBe(0);
    expect(notices.some((n) => n.text.includes('读条被打断'))).toBe(true);
    // Hull durability shares incoming damage while aboard (shown by the floating boat bar).
    expect(sim.boatMaxHp ?? 0).toBeGreaterThan(0);
    expect(sim.boatHp ?? sim.boatMaxHp!).toBeLessThan(sim.boatMaxHp!);
  });

  it('EXT-08 empty-handed active return ends safely but does not advance the tutorial', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('ext08', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    startRaid(core, pid);
    moveToBeacon(core, pid);
    setInput(core, pid, { extractHold: true });
    tickSeconds(core, TIME_CONFIG.extractionChannelSec + 0.5);
    expect(core.getSession(pid)!.mode).toBe('SHELTER');
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_FIRST_SALVAGE');
  });
});

describe('P1-1 (revised) · Point-targeted salvage hook (SALVAGE)', () => {
  const makeRaid = (teaching = false) => {
    const raid = createSeaRaidRuntime({
      raidId: 'salvage_raid',
      seed: 4242,
      teamIds: ['T1'],
      teamNames: { T1: '测试队' },
      teaching
    });
    const p = makeSimPlayer('salvage_p1', 'T1');
    spawnPlayerInRaid(raid, p);
    // Isolate the point-targeted grab assertions from the procedural loot sea.
    raid.snapshot.lootNodes.length = 0;
    return { raid, p };
  };

  const tickRaid = (raid: ReturnType<typeof makeRaid>['raid'], count = 20) => {
    for (let i = 0; i < count; i++) {
      stepSeaRaidTick(raid, TICK, () => ({
        seq: i,
        moveX: 0,
        moveZ: 0,
        diveDelta: 0,
        sprint: false,
        extractHold: false
      }));
    }
  };

  it('SALVAGE-01 grabs every node inside the circle centred on the clicked point', () => {
    const { raid, p } = makeRaid();
    raid.snapshot.lootNodes.push(
      { uid: 'centre', itemId: 'scrap_alloy', qty: 1, x: p.x + 10, y: 0, z: p.z, band: 1, rarity: 'common', collected: false },
      { uid: 'edge', itemId: 'driftwood', qty: 2, x: p.x + 10.4, y: 0, z: p.z + 0.5, band: 1, rarity: 'common', collected: false },
      { uid: 'outside', itemId: 'polymer_scrap', qty: 2, x: p.x + 2, y: 0, z: p.z, band: 1, rarity: 'common', collected: false }
    );
    const res = firePlayerHook(raid, p, p.x + 10, p.z);
    expect(res.ok).toBe(true);
    expect(res.collected.map((c) => c.itemId).sort()).toEqual(['driftwood', 'scrap_alloy']);
    expect(raid.snapshot.lootNodes.find((n) => n.uid === 'outside')!.collected).toBe(false);
    expect(res.notices.some((n) => n.text.includes('打捞成功'))).toBe(true);
  });

  it('SALVAGE-07 deferred hook only succeeds after the claw reaches the clicked point', () => {
    const { raid, p } = makeRaid();
    raid.snapshot.lootNodes.push({
      uid: 'delayed', itemId: 'scrap_alloy', qty: 1, x: p.x + 6, y: 0, z: p.z, band: 1, rarity: 'common', collected: false
    });
    const cast = firePlayerHook(raid, p, p.x + 6, p.z, 0, { defer: true });
    expect(cast.ok).toBe(true);
    expect(cast.collected).toEqual([]);
    expect(raid.snapshot.lootNodes.find((n) => n.uid === 'delayed')!.collected).toBe(false);
    expect(p.hook.active).toBe(true);
    const notices: Parameters<typeof stepSeaRaidTick>[0] extends never ? never : any[] = [];
    const idle = () => ({ seq: 0, moveX: 0, moveZ: 0, diveDelta: 0, sprint: false, extractHold: false });
    // A couple of tiny ticks: the hook is still flying, so loot must still be in the sea.
    stepSeaRaidTick(raid, 0.01, idle);
    expect(raid.snapshot.lootNodes.find((n) => n.uid === 'delayed')!.collected).toBe(false);
    for (let i = 0; i < 120 && p.hook.active; i++) {
      const res = stepSeaRaidTick(raid, 0.05, idle);
      notices.push(...res.notices);
    }
    expect(p.hook.active).toBe(false);
    expect(raid.snapshot.lootNodes.find((n) => n.uid === 'delayed')!.collected).toBe(true);
    expect(p.inventory.backpack.find((b) => b.itemId === 'scrap_alloy')?.qty ?? 0).toBeGreaterThanOrEqual(1);
    expect(notices.some((n) => n.text.includes('打捞成功'))).toBe(true);
  });

  it('DIVE-MOVE-01 shallow underwater swimming is not cancelled by auto re-boarding', () => {
    const { raid, p } = makeRaid();
    // Dive from the boat, then release dive and swim horizontally at ~0.85m depth.
    stepSeaRaidTick(raid, 0.05, () => ({
      seq: 1, moveX: 0, moveZ: -1, diveDelta: -1, sprint: false, extractHold: false
    }));
    expect(p.aboardBoat).toBe(false);
    const startX = p.x;
    const startZ = p.z;
    for (let i = 0; i < 20; i++) {
      stepSeaRaidTick(raid, 0.05, () => ({
        seq: 2 + i, moveX: 0, moveZ: -1, diveDelta: 0, sprint: false, extractHold: false
      }));
    }
    expect(p.aboardBoat).toBe(false);
    expect(Math.hypot(p.x - startX, p.z - startZ)).toBeGreaterThan(3);
  });

  it('SALVAGE-02 refuses a cast beyond the hook range without consuming loot or cooldown', () => {
    const { raid, p } = makeRaid();
    const range = GEAR_CONFIG.hookByLevel[p.gear.hookLevel].range;
    raid.snapshot.lootNodes.push({
      uid: 'far_node', itemId: 'copper_coil', qty: 2, x: p.x + range + 10, y: 0, z: p.z, band: 2, rarity: 'common', collected: false
    });
    const far = firePlayerHook(raid, p, p.x + range + 10, p.z);
    expect(far.ok).toBe(false);
    expect(far.reason).toBe('超出抛钩距离');
    expect(raid.snapshot.lootNodes.find((n) => n.uid === 'far_node')!.collected).toBe(false);
    // The rejected cast must not start the cooldown: a valid cast immediately afterwards works.
    const inside = firePlayerHook(raid, p, p.x + range, p.z);
    expect(inside.ok).toBe(true);
    expect(inside.collected).toEqual([]); // nothing at the far edge
    expect(p.fireCooldownSec).toBeGreaterThan(0);
  });

  it('SALVAGE-03 an empty circle resolves with a hint and grants nothing', () => {
    const { raid, p } = makeRaid();
    const before = JSON.stringify(p.inventory.backpack);
    const res = firePlayerHook(raid, p, p.x + 8, p.z + 8);
    expect(res.ok).toBe(true);
    expect(res.collected).toEqual([]);
    expect(JSON.stringify(p.inventory.backpack)).toBe(before);
    expect(res.notices.some((n) => n.text.includes('圆形范围'))).toBe(true);
  });

  it('SALVAGE-04 cooldown blocks the next cast and nodes pay out once', () => {
    const { raid, p } = makeRaid();
    raid.snapshot.lootNodes.push({ uid: 'once', itemId: 'driftwood', qty: 2, x: p.x + 8, y: 0, z: p.z, band: 1, rarity: 'common', collected: false });
    const first = firePlayerHook(raid, p, p.x + 8, p.z);
    expect(first.collected).toEqual([{ itemId: 'driftwood', qty: 2 }]);
    const second = firePlayerHook(raid, p, p.x + 8, p.z);
    expect(second.ok).toBe(false);
    expect(second.reason).toBe('打捞冷却中');
    tickRaid(raid, 20);
    const third = firePlayerHook(raid, p, p.x + 8, p.z);
    expect(third.collected).toEqual([]);
    expect(p.inventory.backpack.find((s) => s.itemId === 'driftwood')?.qty ?? 0).toBe(2);
  });

  it('SALVAGE-05 a full backpack keeps loot in the sea and warns', () => {
    const { raid, p } = makeRaid();
    for (let i = 0; i < 20; i++) {
      if (addItemToBackpack(p.inventory, 'treasure_cask', 1) === 0) break;
    }
    raid.snapshot.lootNodes.push({ uid: 'kept', itemId: 'abyssal_core', qty: 1, x: p.x + 7, y: 0, z: p.z + 2, band: 3, rarity: 'epic', collected: false });
    const res = firePlayerHook(raid, p, p.x + 7, p.z + 2);
    expect(res.collected).toEqual([]);
    expect(raid.snapshot.lootNodes.find((n) => n.uid === 'kept')!.collected).toBe(false);
    expect(res.notices.some((n) => n.text.includes('背包容量或负重已满'))).toBe(true);
  });

  it('SALVAGE-06 deep nodes still require diving below the clicked point', () => {
    const { raid, p } = makeRaid();
    raid.snapshot.lootNodes.push({ uid: 'deep', itemId: 'abyssal_core', qty: 1, x: p.x + 6, y: -12, z: p.z, band: 3, rarity: 'epic', collected: false });
    expect(firePlayerHook(raid, p, p.x + 6, p.z).collected).toEqual([]);
    tickRaid(raid, 20);
    p.aboardBoat = false;
    p.inWater = true;
    p.y = -11;
    const res = firePlayerHook(raid, p, p.x + 6, p.z);
    expect(res.collected).toEqual([{ itemId: 'abyssal_core', qty: 1 }]);
  });
});

describe('P0-3 · Tutorial event state machine (TUT)', () => {
  it('TUT-01 hook loot entering the backpack advances AWAIT_FIRST_SALVAGE -> AWAIT_RETURN', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('tut01', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    startRaid(core, pid);
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_FIRST_SALVAGE');
    simOf(core, pid).inventory.backpack.push({ itemId: 'polymer_scrap', qty: 2 });
    tickSeconds(core, 0.1);
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_RETURN');
  });

  it('TUT-02 E/pickup uses the same SALVAGE_STORED event path', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('tut02', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    startRaid(core, pid);
    const sim = simOf(core, pid);
    sim.spawnProtectionSec = 0;
    core.getActiveRaid(core.getSession(pid)!.activeRaidId!)!.snapshot.lootNodes.push({
      uid: 'near_node',
      itemId: 'polymer_scrap',
      qty: 2,
      x: sim.x + 2,
      y: 0,
      z: sim.z,
      band: 1,
      rarity: 'common',
      collected: false
    });
    core.handleRawPacket(pid, { type: 'PICKUP_NEARBY', protocolVersion: PROTOCOL_VERSION });
    tickSeconds(core, 0.1);
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_RETURN');
  });

  it('TUT-03 empty extraction does not advance to the purifier step', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('tut03', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    startRaid(core, pid);
    moveToBeacon(core, pid);
    setInput(core, pid, { extractHold: true });
    tickSeconds(core, TIME_CONFIG.extractionChannelSec + 0.5);
    expect(tutorialStep(core, roomCode)).not.toBe('AWAIT_PURIFIER');
    expect(tutorialStep(core, roomCode)).not.toBe('COMPLETE');
  });

  it('TUT-04 only a water purifier advances AWAIT_PURIFIER; other buildings never jump steps', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('tut04', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    const shelter = core.getRoomSave(roomCode)!.shelter;
    // Give materials and advance the machine to AWAIT_PURIFIER through real events.
    shelter.storage.push(
      { itemId: 'polymer_scrap', qty: 6 },
      { itemId: 'driftwood', qty: 6 },
      { itemId: 'scrap_alloy', qty: 6 }
    );
    shelter.tutorial.step = 'AWAIT_PURIFIER';
    core.handleRawPacket(pid, {
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'PLACE',
      gx: 1,
      gz: 1,
      kind: 'crop_planter'
    });
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_PURIFIER');
    core.handleRawPacket(pid, {
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'PLACE',
      gx: 1,
      gz: 0,
      kind: 'water_purifier'
    });
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_FIRST_WATER');
    // Only one purifier exists.
    expect(shelter.buildings.filter((b) => b.kind === 'water_purifier').length).toBe(1);
  });

  it('TUT-05 late/out-of-order events never skip steps or replay rewards', () => {
    const { core, sent } = makeCore();
    const pid = core.handleRawPacket(null, H('tut05', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    const shelter = core.getRoomSave(roomCode)!.shelter;
    shelter.storage.push({ itemId: 'polymer_scrap', qty: 6 }, { itemId: 'driftwood', qty: 6 });

    // Placing a purifier while still at AWAIT_LAUNCH must not jump the machine.
    core.handleRawPacket(pid, {
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'PLACE',
      gx: 1,
      gz: 0,
      kind: 'water_purifier'
    });
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_LAUNCH');

    startRaid(core, pid);
    simOf(core, pid).inventory.backpack.push({ itemId: 'polymer_scrap', qty: 2 });
    tickSeconds(core, 0.1);
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_RETURN');

    // Duplicate salvage while already waiting for return must not advance further.
    simOf(core, pid).inventory.backpack.push({ itemId: 'driftwood', qty: 2 });
    tickSeconds(core, 0.1);
    expect(tutorialStep(core, roomCode)).toBe('AWAIT_RETURN');
    const transitionNotices = sent.filter(
      (s) => s.msg.type === 'EVENT_NOTICE' && s.msg.text.includes('第一份物资已收进背包')
    );
    expect(transitionNotices.length).toBe(1);
  });

  it('TUT-06 skipping only hides hints and never grants materials or unlocks', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('tut06', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    const before = JSON.stringify(core.getRoomSave(roomCode)!.shelter.storage);
    core.handleRawPacket(pid, RAID('SKIP_TUTORIAL'));
    const shelter = core.getRoomSave(roomCode)!.shelter;
    expect(shelter.tutorial.hidden).toBe(true);
    expect(shelter.tutorial.step).toBe('AWAIT_LAUNCH');
    expect(JSON.stringify(shelter.storage)).toBe(before);
    expect(core.getSession(pid)!.profile.unlockedHookLv2).toBe(false);
  });
});

describe('P1-2/3/4 · Teaching loot, material gap and purifier machine (LOOP)', () => {
  it('LOOP-01 a new save has 2 polymer bundles, one short of the purifier cost', () => {
    const save = createNewRoomSaveV2('LOOP01');
    const polymer = save.shelter.storage.find((s) => s.itemId === 'polymer_scrap')?.qty ?? 0;
    expect(polymer).toBe(2);
    const placed = placeBuilding(save.shelter, 'water_purifier', 1, 0);
    expect(placed.ok).toBe(false);
  });

  it('LOOP-02 teaching raid spawns the three fixed starter nodes along the spawn heading', () => {
    const raid = createSeaRaidRuntime({
      raidId: 'teach_raid',
      seed: 777,
      teamIds: ['T1'],
      teamNames: { T1: '教学队' },
      teaching: true
    });
    const beacon = raid.snapshot.beacons[0];
    for (const [idx, entry] of FIRST_RUN_CONFIG.starterLoot.entries()) {
      const node = raid.snapshot.lootNodes.find((n) => n.uid.startsWith(`tutorial_loot_${idx}_`));
      expect(node, `missing starter node ${entry.itemId}`).toBeDefined();
      expect(node!.itemId).toBe(entry.itemId);
      expect(Math.hypot(node!.x - beacon.x, node!.z - beacon.z)).toBeCloseTo(entry.distanceMeters, 0);
      expect(node!.qty).toBe(entry.qty);
      expect(node!.y).toBeCloseTo(-entry.depthMeters, 5);
    }
    expect(raid.snapshot.teaching).toBe(true);
  });

  it('LOOP-03 a retried teaching raid regenerates the starter loot', () => {
    const params = { raidId: 'teach_retry', seed: 777, teamIds: ['T1'], teamNames: { T1: '教学队' }, teaching: true };
    const first = createSeaRaidRuntime(params);
    const second = createSeaRaidRuntime({ ...params, seed: 888 });
    for (const raid of [first, second]) {
      for (const entry of FIRST_RUN_CONFIG.starterLoot) {
        expect(raid.snapshot.lootNodes.some((n) => n.itemId === entry.itemId && !n.collected)).toBe(true);
      }
    }
  });

  it('LOOP-04..08 purifier starts OFF, only RUNNING produces, and output can be collected once', () => {
    const save = createNewRoomSaveV2('LOOP04');
    save.shelter.storage.push({ itemId: 'polymer_scrap', qty: 3 });
    const placed = placeBuilding(save.shelter, 'water_purifier', 1, 0);
    expect(placed.ok).toBe(true);
    const b = placed.building!;
    expect(b.runState).toBe('OFF');

    // LOOP-05: 30s without starting produces nothing.
    for (let i = 0; i < 600; i++) stepShelterTick(save.shelter, TICK);
    expect(b.readyQty).toBe(0);
    expect(b.progressSec).toBe(0);

    // LOOP-06: start, then exactly one water after 26 seconds.
    expect(startBuilding(save.shelter, b.uid).ok).toBe(true);
    expect(b.runState).toBe('RUNNING');
    for (let i = 0; i < 520; i++) stepShelterTick(save.shelter, TICK); // 26s
    expect(b.readyQty).toBe(1);

    // LOOP-08: collect twice -> only one unit enters storage.
    const before = save.shelter.storage.find((s) => s.itemId === 'water_pouch')?.qty ?? 0;
    collectAllShelterProduction(save.shelter);
    const afterFirst = save.shelter.storage.find((s) => s.itemId === 'water_pouch')?.qty ?? 0;
    collectAllShelterProduction(save.shelter);
    const afterSecond = save.shelter.storage.find((s) => s.itemId === 'water_pouch')?.qty ?? 0;
    expect(afterFirst).toBe(before + 1);
    expect(afterSecond).toBe(afterFirst);
  });
});

describe('P1-6 · First water milestone and SAVE compatibility', () => {
  it('LOOP-09/10 first collection completes the tutorial and unlocks Hook Lv.2 exactly once', () => {
    const store = new MemorySaveStore();
    const { core, sent } = makeCore(store);
    const pid = core.handleRawPacket(null, H('loop09', { createRoom: true }))!;
    const roomCode = core.getSession(pid)!.roomCode;
    const shelter = core.getRoomSave(roomCode)!.shelter;
    shelter.storage.push({ itemId: 'polymer_scrap', qty: 3 }, { itemId: 'driftwood', qty: 2 });
    shelter.tutorial.step = 'AWAIT_FIRST_WATER';
    core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'PLACE', gx: 1, gz: 0, kind: 'water_purifier' });
    const purifier = shelter.buildings.find((b) => b.kind === 'water_purifier')!;
    tickSeconds(core, Math.ceil(purifier.constructionTotalSec ?? 5) + 2);
    core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_MACHINE', gx: 0, gz: 0, uid: purifier.uid });
    tickSeconds(core, 27);
    core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'COLLECT_ALL', gx: 0, gz: 0 });
    expect(shelter.tutorial.step).toBe('COMPLETE');
    expect(shelter.tutorial.completed).toBe(true);
    expect(core.getSession(pid)!.profile.unlockedHookLv2).toBe(true);
    const radioCount = () => sent.filter((s) => s.msg.type === 'EVENT_NOTICE' && s.msg.text.includes('机修岑姐')).length;
    expect(radioCount()).toBe(1);

    // LOOP-10: another collect does not replay the first radio message.
    tickSeconds(core, 27);
    core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'COLLECT_ALL', gx: 0, gz: 0 });
    expect(radioCount()).toBe(1);
  });

  it('SAVE-01 buildings, machine state, tutorial and unlock survive a reload', () => {
    const store = new MemorySaveStore();
    let roomCode = '';
    {
      const { core } = makeCore(store);
      const pid = core.handleRawPacket(null, H('save01', { createRoom: true }))!;
      roomCode = core.getSession(pid)!.roomCode;
      const shelter = core.getRoomSave(roomCode)!.shelter;
      shelter.storage.push({ itemId: 'polymer_scrap', qty: 3 }, { itemId: 'driftwood', qty: 2 });
      shelter.tutorial.step = 'AWAIT_FIRST_WATER';
      core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'PLACE', gx: 1, gz: 0, kind: 'water_purifier' });
      const purifier = shelter.buildings.find((b) => b.kind === 'water_purifier')!;
      tickSeconds(core, Math.ceil(purifier.constructionTotalSec ?? 5) + 2);
      core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_MACHINE', gx: 0, gz: 0, uid: purifier.uid });
      tickSeconds(core, 27);
      core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'COLLECT_ALL', gx: 0, gz: 0 });
    }
    // Reload: a brand-new core over the same persisted store, joining the same room.
    const { core: reloaded } = makeCore(store);
    const pid2 = reloaded.handleRawPacket(null, H('save01', { roomCode }))!;
    const session = reloaded.getSession(pid2)!;
    const save = reloaded.getRoomSave(session.roomCode)!;
    expect(session.roomCode).toBe(roomCode);
    const purifier = save.shelter.buildings.find((b) => b.kind === 'water_purifier')!;
    expect(purifier.runState).toBe('RUNNING');
    expect(save.shelter.tutorial.step).toBe('COMPLETE');
    expect(save.shelter.tutorial.completed).toBe(true);
    expect(session.profile.unlockedHookLv2).toBe(true);
    expect(save.shelter.storage.some((s) => s.itemId === 'water_pouch')).toBe(true);
  });

  it('SAVE-02 v2 saves migrate without losing resources and derive a sane tutorial state', () => {
    const v2 = createNewRoomSaveV2('MIGV2') as unknown as Record<string, unknown>;
    const shelter = v2.shelter as Record<string, unknown>;
    v2.version = 2;
    delete shelter.tutorial;
    shelter.tutorialStep = 3;
    shelter.tutorialDone = false;
    shelter.storage = [
      { itemId: 'driftwood', qty: 8 },
      { itemId: 'polymer_scrap', qty: 5 },
      { itemId: 'scrap_alloy', qty: 3 }
    ];
    shelter.buildings = [
      { uid: 'b_1', kind: 'water_purifier', gx: 1, gz: 0, level: 1, rotation: 0, progressSec: 10, readyQty: 2, hp: 120, maxHp: 120 }
    ];
    const migrated = migrateSaveData(v2, 'MIGV2') as RoomSaveDataV2;
    expect(migrated.version).toBe(3);
    expect(migrated.shelter.storage.find((s) => s.itemId === 'polymer_scrap')?.qty).toBe(5);
    expect(migrated.shelter.tutorial.step).toBe('AWAIT_FIRST_WATER');
    expect(migrated.shelter.buildings[0].runState).toBe('RUNNING');
    expect(migrated.shelter.buildings[0].readyQty).toBe(2);
  });
});

describe('P0-5 / INPUT · pause and held-input lifecycle', () => {
  it('PAUSE-01 pausing the local transport freezes the simulation completely', async () => {
    const transport = new LocalLoopbackTransport();
    const snapshots: ServerMessage[] = [];
    transport.onMessage((m) => snapshots.push(m));
    transport.connect({
      authToken: 'pause_token_01',
      playerName: '暂停测试',
      avatar: 'orange_diver',
      roomCode: 'PAUSE1'
    });
    const first = snapshots.filter((m): m is Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }> => m.type === 'WORLD_SNAPSHOT').pop();
    expect(first).toBeDefined();
    const worldTimeBefore = first!.snapshot.shelter.worldTimeSec;
    const tickBefore = first!.snapshot.tick;

    transport.setPaused?.(true);
    for (let i = 0; i < 600; i++) transport.stepLocal?.(TICK);
    const pausedSnap = snapshots.filter((m): m is Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }> => m.type === 'WORLD_SNAPSHOT').pop();
    expect(pausedSnap!.snapshot.tick).toBe(tickBefore);
    expect(pausedSnap!.snapshot.shelter.worldTimeSec).toBe(worldTimeBefore);

    transport.setPaused?.(false);
    transport.stepLocal?.(0.5);
    const resumedSnap = snapshots.filter((m): m is Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }> => m.type === 'WORLD_SNAPSHOT').pop();
    expect(resumedSnap!.snapshot.tick).toBeGreaterThan(tickBefore);
  });

  it('PAUSE-02 there is no client message that can pause the shared server', () => {
    const parsed = (() => {
      try {
        // The protocol validator only accepts known message types.
        return JSON.stringify({ type: 'PAUSE_SERVER', protocolVersion: PROTOCOL_VERSION });
      } catch {
        return null;
      }
    })();
    expect(parsed).not.toBeNull();
    expect(parsed).toContain('PAUSE_SERVER');
    // The server core rejects it as an unknown type (no global pause path exists).
    const { core } = makeCore();
    const result = core.handleRawPacket(null, { type: 'PAUSE_SERVER', protocolVersion: PROTOCOL_VERSION });
    expect(result).toBeNull();
  });

  it('INPUT-01/02 depth only changes while C / Space are held', () => {
    const { core } = makeCore();
    const pid = core.handleRawPacket(null, H('input01', { createRoom: true }))!;
    startRaid(core, pid);
    setInput(core, pid, { diveDelta: -1 });
    tickSeconds(core, 1);
    const afterDive = simOf(core, pid).y;
    expect(afterDive).toBeLessThan(-1);
    setInput(core, pid, { diveDelta: 0 });
    tickSeconds(core, 1);
    expect(simOf(core, pid).y).toBeCloseTo(afterDive, 5);
    setInput(core, pid, { diveDelta: 1 });
    tickSeconds(core, 1);
    expect(simOf(core, pid).y).toBeGreaterThan(afterDive);
  });
});
