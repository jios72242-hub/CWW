import { describe, expect, it, vi } from 'vitest';
import { BUILDINGS, RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import { ADJACENCY_RULES, computeAdjacency } from '../src/shared/config/adjacency.ts';
import { POWER_CONFIG } from '../src/shared/config/power.ts';
import {
  collectShelterProductionDetailed,
  stepShelterTick
} from '../src/shared/sim/shelterSim.ts';
import {
  startShelterDefenseWaveNow,
  stepShelterDefense
} from '../src/shared/sim/shelterDefense.ts';
import {
  assignCaptive,
  captiveCapacity,
  captiveEfficiency,
  extinguishFire,
  feedCaptive,
  generatorOutputs,
  stepCaptives,
  toggleOverload,
  tryAddCaptive,
  unassignCaptive
} from '../src/shared/sim/powerSystem.ts';
import {
  createInitialShelterState,
  createDefaultPlayerProfile,
  createNewRoomSaveV2,
  migrateSaveData
} from '../src/shared/save/saveMigration.ts';
import {
  createSeaRaidRuntime,
  firePlayerHook,
  spawnPlayerInRaid,
  stepSeaRaidTick
} from '../src/shared/sim/seaRaidSim.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import type {
  BuildingKind,
  PirateState,
  PlacedBuilding,
  PlayerSimState,
  ShelterFishState,
  ShelterState
} from '../src/shared/types.ts';

const TILE = RAFT_GRID_CONFIG.tileSizeMeters;

function makeShelter(): ShelterState {
  const shelter = createInitialShelterState('PWR001');
  shelter.buildings = [];
  shelter.storage.push(
    { itemId: 'driftwood', qty: 500 },
    { itemId: 'polymer_scrap', qty: 500 },
    { itemId: 'scrap_alloy', qty: 500 },
    { itemId: 'copper_coil', qty: 500 },
    { itemId: 'titanium_frame', qty: 500 },
    { itemId: 'dried_fish', qty: 5 },
    { itemId: 'sea_greens', qty: 5 }
  );
  shelter.tutorial.completed = true;
  return shelter;
}

function addBuilding(
  shelter: ShelterState,
  kind: BuildingKind,
  gx: number,
  gz: number,
  level: 1 | 2 | 3 = 1
): PlacedBuilding {
  const spec = BUILDINGS[kind].levels[level];
  const b: PlacedBuilding = {
    uid: `b_${kind}_${gx}_${gz}`,
    kind,
    gx,
    gz,
    level,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: spec.maxHp,
    maxHp: spec.maxHp
  };
  shelter.buildings.push(b);
  return b;
}

function makeFish(gx: number, gz: number, dist = 6): ShelterFishState {
  return {
    uid: 'fish_test',
    kind: 'mutant',
    x: gx * TILE + dist,
    y: 0.38,
    z: gz * TILE,
    angle: 0,
    hp: 400,
    maxHp: 400,
    speed: 0,
    targetGx: gx,
    targetGz: gz,
    biteCooldownSec: 0.5,
    biteFlashSec: 0,
    collisionRadius: 0.72,
    attackKind: 'bite',
    attackAnimSec: 0,
    scale: 1.75
  };
}

/** Steps the sim until every stone that is already in the air has landed and settled its damage. */
function stepUntilStonesLand(sh: ShelterState, dt = 0.05): void {
  const pending = new Set(
    sh.defense.shots.filter((s) => s.pendingDamage !== undefined && !s.landed).map((s) => s.id)
  );
  for (let i = 0; i < 40 && pending.size > 0; i++) {
    stepShelterDefense(sh, dt);
    for (const id of pending) {
      const shot = sh.defense.shots.find((s) => s.id === id);
      if (!shot || shot.landed) pending.delete(id);
    }
  }
  if (pending.size > 0) throw new Error('a thrown stone never landed');
}
function makeSimPlayer(id: string): PlayerSimState {
  const profile = createDefaultPlayerProfile(id, id, id, 'orange_diver');
  return {
    playerId: id,
    teamId: 'T1',
    name: id,
    avatar: 'orange_diver',
    alive: true,
    extracted: false,
    inWater: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    facingAngle: 0,
    vitals: profile.vitals,
    gear: profile.gear,
    inventory: profile.inventory,
    hook: {
      active: false,
      returning: false,
      x: 0,
      y: 0,
      z: 0,
      targetX: 0,
      targetY: 0,
      targetZ: 0,
      speed: 0,
      dirX: 0,
      dirY: 0,
      dirZ: -1,
      dist: 0,
      latchedNodeUid: null
    },
    fireCooldownSec: 0,
    attackCooldownSec: 0,
    extractionProgressSec: 0,
    spawnProtectionSec: 0,
    lastDamagerId: null,
    lastDeathReason: null
  };
}

