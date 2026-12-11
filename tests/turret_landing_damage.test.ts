import { describe, expect, it } from 'vitest';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { SHELTER_DEFENSE_CONFIG, shelterFishStats } from '../src/shared/config/shelterDefense.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  stepShelterDefense,
  strikeShelterFish
} from '../src/shared/sim/shelterDefense.ts';
import type {
  PlacedBuilding,
  ShelterFishKind,
  ShelterFishState,
  ShelterState
} from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('LAND01');
  sh.buildings = [];
  sh.defense.phase = 'WAVE';
  sh.defense.wave = 1;
  // Keep the random spawn timer out of these checks so every run is deterministic.
  sh.defense.prepSec = 999;
  sh.weatherPhase = 'CLEAR';
  return sh;
}

function addTurret(sh: ShelterState, gx = 0, gz = 0): PlacedBuilding {
  const spec = BUILDINGS.defense_turret.levels[1];
  const turret: PlacedBuilding = {
    uid: `turret_${gx}_${gz}`,
    kind: 'defense_turret',
    gx,
    gz,
    level: 1,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: spec.maxHp,
    maxHp: spec.maxHp
  };
  sh.buildings.push(turret);
  return turret;
}

function addFish(
  sh: ShelterState,
  kind: ShelterFishKind,
  x: number,
  z: number,
  uid: string,
  hp = 5000
): ShelterFishState {
  const stats = shelterFishStats(kind, sh.defense.wave, sh.weatherPhase);
  const fish: ShelterFishState = {
    uid,
    kind,
    x,
    y: 0.2,
    z,
    angle: Math.atan2(-x, -z),
    hp,
    maxHp: hp,
    speed: stats.speed,
    targetGx: 0,
    targetGz: 0,
    biteCooldownSec: 0,
    biteFlashSec: 0,
    collisionRadius: stats.collisionRadius,
    attackKind: stats.attackKind,
    attackAnimSec: 0,
    aiState: 'APPROACH',
    stateTimerSec: 0,
    chargeSec: 0,
    targetUid: null,
    scale: stats.scale
  };
  sh.defense.fish.push(fish);
  return fish;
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

describe('Turret stones settle their damage on landing', () => {
  it('throws first and only hurts the fish when the stone comes down', () => {
    const sh = makeShelter();
    const turret = addTurret(sh, 0, 0);
    const fish = addFish(sh, 'armor', 6, 0, 'target');
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    const shot = sh.defense.shots.find((s) => s.fromUid === turret.uid);
    expect(shot).toBeDefined();
    expect(shot!.pendingDamage).toBeCloseTo(SHELTER_DEFENSE_CONFIG.turretDamageBase, 5);
    expect(shot!.landed).toBeFalsy();
    // Still airborne one tick later: the fish has not been touched yet.
    stepShelterDefense(sh, 0.05);
    expect(fish.hp).toBe(fish.maxHp);
    stepUntilStonesLand(sh);
    expect(shot!.landed).toBe(true);
    expect(fish.maxHp - fish.hp).toBeCloseTo(shot!.pendingDamage!, 5);
  });

  it('keeps the landing point on the fish while the stone is in the air', () => {
    const sh = makeShelter();
    const turret = addTurret(sh, 0, 0);
    const fish = addFish(sh, 'darter', 8, 0, 'runner');
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    const shot = sh.defense.shots.find((s) => s.fromUid === turret.uid)!;
    stepShelterDefense(sh, 0.05);
    const midX = fish.x;
    const midZ = fish.z;
    stepShelterDefense(sh, 0.05);
    // The stone re-aims at where the fish is at the start of the tick, then the fish swims on.
    expect(shot.toX).toBeCloseTo(midX, 5);
    expect(shot.toZ).toBeCloseTo(midZ, 5);
    expect(Math.hypot(fish.x - midX, fish.z - midZ)).toBeGreaterThan(0.01);
    stepUntilStonesLand(sh);
    expect(fish.maxHp - fish.hp).toBeCloseTo(shot.pendingDamage!, 5);
  });

  it('lets the stone splash harmlessly when its mark dies first', () => {
    const sh = makeShelter();
    const turret = addTurret(sh, 0, 0);
    const doomed = addFish(sh, 'darter', 6, 0, 'doomed', 1);
    const other = addFish(sh, 'armor', 9, 0, 'other');
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    const shot = sh.defense.shots.find((s) => s.targetUid === 'doomed');
    expect(shot).toBeDefined();
    // A manual strike removes the mark before the stone comes down.
    expect(strikeShelterFish(sh, doomed.x, doomed.z, 3).killed).toBe(true);
    expect(sh.defense.fish.some((f) => f.uid === 'doomed')).toBe(false);
    stepUntilStonesLand(sh);
    expect(shot!.landed).toBe(true);
    expect(other.hp).toBe(other.maxHp);
  });

  it('interrupts a telegraphing swordfish on landing, not on the throw', () => {
    const sh = makeShelter();
    const turret = addTurret(sh, 0, 0);
    const vortex = addFish(sh, 'vortex_swordfish', 6, 0, 'vortex');
    vortex.aiState = 'TELEGRAPH';
    vortex.chargeSec = 3;
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    expect(vortex.aiState).toBe('TELEGRAPH');
    expect(sh.defense.shots.some((s) => s.targetUid === 'vortex')).toBe(true);
    stepUntilStonesLand(sh);
    expect(vortex.aiState).toBe('STUNNED');
    expect(vortex.stateTimerSec).toBeGreaterThan(3.5);
    expect(vortex.chargeSec).toBe(0);
    expect(sh.defense.events.some((e) => e.text.includes('蓄力'))).toBe(true);
  });

  it('never trims a stone that still carries damage when the shot list overflows', () => {
    const sh = makeShelter();
    const turret = addTurret(sh, 0, 0);
    const fish = addFish(sh, 'armor', 6, 0, 'target');
    for (let i = 0; i < 30; i++) {
      sh.defense.shots.push({
        id: sh.defense.nextShotId++,
        fromX: 0,
        fromY: 1,
        fromZ: 0,
        toX: 1,
        toY: 0,
        toZ: 1,
        ageSec: 0,
        hostile: true
      });
    }
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    const shot = sh.defense.shots.find((s) => s.pendingDamage !== undefined);
    expect(shot).toBeDefined();
    expect(sh.defense.shots.length).toBeLessThanOrEqual(24);
    stepUntilStonesLand(sh);
    expect(fish.maxHp - fish.hp).toBeCloseTo(shot!.pendingDamage!, 5);
  });

  it('leaves manual strikes instant and payload-free', () => {
    const sh = makeShelter();
    const fish = addFish(sh, 'armor', 3, 0, 'target');
    const res = strikeShelterFish(sh, 0, 0, 1);
    expect(res.ok).toBe(true);
    expect(fish.hp).toBeLessThan(fish.maxHp);
    const last = sh.defense.shots[sh.defense.shots.length - 1];
    expect(last.pendingDamage).toBeUndefined();
    expect(last.targetUid).toBeUndefined();
  });
});
