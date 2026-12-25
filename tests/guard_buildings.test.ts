import { describe, expect, it } from 'vitest';
import { BUILDINGS, BUILDING_ORDER } from '../src/shared/config/buildings.ts';
import { formatBuildingStats } from '../src/shared/config/buildingStats.ts';
import { CORAL_REST_SEC, OTTER_HEAL, OTTER_WOOD_KEPT, OTTER_WORK, SHRIMP, SHRIMP_FLIGHT_SEC } from '../src/shared/config/guard.ts';
import { BUILDING_UNLOCKS } from '../src/shared/config/progression.ts';
import { SHELTER_DEFENSE_CONFIG } from '../src/shared/config/shelterDefense.ts';
import { WALL_DEFS, WALL_ORDER, getWallSpec, isWallKind } from '../src/shared/config/walls.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { encodeShelterWire } from '../src/shared/protocol/snapshotWire.ts';
import { createInitialShelterState, migrateSaveData } from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { collectBaseAlerts } from '../src/shared/sim/baseAlerts.ts';
import { openWaterSide, workSide } from '../src/shared/sim/ecologyOps.ts';
import { growCoral, guardHalt, nextRepairKey, shrimpSide, shrimpWaveCuts, stepOtters } from '../src/shared/sim/guardOps.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import { stepShelterDefense } from '../src/shared/sim/shelterDefense.ts';
import { planRepairAll } from '../src/shared/sim/shelterOps.ts';
import { placeWall, repairWall, stepShelterTick, upgradeWall } from '../src/shared/sim/shelterSim.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { CombatEventTracker } from '../src/client/net/combatEvents.ts';
import { renderBuildDrawer } from '../src/client/ui/drawers/buildDrawer.ts';
import { renderGuardChip, renderGuardNote } from '../src/client/ui/guardNote.ts';
import type {
  AuthoritativeWorldSnapshot, BarricadeSide, BuildingKind, ItemId, PlacedBuilding, RaftWallState, ShelterFishState, ShelterState
} from '../src/shared/types.ts';

const LEVELS = [1, 2, 3] as const;
const costs = (list: { itemId: ItemId; qty: number }[]) => Object.fromEntries(list.map((c) => [c.itemId, c.qty]));

/** A 6x6 raft (cells -3..2) in calm weather with nothing on it and nobody attacking. */
function raft(captain = 1): ShelterState {
  const shelter = createInitialShelterState('GUARD', false);
  shelter.tutorial.completed = true;
  shelter.progression.level = captain;
  shelter.buildings = [];
  shelter.walls = [];
  shelter.storage = [{ itemId: 'driftwood', qty: 60 }];
  shelter.weatherTimerSec = 1e9;
  shelter.tiles = [];
  for (let gx = -3; gx < 3; gx++) for (let gz = -3; gz < 3; gz++) shelter.tiles.push({ gx, gz, tier: 1, hp: 100, maxHp: 100 });
  Object.assign(shelter.defense, { phase: 'WAVE', fish: [], shots: [], prepSec: 1e9, surgeTimerSec: 1e9, surgeWarnSec: 0 });
  return shelter;
}
const tile = (s: ShelterState, gx: number, gz: number) => s.tiles.find((t) => t.gx === gx && t.gz === gz)!;

function place(shelter: ShelterState, kind: BuildingKind, gx: number, gz: number, more: Partial<PlacedBuilding> = {}): PlacedBuilding {
  const hp = BUILDINGS[kind].levels[more.level ?? 1].maxHp;
  const b: PlacedBuilding = { uid: `t_${kind}_${gx}_${gz}`, kind, gx, gz, level: 1, rotation: 0, progressSec: 0, readyQty: 0, hp, maxHp: hp, ...more };
  shelter.buildings.push(b);
  return b;
}