describe('Module 1 · absurd 1x1 adjacency combos', () => {
  it('declares the expected adjacency combos', () => {
    expect(ADJACENCY_RULES.map((r) => r.id)).toEqual([
      'organic_fertilizer',
      'mutant_oxygen',
      'golden_koi',
      'wind_dry',
      'disco_bike',
      'luxury_suite',
      'disco_crops',
      'lightning_salt',
      'sponge_dew',
      'sponge_sea'
    ]);
  });

  it('doubles crop growth when a golden toilet is adjacent', () => {
    const plain = makeShelter();
    const buffed = makeShelter();
    addBuilding(plain, 'crop_planter', 0, 0);
    addBuilding(buffed, 'crop_planter', 0, 0);
    addBuilding(buffed, 'golden_toilet', 1, 0);
    const a = plain.buildings[0];
    const b = buffed.buildings[0];
    stepShelterTick(plain, 10);
    stepShelterTick(buffed, 10);
    expect(computeAdjacency(buffed.buildings).cropGrowthMult.get(b.uid)).toBeCloseTo(2, 5);
    expect(b.progressSec).toBeGreaterThan(a.progressSec * 1.9);
    expect(a.progressSec).toBeGreaterThan(0);
  });

  it('mutates the fish-farm harvest into neon anglerfish', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const shelter = makeShelter();
    const farm = addBuilding(shelter, 'fish_farm', 0, 0);
    addBuilding(shelter, 'puffer_oxygen', 1, 0);
    farm.readyQty = 10;
    const picks = collectShelterProductionDetailed(shelter);
    const glow = picks.find((p) => p.itemId === 'glow_fish');
    const raw = picks.find((p) => p.itemId === 'raw_fish');
    expect(glow?.qty).toBe(10);
    expect(raw?.qty).toBe(10);
    expect(picks.some((p) => p.fishSpecies === 'bulb_angler')).toBe(true);
    expect(shelter.fishCaught.bulb_angler).toBe(10);
    expect(countItemInStacks(shelter.storage, 'glow_fish')).toBe(10);

    random.mockReturnValue(0.99);
    const plain = makeShelter();
    const plainFarm = addBuilding(plain, 'fish_farm', 0, 0);
    plainFarm.readyQty = 5;
    const plainPicks = collectShelterProductionDetailed(plain);
    expect(plainPicks.find((p) => p.itemId === 'glow_fish')).toBeUndefined();
    expect(plainPicks.find((p) => p.itemId === 'raw_fish')?.qty).toBe(10);
    random.mockRestore();
  });

  it('speeds up adjacent salt racks with an upgraded blower turret', () => {
    const plain = makeShelter();
    const buffed = makeShelter();
    addBuilding(plain, 'salt_rack', 0, 0);
    addBuilding(buffed, 'salt_rack', 0, 0);
    addBuilding(buffed, 'defense_turret', 1, 0, 2);
    const a = plain.buildings[0];
    const b = buffed.buildings[0];
    stepShelterTick(plain, 8);
    stepShelterTick(buffed, 8);
    expect(computeAdjacency(buffed.buildings).saltSpeedMult.get(b.uid)).toBeCloseTo(1.8, 5);
    expect(b.progressSec / a.progressSec).toBeCloseTo(1.8, 1);
  });

  it('boosts adjacent pedal generators by 30%', () => {
    const shelter = makeShelter();
    const gen = addBuilding(shelter, 'pedal_generator', 0, 0);
    addBuilding(shelter, 'megaphone', 1, 0);
    const adjacency = computeAdjacency(shelter.buildings);
    expect(adjacency.powerMult.get(gen.uid)).toBeCloseTo(1.3, 5);
    const base = BUILDINGS.pedal_generator.levels[1].powerPerSec ?? 0;
    expect(generatorOutputs(shelter, adjacency).get(gen.uid)).toBeCloseTo(base * 1.3, 5);
  });
});

