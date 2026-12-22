import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { AttackModelPool } from '../src/client/render/attackModels.ts';
import { AttackRendering } from '../src/client/render/attackRendering.ts';
import { assetVersionQuery } from '../src/client/render/modelLoader.ts';
import { TeslaArcs } from '../src/client/render/teslaArcs.ts';
import { BUILDINGS, RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import { getBuildingStatLines } from '../src/shared/config/buildingStats.ts';
import { SHELTER_DEFENSE_CONFIG as CFG, shelterFishStats } from '../src/shared/config/shelterDefense.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { stepShelterDefense } from '../src/shared/sim/shelterDefense.ts';
import type { PlacedBuilding, ShelterFishKind, ShelterFishState, ShelterState } from '../src/shared/types.ts';

function makeShelter(level: 1 | 2 | 3): { sh: ShelterState; turret: PlacedBuilding } {
  const sh = createInitialShelterState('LAND01');
  sh.defense.phase = 'WAVE';
  sh.defense.wave = 1;
  sh.defense.prepSec = 999;
  sh.weatherPhase = 'CLEAR';
  const maxHp = BUILDINGS.defense_turret.levels[level]!.maxHp;
  const turret: PlacedBuilding = {
    uid: 'turret', kind: 'defense_turret', gx: 0, gz: 0, level, rotation: 0,
    progressSec: 5, readyQty: 0, hp: maxHp, maxHp
  };
  sh.buildings = [turret];
  return { sh, turret };
}

/** Fish hold still (speed 0) unless a test needs them to swim, so distances stay exact. */
function addFish(sh: ShelterState, uid: string, x: number, z: number, kind: ShelterFishKind = 'mutant', speed = 0): ShelterFishState {
  const stats = shelterFishStats(kind, 1, 'CLEAR');
  const fish: ShelterFishState = {
    uid, kind, x, y: 0.2, z, angle: 0, hp: 5000, maxHp: 5000, speed, targetGx: 0, targetGz: 0,
    biteCooldownSec: 99, biteFlashSec: 0, collisionRadius: stats.collisionRadius, attackKind: stats.attackKind,
    attackAnimSec: 0, aiState: 'APPROACH', stateTimerSec: 0, chargeSec: 0, targetUid: null, scale: stats.scale
  };
  sh.defense.fish.push(fish);
  return fish;
}

const lost = (f: ShelterFishState) => f.maxHp - f.hp;

/** Fires exactly one shot and steps until it has landed. */
function fireOnce(sh: ShelterState, turret: PlacedBuilding) {
  turret.progressSec = 5;
  stepShelterDefense(sh, 0.05);
  const shot = sh.defense.shots.find((s) => s.fromUid === turret.uid)!;
  expect(shot).toBeDefined();
  for (let i = 0; i < 40 && !shot.landed; i++) {
    turret.progressSec = -99;
    stepShelterDefense(sh, 0.05);
  }
  expect(shot.landed).toBe(true);
  return shot;
}

const baseDamage = (level: number) => CFG.turretDamageBase + (level - 1) * CFG.turretDamagePerLevel;

describe('Lv1 catapult: landing splash', () => {
  it('hits the mark in full and only its close neighbours with a share', () => {
    const { sh, turret } = makeShelter(1);
    const mark = addFish(sh, 'mark', 8, 0);
    const near = addFish(sh, 'near', 8 + CFG.turretSplashRadius - 0.1, 0);
    const far = addFish(sh, 'far', 8 + CFG.turretSplashRadius + 0.2, 0);
    fireOnce(sh, turret);
    expect(lost(mark)).toBeCloseTo(baseDamage(1), 5);
    expect(lost(near)).toBeCloseTo(baseDamage(1) * CFG.turretSplashMult, 5);
    expect(lost(far)).toBe(0);
  });

  it('still splashes when the mark dies while the stone is in the air', () => {
    const { sh, turret } = makeShelter(1);
    const mark = addFish(sh, 'mark', 8, 0);
    const near = addFish(sh, 'near', 9, 0);
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    mark.hp = 0;
    turret.progressSec = -99;
    for (let i = 0; i < 20; i++) stepShelterDefense(sh, 0.05);
    expect(sh.defense.kills).toBe(1);
    expect(lost(near)).toBeCloseTo(baseDamage(1) * CFG.turretSplashMult, 5);
  });
});

describe('Lv2 blower: piercing gust', () => {
  it('blows on through the mark, down a lane of limited width and length', () => {
    const { sh, turret } = makeShelter(2);
    const mark = addFish(sh, 'mark', 8, 0);
    const behind = addFish(sh, 'behind', 8 + CFG.turretGustPierceMeters - 0.2, 0);
    const beyond = addFish(sh, 'beyond', 8 + CFG.turretGustPierceMeters + 0.4, 0);
    const beside = addFish(sh, 'beside', 9, CFG.turretGustHalfWidth + 0.3);
    fireOnce(sh, turret);
    expect(lost(mark)).toBeCloseTo(baseDamage(2), 5);
    expect(lost(behind)).toBeCloseTo(baseDamage(2) * CFG.turretGustPierceMult, 5);
    expect(lost(beyond)).toBe(0);
    expect(lost(beside)).toBe(0);
    expect(behind.shove).toBeDefined();
    expect(beside.shove).toBeUndefined();
  });

  it('pushes fish straight back, heavy ones less, and lets them tumble without swimming', () => {
    const { sh, turret } = makeShelter(2);
    const mutant = addFish(sh, 'mutant', 8, 0);
    const shark = addFish(sh, 'shark', 10, 0, 'shark');
    fireOnce(sh, turret);
    for (let i = 0; i < 10; i++) stepShelterDefense(sh, 0.05);
    expect(mutant.x - 8).toBeCloseTo(CFG.turretGustPushMeters, 3);
    expect(mutant.z).toBeCloseTo(0, 5);
    expect(shark.x - 10).toBeGreaterThan(0.5);
    expect(shark.x - 10).toBeLessThan(CFG.turretGustPushMeters * 0.7);
  });

  it('cannot pin a fish at sea: it still reaches the raft under constant fire', () => {
    const { sh, turret } = makeShelter(2);
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const speed = shelterFishStats('puffer', 1, 'CLEAR').speed;
    const fish = addFish(sh, 'puffer', 12, 0, 'puffer', speed);
    const edge = Math.max(...sh.tiles.filter((t) => t.gz === 0).map((t) => t.gx)) * step + step / 2;
    let closest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 20 * 20; i++) {
      stepShelterDefense(sh, 0.05);
      closest = Math.min(closest, Math.hypot(fish.x, fish.z));
    }
    expect(turret.hp).toBeGreaterThan(0);
    expect(closest).toBeLessThan(edge + fish.collisionRadius + 0.6);
  });

  it('never blows a fish onto the deck', () => {
    const { sh, turret } = makeShelter(2);
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const xs = sh.tiles.map((t) => t.gx * step);
    const zs = sh.tiles.map((t) => t.gz * step);
    const fish = addFish(sh, 'f', Math.max(...xs) + step / 2 + 1, Math.max(...zs) + step / 2 + 1);
    fish.shove = { vx: -12, vz: -12, sec: 0.3, immuneSec: 2 };
    turret.progressSec = -99;
    for (let i = 0; i < 10; i++) {
      stepShelterDefense(sh, 0.05);
      const outside =
        fish.x > Math.max(...xs) + step / 2 || fish.x < Math.min(...xs) - step / 2 ||
        fish.z > Math.max(...zs) + step / 2 || fish.z < Math.min(...zs) - step / 2;
      expect(outside).toBe(true);
    }
  });
});