/** Coral in the water in front of a plate of the south edge row (gz 2), or anywhere else. */
function coral(shelter: ShelterState, level: 1 | 2 | 3, gx: number, gz = 3, side: BarricadeSide = 'N'): RaftWallState {
  const hp = getWallSpec('coral_wall', level).maxHp;
  const w: RaftWallState = { uid: `c_${gx}_${gz}`, kind: 'coral_wall', gx, gz, side, level, hp, maxHp: hp };
  shelter.walls!.push(w);
  return w;
}

function fish(shelter: ShelterState, x: number, z: number, more: Partial<ShelterFishState> = {}): ShelterFishState {
  const f: ShelterFishState = {
    uid: `f${shelter.defense.fish.length}`, kind: 'mutant', x, y: 0, z, angle: 0, hp: 500, maxHp: 500, speed: 0, scale: 1,
    targetGx: 0, targetGz: 2, biteCooldownSec: 0, biteFlashSec: 0, attackAnimSec: 0, collisionRadius: 0.8, attackKind: 'bite', targetUid: null, ...more
  };
  shelter.defense.fish.push(f);
  return f;
}
const guard = (s: ShelterState, seconds: number) => {
  for (let t = 0; t < seconds - 1e-6; t += 0.05) { s.worldTimeSec += 0.05; stepShelterDefense(s, 0.05); }
};
const otter = (s: ShelterState, seconds: number) => { for (let t = 0; t < seconds - 1e-6; t += 0.1) stepOtters(s, 0.1); };

function wave(shelter: ShelterState): void {
  shelter.defense.surgeWarnSec = 0.05;
  stepShelterDefense(shelter, 0.1);
}
const lost = (s: ShelterState, gx: number, gz: number) => 100 - tile(s, gx, gz).hp;

function world(captain: number) {
  const notices: string[] = [];
  const core = new AuthoritativeServerCore({
    store: new MemorySaveStore(),
    sender: (_pid, msg: ServerMessage) => { if ('text' in msg && typeof msg.text === 'string') notices.push(msg.text); },
    nowMsFn: () => 1_700_000_000_000
  });
  const pid = core.handleRawPacket(null, { type: 'HELLO', protocolVersion: PROTOCOL_VERSION, authToken: 'guard_owner_token', playerName: 'guard', avatar: 'orange_diver', createRoom: true })!;
  const shelter = core.getRoomSave(core.getSession(pid)!.roomCode)!.shelter;
  Object.assign(shelter, { buildings: [], walls: [], tiles: raft().tiles });
  shelter.tutorial.completed = true;
  shelter.progression.level = captain;
  shelter.storage = (['driftwood', 'polymer_scrap', 'scrap_alloy', 'copper_coil', 'titanium_frame', 'sea_salt'] as const).map((itemId) => ({ itemId, qty: 99 }));
  const act = (action: string, more: object) => core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action, gx: 0, gz: 0, ...more });
  return { shelter, act, notices, count: (kind: BuildingKind) => shelter.buildings.filter((b) => b.kind === kind).length };
}