describe('Module 1 · 150% overload grid', () => {
  it('charges the battery from generators and needs charge to overload', () => {
    const shelter = makeShelter();
    addBuilding(shelter, 'pedal_generator', 0, 0);
    stepShelterTick(shelter, 2);
    expect(shelter.power.charge).toBeGreaterThan(0);
    shelter.power.charge = 4;
    expect(toggleOverload(shelter).ok).toBe(false);
    shelter.power.charge = 50;
    expect(toggleOverload(shelter).ok).toBe(true);
    expect(shelter.power.overload).toBe(true);
    const before = shelter.power.charge;
    stepShelterTick(shelter, 1);
    const base = BUILDINGS.pedal_generator.levels[1].powerPerSec ?? 0;
    expect(shelter.power.charge).toBeCloseTo(
      Math.min(100, before + base * POWER_CONFIG.overloadGeneratorMult),
      1
    );
  });

  it('sets a powered facility on fire after the overload interval and lets players extinguish it', () => {
    const shelter = makeShelter();
    const gen = addBuilding(shelter, 'pedal_generator', 0, 0);
    shelter.power.charge = 60;
    expect(toggleOverload(shelter).ok).toBe(true);
    shelter.power.nextFireSec = 0.01;
    stepShelterTick(shelter, 0.1);
    expect(shelter.power.fires.length).toBe(1);
    const fireUid = shelter.power.fires[0].uid;
    const hpBefore = gen.hp;
    stepShelterTick(shelter, 2);
    expect(gen.hp).toBeLessThan(hpBefore);
    expect(extinguishFire(shelter, fireUid).ok).toBe(true);
    expect(shelter.power.fires.length).toBe(0);
  });

  it('makes overloaded turrets hit 50% harder and drain charge', () => {
    const normal = makeShelter();
    const overloaded = makeShelter();
    const turretA = addBuilding(normal, 'defense_turret', 0, 0);
    const turretB = addBuilding(overloaded, 'defense_turret', 0, 0);
    turretA.progressSec = 10;
    turretB.progressSec = 10;
    normal.defense.phase = 'WAVE';
    overloaded.defense.phase = 'WAVE';
    normal.defense.wave = 1;
    overloaded.defense.wave = 1;
    const fishA = makeFish(0, 0, 6);
    const fishB = makeFish(0, 0, 6);
    normal.defense.fish = [fishA];
    overloaded.defense.fish = [fishB];
    overloaded.power.charge = 100;
    overloaded.power.overload = true;
    stepShelterDefense(normal, 0.05);
    stepShelterDefense(overloaded, 0.05);
    // The overload drains the battery on the throw; the damage only lands with the stone.
    expect(overloaded.power.charge).toBeLessThan(100);
    expect(fishA.hp).toBe(fishA.maxHp);
    expect(fishB.hp).toBe(fishB.maxHp);
    stepUntilStonesLand(normal);
    stepUntilStonesLand(overloaded);
    const dmgA = fishA.maxHp - fishA.hp;
    const dmgB = fishB.maxHp - fishB.hp;
    expect(dmgA).toBeGreaterThan(0);
    expect(dmgB).toBeCloseTo(dmgA * POWER_CONFIG.overloadTurretDamageMult, 5);
  });
});

