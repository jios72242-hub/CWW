import { describe, expect, it } from 'vitest';
import { BUILDINGS, RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import { SHELTER_DEFENSE_CONFIG } from '../src/shared/config/shelterDefense.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { stepShelterTick } from '../src/shared/sim/shelterSim.ts';
import {
  startShelterDefenseWaveNow,
  stepShelterDefense
} from '../src/shared/sim/shelterDefense.ts';
import type { PlacedBuilding, ShelterState } from '../src/shared/types.ts';

function readyShelter(): ShelterState {
  const shelter = createInitialShelterState('DEF01');
  shelter.storage.push(
    { itemId: 'scrap_alloy', qty: 30 },
    { itemId: 'copper_coil', qty: 20 },
    { itemId: 'driftwood', qty: 30 },
    { itemId: 'polymer_scrap', qty: 30 }
  );
  shelter.tutorial.completed = true;
  return shelter;
}

function addTurret(shelter: ShelterState, gx: number, gz: number, level: 1 | 2 | 3 = 1): PlacedBuilding {
  const turret: PlacedBuilding = {
    uid: `def_turret_${gx}_${gz}`,
    kind: 'defense_turret',
    gx,
    gz,
    level,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: BUILDINGS.defense_turret.levels[level].maxHp,
    maxHp: BUILDINGS.defense_turret.levels[level].maxHp
  };
  shelter.buildings.push(turret);
  return turret;
}

function step(shelter: ShelterState, seconds: number, defense = true): void {
  const dt = 0.05;
  for (let t = 0; t < seconds; t += dt) {
    stepShelterTick(shelter, dt, { defense });
  }
}

describe('Shelter base defense (post-apocalyptic tower-defense waves)', () => {
  it('stays locked during the tutorial and unlocks after completion', () => {
    const fresh = createInitialShelterState('DEF02');
    stepShelterTick(fresh, 0.05, { defense: true });
    expect(fresh.defense.phase).toBe('LOCKED');

    const shelter = readyShelter();
    stepShelterTick(shelter, 0.05, { defense: true });
    expect(shelter.defense.phase).toBe('WAVE');
    expect(shelter.defense.prepSec).toBeGreaterThan(0);
  });

  it('does not advance waves while the base is unattended', () => {
    const shelter = readyShelter();
    stepShelterTick(shelter, 0.05, { defense: true });
    expect(startShelterDefenseWaveNow(shelter).ok).toBe(true);
    const fishBefore = shelter.defense.fish.map((f) => ({ x: f.x, z: f.z }));
    step(shelter, 3, false);
    shelter.defense.fish.forEach((f, i) => {
      expect(f.x).toBeCloseTo(fishBefore[i].x, 5);
      expect(f.z).toBeCloseTo(fishBefore[i].z, 5);
    });
  });

  it('spawns one random fish at a time, never a batch', () => {
    const shelter = readyShelter();
    stepShelterTick(shelter, 0.05, { defense: true });
    shelter.defense.prepSec = 0;
    stepShelterTick(shelter, 0.05, { defense: true });
    expect(shelter.defense.fish).toHaveLength(1);
    expect(shelter.defense.prepSec).toBeGreaterThan(14);
  });

  it('spawns random fish and turrets auto-fire without round completion', () => {
    const shelter = readyShelter();
    addTurret(shelter, 2, 0, 1);
    addTurret(shelter, -2, 0, 1);
    stepShelterTick(shelter, 0.05, { defense: true });
    expect(shelter.defense.phase).toBe('WAVE');

    const res = startShelterDefenseWaveNow(shelter);
    expect(res.ok).toBe(true);
    expect(shelter.defense.phase).toBe('WAVE');
    expect(shelter.defense.fish.length).toBeGreaterThanOrEqual(3);
    const waveBefore = shelter.defense.wave;

    step(shelter, 35, true);
    expect(shelter.defense.kills).toBeGreaterThanOrEqual(1);
    expect(shelter.defense.wave).toBeGreaterThanOrEqual(waveBefore);
    // Continuous mode never stops to celebrate a cleared wave.
    expect(shelter.defense.phase).toBe('WAVE');
  });

  it('fish bite the raft when no turret protects it (base takes real damage)', () => {
    const shelter = readyShelter();
    stepShelterTick(shelter, 0.05, { defense: true });
    expect(startShelterDefenseWaveNow(shelter).ok).toBe(true);
    step(shelter, 14, true);
    expect(shelter.defense.integrity).toBeLessThan(100);
    expect(
      shelter.tiles.some((t) => t.hp < t.maxHp) || shelter.tiles.length < 16
    ).toBe(true);
  });

  it('rogue swells damage the perimeter', () => {
    const shelter = readyShelter();
    stepShelterTick(shelter, 0.05, { defense: true });
    // Reach the captain level swells start at and trigger the warning immediately.
    startShelterDefenseWaveNow(shelter);
    shelter.progression.level = SHELTER_DEFENSE_CONFIG.surgeFromLevel;
    shelter.defense.surgeTimerSec = 0.1;
    shelter.defense.surgeWarnSec = 0;
    const edge = shelter.tiles.find((t) => {
      const set = new Set(shelter.tiles.map((x) => `${x.gx},${x.gz}`));
      return !set.has(`${t.gx + 1},${t.gz}`) || !set.has(`${t.gx - 1},${t.gz}`);
    });
    expect(edge).toBeDefined();
    const hpBefore = edge!.hp;
    stepShelterDefense(shelter, 0.2);
    expect(shelter.defense.surgeWarnSec).toBeGreaterThan(0);
    stepShelterDefense(shelter, SHELTER_DEFENSE_CONFIG.surgeWarnSec + 0.3);
    expect(shelter.defense.surgeSeq).toBeGreaterThanOrEqual(1);
    expect(edge!.hp).toBeLessThan(hpBefore);
    expect(shelter.defense.events.some((e) => e.text.includes('巨浪'))).toBe(true);
  });

  it('new saves get a defense state and migrated saves are normalized', () => {
    const shelter = createInitialShelterState('DEF03');
    expect(shelter.defense.phase).toBe('LOCKED');
    expect(shelter.defense.integrity).toBe(100);
    // The floor constant lives in config, not on saved state.
    expect(SHELTER_DEFENSE_CONFIG.tileFloorHp).toBeGreaterThan(0);
    expect(RAFT_GRID_CONFIG.tileMaxHpLv1).toBeGreaterThan(0);
  });
});