describe('the agreed table', () => {
  it('prices, health and unlocks are the approved ones', () => {
    const { otter_repair: o, snap_cannon: s } = BUILDINGS;
    expect(costs(o.buildCosts)).toEqual({ driftwood: 8, scrap_alloy: 2, polymer_scrap: 2 });
    expect(costs(o.levels[2].upgradeCosts)).toEqual({ scrap_alloy: 4, copper_coil: 1 });
    expect(costs(o.levels[3].upgradeCosts)).toEqual({ titanium_frame: 1, copper_coil: 2, polymer_scrap: 4 });
    expect(costs(s.buildCosts)).toEqual({ driftwood: 4, scrap_alloy: 2, copper_coil: 1 });
    expect(costs(s.levels[2].upgradeCosts)).toEqual({ scrap_alloy: 3, copper_coil: 2 });
    expect(costs(s.levels[3].upgradeCosts)).toEqual({ titanium_frame: 2, copper_coil: 2 });
    const c = WALL_DEFS.coral_wall;
    expect(costs(c.buildCosts)).toEqual({ driftwood: 3, scrap_alloy: 3, sea_salt: 2 });
    expect(costs(c.levels[2].upgradeCosts)).toEqual({ sea_salt: 3, polymer_scrap: 2 });
    expect(costs(c.levels[3].upgradeCosts)).toEqual({ titanium_frame: 1, sea_salt: 4 });
    expect(LEVELS.map((l) => o.levels[l].maxHp)).toEqual([130, 180, 250]);
    expect(LEVELS.map((l) => s.levels[l].maxHp)).toEqual([140, 200, 280]);
    expect(LEVELS.map((l) => c.levels[l].maxHp)).toEqual([220, 320, 440]);
    expect(LEVELS.map((l) => [c.levels[l].waveShare, c.levels[l].regrowPerMin])).toEqual([[0.6, 30], [0.8, 60], [1, 100]]);
    expect(BUILDING_UNLOCKS.otter_repair).toMatchObject({ level: 6 });
    expect(BUILDING_UNLOCKS.snap_cannon).toMatchObject({ level: 4 });
    expect(BUILDING_ORDER).toEqual(expect.arrayContaining(['otter_repair', 'snap_cannon']));
    expect(WALL_ORDER).toContain('coral_wall');
  });

  it('a raft may have one otter and two shrimps, and the captain needs the level', () => {
    const young = world(3);
    young.act('PLACE', { kind: 'snap_cannon', gx: 0, gz: 2 });
    expect(young.count('snap_cannon')).toBe(0);
    const w = world(6);
    for (const gx of [-2, 0, 1]) w.act('PLACE', { kind: 'snap_cannon', gx, gz: 2 });
    expect(w.count('snap_cannon')).toBe(2);
    for (const gx of [-2, 0]) w.act('PLACE', { kind: 'otter_repair', gx, gz: 0 });
    expect(w.count('otter_repair')).toBe(1);
    expect(w.notices.some((n) => n.includes('最多 2 座')) && w.notices.some((n) => n.includes('最多 1 座'))).toBe(true);
    // Moving the only otter is not building a second one.
    const uid = w.shelter.buildings.find((b) => b.kind === 'otter_repair')!.uid;
    for (const b of w.shelter.buildings) delete b.constructionSec;
    w.act('RELOCATE', { uid, gx: -1, gz: -1 });
    expect(w.shelter.buildings.find((b) => b.uid === uid)).toMatchObject({ gx: -1, gz: -1 });
  });
});

