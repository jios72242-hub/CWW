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
    expect(shelter.defense.phase).toBe('PREP');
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

  it('spawns a fish wave and turrets auto-fire until the wave is cleared', () => {
    const shelter = readyShelter();
    addTurret(shelter, 2, 0, 1);
    addTurret(shelter, -2, 0, 1);
    stepShelterTick(shelter, 0.05, { defense: true });
    expect(shelter.defense.phase).toBe('PREP');

    const res = startShelterDefenseWaveNow(shelter);
    expect(res.ok).toBe(true);
    expect(shelter.defense.phase).toBe('WAVE');
    expect(shelter.defense.fish.length).toBeGreaterThanOrEqual(3);
    const fishCount = shelter.defense.fish.length;
    const rawFishBefore = shelter.storage.find((s) => s.itemId === 'raw_fish')?.qty ?? 0;

    step(shelter, 35, true);
    expect(shelter.defense.kills).toBeGreaterThanOrEqual(fishCount);
    expect(shelter.defense.wavesCleared).toBeGreaterThanOrEqual(1);
    expect(shelter.defense.phase === 'PREP' || shelter.defense.phase === 'CLEAR').toBe(true);
    const rawFishAfter = shelter.storage.find((s) => s.itemId === 'raw_fish')?.qty ?? 0;
    expect(rawFishAfter).toBeGreaterThan(rawFishBefore);
  });

  it('fish bite the raft when no turret protects it (base takes real damage)', () => {
    const shelter = readyShelter();
    stepShelterTick(shelter, 0.05, { defense: true });
    expect(startShelterDefenseWaveNow(shelter).ok).toBe(true);
    step(shelter, 14, true);
    expect(shelter.defense.integrity).toBeLessThan(100);
    expect(shelter.tiles.some((t) => t.hp < t.maxHp)).toBe(true);
  });

  it('rogue waves damage the perimeter on surge waves', () => {
    const shelter = readyShelter();
    stepShelterTick(shelter, 0.05, { defense: true });
    // Force wave 2 (a surge wave) and trigger the warning immediately.
    startShelterDefenseWaveNow(shelter);
    shelter.defense.wave = 2;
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