describe('Module 2 · pirate capture & captive labour', () => {
  it('stuns a pirate at the non-lethal threshold and lets the hook capture it', () => {
    const runtime = createSeaRaidRuntime({
      raidId: 'raid_capture',
      seed: 1234,
      teamIds: ['T1'],
      teamNames: { T1: '测试队' }
    });
    const player = makeSimPlayer('p1');
    spawnPlayerInRaid(runtime, player);
    player.x = 0;
    player.z = 0;
    player.fireCooldownSec = 0;
    const pirate: PirateState = {
      uid: 'pirate_test',
      tier: 1,
      name: '黑鳍斥候艇',
      faction: 'salt_crew',
      aiState: 'PATROL',
      x: 3,
      z: 0,
      homeX: 3,
      homeZ: 0,
      vx: 0,
      vz: 0,
      facingAngle: 0,
      hp: 60,
      maxHp: 60,
      targetPlayerId: null,
      attackCooldownSec: 2,
      stateTimerSec: 3
    };
    runtime.snapshot.pirates.length = 0;
    runtime.snapshot.pirates.push(pirate);
    runtime.snapshot.projectiles.push({
      uid: 'proj_test',
      ownerId: 'p1',
      teamId: 'T1',
      isPirate: false,
      x: 3,
      y: 0.5,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      damage: 52,
      ttlSec: 1
    });
    const tick = stepSeaRaidTick(runtime, 0.05, () => undefined);
    expect(pirate.aiState).toBe('STUNNED');
    expect(pirate.stunSec).toBeGreaterThan(0);
    expect(runtime.snapshot.pirates.length).toBe(1);
    expect(tick.notices.some((n) => n.text.includes('落水昏迷'))).toBe(true);

    expect(firePlayerHook(runtime, player, 3, 0, 0, { defer: true }).ok).toBe(true);
    let captures = 0;
    for (let i = 0; i < 40 && runtime.snapshot.pirates.length > 0; i++) {
      captures += stepSeaRaidTick(runtime, 0.05, () => undefined).captures.length;
    }
    expect(runtime.snapshot.pirates.length).toBe(0);
    expect(captures).toBe(1);
  });

  it('respects beacon-level capacity and supports assignment / feeding', () => {
    const shelter = makeShelter();
    addBuilding(shelter, 'respawn_beacon', 0, 0, 1);
    const a = tryAddCaptive(shelter, '海盗甲', 1);
    expect(a.ok).toBe(true);
    expect(captiveCapacity(shelter)).toBe(1);
    expect(tryAddCaptive(shelter, '海盗乙', 2).ok).toBe(false);

    addBuilding(shelter, 'pedal_generator', 0, 1);
    const gen = shelter.buildings.find((b) => b.kind === 'pedal_generator')!;
    const captive = a.captive!;
    expect(assignCaptive(shelter, captive.uid, gen.uid).ok).toBe(true);
    const beacon = shelter.buildings.find((b) => b.kind === 'respawn_beacon')!;
    beacon.level = 2;
    const second = tryAddCaptive(shelter, '海盗乙', 2).captive!;
    expect(assignCaptive(shelter, second.uid, gen.uid).ok).toBe(false);

    captive.hunger = 90;
    expect(captiveEfficiency(captive)).toBeLessThan(1);
    const foodBefore = countItemInStacks(shelter.storage, 'sea_greens');
    expect(feedCaptive(shelter, captive.uid).ok).toBe(true);
    expect(countItemInStacks(shelter.storage, 'sea_greens')).toBe(foodBefore - 1);
    expect(captive.hunger).toBeLessThan(90);
    expect(unassignCaptive(shelter, captive.uid).ok).toBe(true);
    expect(captive.assignmentUid).toBeNull();
  });

  it('steps hunger/morale and lets low-morale captives defect when a wave starts', () => {
    const shelter = makeShelter();
    addBuilding(shelter, 'respawn_beacon', 0, 0, 2);
    const added = tryAddCaptive(shelter, '海盗丙', 2);
    expect(added.ok).toBe(true);
    const captive = added.captive!;
    const hunger0 = captive.hunger;
    stepCaptives(shelter, 5, computeAdjacency(shelter.buildings));
    expect(captive.hunger).toBeGreaterThan(hunger0);
    captive.morale = 10;
    shelter.defense.phase = 'PREP';
    expect(startShelterDefenseWaveNow(shelter).ok).toBe(true);
    expect(shelter.captives.length).toBe(0);
    expect(shelter.defense.events.some((e) => e.text.includes('跳海'))).toBe(true);
  });

  it('persists power and captives through a save round-trip', () => {
    const shelter = makeShelter();
    addBuilding(shelter, 'respawn_beacon', 0, 0, 1);
    const added = tryAddCaptive(shelter, '海盗丁', 1);
    shelter.power.charge = 42;
    shelter.power.overload = true;
    const room = createNewRoomSaveV2('PWR002');
    room.shelter = shelter;
    const migrated = migrateSaveData(JSON.parse(JSON.stringify(room)), 'PWR002');
    expect(migrated).not.toBeNull();
    expect(migrated!.shelter.power.charge).toBeCloseTo(42, 3);
    expect(migrated!.shelter.power.overload).toBe(true);
    expect(migrated!.shelter.captives).toHaveLength(1);
    expect(migrated!.shelter.captives[0].uid).toBe(added.captive!.uid);
  });
});