describe('otter repair station', () => {
  it.each(LEVELS)('level %i mends the worst piece first, for one plank a job', (level) => {
    const s = raft();
    const b = place(s, 'otter_repair', 0, 0, { level });
    tile(s, 1, 1).hp = 30;
    tile(s, 2, 2).hp = 10;
    const { jobSec, workers } = OTTER_WORK[level];
    otter(s, 1);
    expect(b.repairTargets).toEqual(workers === 2 ? ['t:2,2', 't:1,1'] : ['t:2,2']);
    expect([tile(s, 2, 2).hp, countItemInStacks(s.storage, 'driftwood')]).toEqual([10, 60]);
    otter(s, jobSec);
    expect(tile(s, 2, 2).hp).toBe(10 + OTTER_HEAL);
    expect(tile(s, 1, 1).hp).toBe(workers === 2 ? 30 + OTTER_HEAL : 30);
    expect(countItemInStacks(s.storage, 'driftwood')).toBe(60 - workers);
  });

  it('mends facilities and built walls, itself included, but never coral, sites or scratches', () => {
    const s = raft();
    const b = place(s, 'otter_repair', 0, 0);
    expect(nextRepairKey(s)).toBeNull();
    tile(s, 0, 1).hp = 80;
    expect(nextRepairKey(s)).toBeNull();
    coral(s, 1, 0).hp = 5;
    place(s, 'storage_chest', 1, 1, { hp: 1, constructionSec: 4 });
    expect(nextRepairKey(s)).toBeNull();
    b.hp = 40;
    expect(nextRepairKey(s)).toBe(`b:${b.uid}`);
    const barrel: RaftWallState = { uid: 'w1', kind: 'barrel_wall', gx: 2, gz: 2, side: 'S', level: 1, hp: 10, maxHp: 200 };
    s.walls!.push(barrel);
    expect(nextRepairKey(s)).toBe('w:w1');
    otter(s, 21);
    expect(barrel.hp).toBe(10 + OTTER_HEAL);
  });

  it('leaves the last ten planks alone and goes on where it stopped', () => {
    const s = raft();
    const b = place(s, 'otter_repair', 0, 0);
    tile(s, 1, 1).hp = 20;
    otter(s, 12);
    s.storage = [{ itemId: 'driftwood', qty: OTTER_WOOD_KEPT }];
    otter(s, 60);
    expect([tile(s, 1, 1).hp, countItemInStacks(s.storage, 'driftwood')]).toEqual([20, OTTER_WOOD_KEPT]);
    expect(guardHalt(s, b)).toBe('no_wood');
    s.storage[0].qty = OTTER_WOOD_KEPT + 1;
    otter(s, 9);
    expect([tile(s, 1, 1).hp, countItemInStacks(s.storage, 'driftwood')]).toEqual([80, OTTER_WOOD_KEPT]);
  });

  it('drops a job when the piece is gone or mended by somebody else, and pays nothing', () => {
    const s = raft();
    const b = place(s, 'otter_repair', 0, 0);
    tile(s, 1, 1).hp = 20;
    otter(s, 15);
    tile(s, 1, 1).hp = 100;
    otter(s, 1);
    expect([b.repairTargets, b.progressSec]).toEqual([[null], 0]);
    tile(s, 2, 1).hp = 20;
    otter(s, 15);
    s.tiles = s.tiles.filter((t) => t.gx !== 2 || t.gz !== 1);
    otter(s, 30);
    expect(countItemInStacks(s.storage, 'driftwood')).toBe(60);
    // A plate that fell into the sea is not laid again.
    expect(s.tiles).toHaveLength(35);
  });

  it('works on while the crew is at sea, and not while it is being built or broken', () => {
    const s = raft();
    const b = place(s, 'otter_repair', 0, 0, { constructionSec: 30 });
    tile(s, 1, 1).hp = 20;
    otter(s, 25);
    expect(tile(s, 1, 1).hp).toBe(20);
    delete b.constructionSec;
    for (let t = 0; t < 22; t += 0.5) stepShelterTick(s, 0.5, { defense: false, rng: () => 0.5 });
    expect(tile(s, 1, 1).hp).toBeGreaterThan(75);
    tile(s, 1, 1).hp = 20;
    b.hp = 0;
    otter(s, 40);
    expect(tile(s, 1, 1).hp).toBe(20);
  });
});