describe('Lv3 tesla: chain lightning', () => {
  it('jumps to the nearest unhit fish, weaker each time, and records the path for clients', () => {
    const { sh, turret } = makeShelter(3);
    const mark = addFish(sh, 'mark', 8, 0);
    const first = addFish(sh, 'first', 11, 0);
    const second = addFish(sh, 'second', 14, 0);
    const third = addFish(sh, 'third', 17, 0);
    const shot = fireOnce(sh, turret);
    expect(lost(mark)).toBeCloseTo(baseDamage(3), 5);
    expect(lost(first)).toBeCloseTo(baseDamage(3) * CFG.turretChainMult, 5);
    expect(lost(second)).toBeCloseTo(baseDamage(3) * CFG.turretChainMult ** 2, 5);
    expect(lost(third)).toBe(0);
    expect(shot.chain!.map((c) => c.x)).toEqual([11, 14]);
    // Snapshots go out at 20 Hz: the chain has to outlive the landing by several of them.
    stepShelterDefense(sh, 0.05);
    stepShelterDefense(sh, 0.05);
    expect(sh.defense.shots).toContain(shot);
    for (let i = 0; i < 8; i++) stepShelterDefense(sh, 0.05);
    expect(sh.defense.shots).not.toContain(shot);
  });

  it('fizzles without a mark and stays a plain bolt when nobody else is near', () => {
    const { sh, turret } = makeShelter(3);
    const mark = addFish(sh, 'mark', 8, 0);
    const far = addFish(sh, 'far', 8 + CFG.turretChainRange + 0.5, 0);
    expect(fireOnce(sh, turret).chain).toBeUndefined();
    expect(lost(far)).toBe(0);
    addFish(sh, 'late', 9, 0);
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    const shot = sh.defense.shots.find((s) => s.fromUid === turret.uid && !s.landed)!;
    sh.defense.fish.find((f) => f.uid === shot.targetUid)!.hp = 0;
    turret.progressSec = -99;
    for (let i = 0; i < 20; i++) stepShelterDefense(sh, 0.05);
    expect(mark.hp).toBeLessThan(mark.maxHp);
    expect(shot.landed).toBe(true);
    expect(shot.chain).toBeUndefined();
  });
});