describe('coral breakwater', () => {
  it.each(LEVELS)('level %i takes its share of a rogue wave for the plate behind it', (level) => {
    const bare = raft(6);
    const s = raft(6);
    const w = coral(s, level, 0);
    wave(bare);
    wave(s);
    const share = getWallSpec('coral_wall', level).waveShare!;
    const full = lost(bare, 0, 2);
    expect(full).toBeGreaterThan(5);
    expect(lost(s, 0, 2)).toBeCloseTo(full * (1 - share), 5);
    expect(lost(s, 1, 2)).toBeCloseTo(full, 5);
    expect(w.maxHp - w.hp).toBeCloseTo(SHELTER_DEFENSE_CONFIG.surgeDamage * share, 5);
  });

  it('covers a corner plate from one side, and two pieces do not add up', () => {
    const one = raft(6);
    coral(one, 1, 2);
    const two = raft(6);
    coral(two, 1, 2);
    coral(two, 1, 3, 2, 'W');
    wave(one);
    wave(two);
    expect(lost(one, 2, 2)).toBeCloseTo(lost(two, 2, 2), 5);
    expect(two.walls!.filter((w) => w.hp < w.maxHp)).toHaveLength(1);
  });

  it('rests eight seconds after a blow, then grows by the table', () => {
    for (const level of LEVELS) {
      const s = raft();
      const w = coral(s, level, 0);
      Object.assign(w, { hp: 100, restSec: CORAL_REST_SEC });
      for (let t = 0; t < 7.9; t += 0.1) growCoral(s, 0.1);
      expect(w.hp).toBe(100);
      for (let t = 0; t < 60.2; t += 0.1) growCoral(s, 0.1);
      expect(w.hp).toBeCloseTo(100 + getWallSpec('coral_wall', level).regrowPerMin!, 0);
      expect(w.restSec).toBeUndefined();
      for (let t = 0; t < 900; t++) growCoral(s, 1);
      expect(w.hp).toBe(w.maxHp);
    }
  });

  it('leaves its frame when eaten, shelters nothing until 30 % are back, then stands again', () => {
    const s = raft(6);
    const w = coral(s, 1, 0);
    w.hp = 5;
    wave(s);
    expect(s.walls).toContain(w);
    expect(w).toMatchObject({ hp: 0, broken: true });
    const before = tile(s, 0, 2).hp;
    const other = tile(s, 1, 2).hp;
    w.hp = 40;
    wave(s);
    expect([w.hp, before - tile(s, 0, 2).hp]).toEqual([40, other - tile(s, 1, 2).hp]);
    delete w.restSec;
    w.hp = 0.3 * w.maxHp - 0.2;
    expect(growCoral(s, 1)).toEqual([w]);
    expect(w.broken).toBeUndefined();
    wave(s);
    expect(w.hp).toBeLessThan(0.3 * w.maxHp);
  });

  it('is bitten before the plate, neither slows nor scratches, and needs no repair', () => {
    const s = raft(6);
    const w = coral(s, 1, 0);
    const swimmer = fish(s, 0, 11, { speed: 2 });
    const boomed = raft(6);
    boomed.walls!.push({ ...w, kind: 'water_boom', uid: 'boom' });
    const caught = fish(boomed, 0, 11, { speed: 2 });
    guard(s, 1.5);
    guard(boomed, 1.5);
    expect(swimmer.hp).toBe(500);
    expect(swimmer.z).toBeLessThan(caught.z);
    guard(s, 6);
    expect(w.hp).toBeLessThan(w.maxHp);
    expect(w.restSec).toBeGreaterThan(0);
    expect(tile(s, 0, 2).hp).toBe(100);
    w.hp = 50;
    expect(repairWall(s, w.uid).ok).toBe(false);
    expect(planRepairAll(s).total).toBe(0);
    expect(collectBaseAlerts(s).byKind.damaged.some((a) => a.uid === w.uid)).toBe(false);
    s.storage = [{ itemId: 'sea_salt', qty: 9 }, { itemId: 'polymer_scrap', qty: 9 }];
    Object.assign(w, { broken: true, restSec: 4, hp: 0 });
    expect(upgradeWall(s, w.uid).ok).toBe(true);
    expect(w).toMatchObject({ level: 2, hp: 320, maxHp: 320 });
    expect(w.broken ?? w.restSec).toBeUndefined();
  });

  it('stands in the sea against the deck, one per cell, and blocks the side of an oyster rack', () => {
    const s = raft();
    s.storage.push({ itemId: 'scrap_alloy', qty: 20 }, { itemId: 'sea_salt', qty: 20 });
    expect(placeWall(s, 'coral_wall', 0, 0, 'N').ok).toBe(false);
    expect(placeWall(s, 'coral_wall', 0, 5, 'N').ok).toBe(false);
    expect(openWaterSide(s, 0, 2)).toBe('S');
    expect(placeWall(s, 'coral_wall', 0, 3, 'N').ok).toBe(true);
    expect(placeWall(s, 'coral_wall', 0, 3, 'N').ok).toBe(false);
    expect(openWaterSide(s, 0, 2)).toBeNull();
    // The frame stays in the way when the coral is gone.
    Object.assign(s.walls![0], { hp: 0, broken: true });
    expect(openWaterSide(s, 0, 2)).toBeNull();
    expect(workSide(s, 'snap_cannon', 0, 2)).toBe('S');
  });
});

describe('snapping shrimp', () => {
  it.each(LEVELS)('level %i hits and throws back everything around its mark, on the beat of the table', (level) => {
    const s = raft();
    const b = place(s, 'snap_cannon', 0, 2, { level, progressSec: SHRIMP[level].everySec });
    const spec = SHRIMP[level];
    const near = fish(s, 0, 12, { collisionRadius: 1 });
    const beside = fish(s, 2.2, 12.4, { collisionRadius: 1 });
    const far = fish(s, 9, 14, { collisionRadius: 1 });
    stepShelterDefense(s, 0.05);
    expect(s.defense.shots).toHaveLength(1);
    expect(s.defense.shots[0]).toMatchObject({ snap: 'fish', fromUid: b.uid, targetUid: near.uid, flightSec: SHRIMP_FLIGHT_SEC });
    guard(s, 0.9);
    expect(near.hp).toBe(500);
    guard(s, 0.3);
    expect([near.hp, beside.hp, far.hp]).toEqual([500 - spec.damage, 500 - spec.damage, 500]);
    expect(near.shove && beside.shove && !far.shove).toBeTruthy();
    // Total way of the throw: speed times 0.3 s.
    expect(Math.hypot(near.shove!.vx, near.shove!.vz) * SHELTER_DEFENSE_CONFIG.turretGustPushSec).toBeCloseTo(spec.push, 5);
    expect(near.shove!.vz).toBeGreaterThan(0);
    expect(b.progressSec).toBeLessThan(1.5);
  });

  it('prefers a puffer that is about to blow, and waits with a full claw while nothing is near', () => {
    const s = raft();
    const b = place(s, 'snap_cannon', 0, 2);
    guard(s, 20);
    expect([b.progressSec, s.defense.shots.length]).toEqual([8, 0]);
    fish(s, 0, 9);
    const puffer = fish(s, 3, 13, { kind: 'mine_puffer', attackKind: 'explode', chargeSec: 1.4 });
    stepShelterDefense(s, 0.05);
    expect(s.defense.shots[0].targetUid).toBe(puffer.uid);
  });

  it('pushes heavy bodies less and leaves a fish alone that was just thrown', () => {
    const s = raft();
    place(s, 'snap_cannon', 0, 2, { progressSec: 8 });
    const whale = fish(s, 0, 12, { collisionRadius: 2 });
    guard(s, 1.2);
    expect(Math.hypot(whale.shove!.vx, whale.shove!.vz) * SHELTER_DEFENSE_CONFIG.turretGustPushSec).toBeCloseTo(SHRIMP[1].push / 2, 5);
    const t = raft();
    place(t, 'snap_cannon', 0, 2, { progressSec: 8 });
    fish(t, 0, 12, { shove: { vx: 0, vz: 0, sec: 0, immuneSec: 2 } });
    stepShelterDefense(t, 0.05);
    expect(t.defense.shots).toHaveLength(0);
  });

  it('needs the edge of the raft, may fire over coral, and stands still when walled in', () => {
    const w = world(6);
    w.act('PLACE', { kind: 'snap_cannon', gx: 0, gz: 0 });
    expect(w.count('snap_cannon')).toBe(0);
    const s = raft();
    const b = place(s, 'snap_cannon', 0, 2, { progressSec: 8 });
    coral(s, 1, 0);
    expect([shrimpSide(s, b), guardHalt(s, b)]).toEqual(['S', null]);
    s.walls = [{ uid: 'w', kind: 'barrel_wall', gx: 0, gz: 2, side: 'S', level: 1, hp: 9, maxHp: 9 }];
    fish(s, 0, 12);
    stepShelterDefense(s, 0.05);
    expect([shrimpSide(s, b), guardHalt(s, b), s.defense.shots.length]).toEqual([null, 'no_water', 0]);
  });

  it.each(LEVELS)('level %i weakens a rogue wave on the plates in front of it only', (level) => {
    const bare = raft(6);
    const s = raft(6);
    place(s, 'snap_cannon', -1, 2, { level });
    expect([...shrimpWaveCuts(s).keys()].sort()).toEqual(
      s.tiles.filter((t) => t.gz === 2 && Math.abs(t.gx + 1) <= level).map((t) => `${t.gx},${t.gz}`).sort()
    );
    wave(bare);
    wave(s);
    expect(lost(s, -2, 2)).toBeCloseTo(lost(bare, -2, 2) * (1 - SHRIMP[level].waveCut), 5);
    expect(lost(s, 0, -3)).toBeCloseTo(lost(bare, 0, -3), 5);
  });

  it('takes the better of two shrimps, and coral takes its share of what is left', () => {
    const bare = raft(6);
    const s = raft(6);
    place(s, 'snap_cannon', -1, 2);
    place(s, 'snap_cannon', 1, 2, { level: 2 });
    coral(s, 1, 0);
    wave(bare);
    wave(s);
    expect(lost(s, 0, 2)).toBeCloseTo(lost(bare, 0, 2) * (1 - 0.45) * (1 - 0.6), 5);
    expect(s.defense.events.some((e) => e.text.includes('枪虾和珊瑚挡下'))).toBe(true);
  });

  it('fires into the wave just before it strikes, without spending its own shot', () => {
    const s = raft(6);
    const b = place(s, 'snap_cannon', 0, 2, { progressSec: 8 });
    s.defense.surgeWarnSec = SHRIMP_FLIGHT_SEC + 0.15;
    guard(s, 0.1);
    expect(s.defense.shots).toHaveLength(0);
    guard(s, 0.1);
    expect(s.defense.shots[0]).toMatchObject({ snap: 'swell', fromUid: b.uid });
    expect(s.defense.shots[0].pendingDamage).toBeUndefined();
    expect(b.progressSec).toBe(8);
  });
});