describe('What players see', () => {
  it('carries the gust model on past its mark, as far as the damage reaches', () => {
    const effects: Array<{ key: string; yaw: number; forwardSpeed: number; durationSec: number }> = [];
    const pool = { spawnEffect: (key: string, o: object) => effects.push({ key, ...o } as never) } as unknown as AttackModelPool;
    new AttackRendering(pool, { spawnBurst: () => {}, spawnRing: () => {} }).continueGust(8, 0.7, 0, Math.PI / 2);
    expect(effects).toHaveLength(1);
    expect(effects[0].key).toBe('attack:turret:blower');
    expect(effects[0].yaw).toBeCloseTo(Math.PI / 2, 5);
    expect(effects[0].forwardSpeed * effects[0].durationSec).toBeCloseTo(CFG.turretGustPierceMeters, 5);
  });

  it('draws bolts end to end, only as far as they have reached, and clears them again', () => {
    const arcs = new TeslaArcs(new THREE.Group());
    arcs.begin();
    arcs.bolt(0, 3, 0, 8, 0.4, 0, 1, 0);
    arcs.end();
    const full = arcs.mesh.count;
    expect(full).toBeGreaterThan(0);
    arcs.begin();
    arcs.bolt(0, 3, 0, 8, 0.4, 0, 1, 0, 0.5);
    arcs.end();
    expect(arcs.mesh.count).toBe(full / 2);
    arcs.begin();
    arcs.bolt(0, 3, 0, 8, 0.4, 0, 1, 0, 1, 0);
    arcs.end();
    expect(arcs.mesh.count).toBe(0);
    arcs.begin();
    for (let i = 0; i < 200; i++) arcs.bolt(0, 3, 0, 8, 0.4, i, i, 0);
    arcs.end();
    expect(arcs.mesh.count).toBeLessThanOrEqual(arcs.mesh.instanceMatrix.count);
    arcs.dispose();
  });

  it('gives remodelled files a new URL, so cached old models are not reused', () => {
    for (const key of ['defense_turret:lv1', 'attack:turret:tesla', 'entity:boat:lv4']) {
      expect(assetVersionQuery(key)).toMatch(/^\?/);
    }
    expect(assetVersionQuery('attack:pirate:shot')).toBe('');
  });
});

describe('Turret stat lines', () => {
  it('name the trait of each level', () => {
    const labels = (level: 1 | 2 | 3) => getBuildingStatLines('defense_turret', level).map((l) => l.label);
    expect(labels(1)).toContain('落点溅射');
    expect(labels(2)).toContain('吹退贯穿');
    expect(labels(3)).toContain('连锁闪电');
  });
});