describe('saves, wire and screen', () => {
  it('can be taken off the build drawer without losing what already stands', () => {
    const s = raft(1);
    coral(s, 2, 1);
    place(s, 'otter_repair', 0, 0);
    place(s, 'snap_cannon', 0, 2);
    const orders = [WALL_ORDER, BUILDING_ORDER].map((list) => [list as string[], [...list]] as const);
    try {
      for (const [list] of orders) list.splice(0, list.length, ...list.filter((k) => !['coral_wall', 'otter_repair', 'snap_cannon'].includes(k)));
      const back = migrateSaveData(JSON.parse(JSON.stringify({ version: 3, roomCode: 'GUARD', shelter: s, players: {} })))!.shelter;
      expect(back.walls!.map((w) => w.kind)).toEqual(['coral_wall']);
      expect(back.buildings.map((b) => b.kind)).toEqual(expect.arrayContaining(['otter_repair', 'snap_cannon']));
    } finally {
      for (const [list, all] of orders) list.splice(0, list.length, ...all);
    }
    expect(isWallKind('coral_wall')).toBe(true);
    for (const no of ['constructor', 'toString', '', null, 3]) expect(isWallKind(no)).toBe(false);
  });

  it('keeps all three through a save, lets the otter choose anew and the coral stay broken', () => {
    const s = raft(8);
    place(s, 'otter_repair', 0, 0, { level: 3, progressSec: 9, pupSec: 4, repairTargets: ['t:1,1', null] });
    place(s, 'snap_cannon', 0, 2, { level: 2, progressSec: 3 });
    Object.assign(coral(s, 2, 1), { hp: 0, broken: true, restSec: 5 });
    coral(s, 1, 2).hp = 90;
    const back = migrateSaveData(JSON.parse(JSON.stringify({ version: 3, roomCode: 'GUARD', shelter: s, players: {} })))!.shelter;
    expect(back.buildings.map((b) => [b.kind, b.level])).toEqual(expect.arrayContaining([['otter_repair', 3], ['snap_cannon', 2]]));
    const station = back.buildings.find((b) => b.kind === 'otter_repair')!;
    expect([station.progressSec, station.repairTargets, station.pupSec]).toEqual([0, undefined, undefined]);
    expect(back.walls!.map((w) => [w.kind, w.level, w.hp, w.broken ?? false])).toEqual([['coral_wall', 2, 0, true], ['coral_wall', 1, 90, false]]);
  });

  it('sends the running numbers as columns, not as a new raft', () => {
    const s = raft();
    const b = place(s, 'otter_repair', 0, 0, { level: 3 });
    tile(s, 1, 1).hp = 20;
    const w = coral(s, 1, 0);
    Object.assign(w, { hp: 50, restSec: 3 });
    otter(s, 1);
    const first = encodeShelterWire(s).structJson;
    otter(s, 1);
    growCoral(s, 1);
    expect(b.progressSec).toBeGreaterThan(1.5);
    expect(encodeShelterWire(s).structJson).toBe(first);
  });

  it('tells the crew what the otter mends and why a station stands still', () => {
    const s = raft();
    const o = place(s, 'otter_repair', 0, 0);
    expect(renderGuardChip(s, o)).toContain('待命');
    tile(s, 1, 1).hp = 20;
    otter(s, 1);
    expect([renderGuardChip(s, o), renderGuardNote(s, o)]).toEqual([expect.stringContaining('修理中'), expect.stringContaining('正在修：甲板')]);
    s.storage = [];
    expect(renderGuardChip(s, o)).toContain('缺木料');
    const c = place(s, 'snap_cannon', 0, 0);
    expect(renderGuardChip(s, c)).toContain('未工作');
    expect(renderGuardChip(s, place(s, 'storage_chest', 1, 0))).toBe('');
    for (const kind of ['otter_repair', 'snap_cannon'] as const) for (const l of LEVELS) expect(formatBuildingStats(kind, l).length).toBeGreaterThan(8);
  });

  it('offers no repair for coral in the list of walls, only growth', () => {
    const w = world(6);
    Object.assign(coral(w.shelter, 1, 0), { hp: 20, broken: true });
    w.shelter.walls!.push({ uid: 'plain', kind: 'barrel_wall', gx: 2, gz: 2, side: 'S', level: 1, hp: 20, maxHp: 200 });
    const snap = { shelter: w.shelter, selfInventory: { backpack: [], securePod: [] }, selfGear: {} } as unknown as AuthoritativeWorldSnapshot;
    const ctx = { quickBuildAnchor: null, selectedCaptives: new Set(), lampVariety: 'moon' };
    const html = [...['walls', 'wall', 'built', 'defense', 'all']].map((buildCategory) => renderBuildDrawer(snap, { ...ctx, buildCategory } as never)).join('');
    expect(html).toContain('只剩钢架');
    expect(html).toContain('每分钟自己长回 30');
    expect(html).toContain('data-act="repair-wall" data-uid="plain"');
    expect(html).not.toContain('data-act="repair-wall" data-uid="c_0_3"');
  });

  it('gives the claw its own sound event instead of a turret volley', () => {
    const s = raft();
    const tracker = new CombatEventTracker();
    const snap = () => ({ mode: 'SHELTER', shelter: s }) as unknown as AuthoritativeWorldSnapshot;
    tracker.ingest(snap());
    tracker.ingest(snap());
    place(s, 'snap_cannon', 0, 2, { progressSec: 8 });
    fish(s, 0, 12);
    stepShelterDefense(s, 0.05);
    expect(tracker.ingest(snap()).map((e) => e.type)).toEqual(['shrimp_snap']);
  });
});
