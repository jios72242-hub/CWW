import { describe, expect, it } from 'vitest';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { computeAdjacency } from '../src/shared/config/adjacency.ts';
import {
  captiveCapacity,
  captiveExtractionFailureChance,
  assignCaptiveToSalvage,
  stepCaptives,
  syncGeneratorLinks,
  treatCaptive,
  tryAddCaptive
} from '../src/shared/sim/powerSystem.ts';
import {
  startBuildingConstruction,
  stepConstructionSites,
  placeBuilding
} from '../src/shared/sim/shelterSim.ts';
import type { PlacedBuilding, ShelterState } from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('R21');
  sh.buildings = [];
  sh.storage.push(
    { itemId: 'driftwood', qty: 100 },
    { itemId: 'polymer_scrap', qty: 100 },
    { itemId: 'scrap_alloy', qty: 100 },
    { itemId: 'med_gel', qty: 3 }
  );
  const dorm: PlacedBuilding = {
    uid: 'dorm1',
    kind: 'dormitory',
    gx: 0,
    gz: 0,
    level: 2,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: 300,
    maxHp: 300
  };
  sh.buildings.push(dorm);
  return sh;
}

describe('Round 21 · camp dormitory, captive labour and construction', () => {
  it('uses dormitory levels for captive capacity', () => {
    const sh = makeShelter();
    expect(captiveCapacity(sh)).toBe(4);
    const a = tryAddCaptive(sh, '阿岚', 1);
    expect(a.ok).toBe(true);
    expect(a.captive?.specialty).toBeDefined();
    expect(a.captive?.stamina).toBeGreaterThan(0);
    expect(a.captive?.intelligence).toBeGreaterThan(0);
    sh.progression.campLevel = 2;
    expect(captiveCapacity(sh)).toBe(5);
  });

  it('salvage produces storage goods and raises extraction risk', () => {
    const sh = makeShelter();
    const c = tryAddCaptive(sh, '阿海', 1).captive!;
    expect(assignCaptiveToSalvage(sh, c.uid).ok).toBe(true);
    c.salvageProgressSec = 41.9;
    const before = sh.storage.reduce((n, s) => n + s.qty, 0);
    stepCaptives(sh, 1, computeAdjacency(sh.buildings));
    const after = sh.storage.reduce((n, s) => n + s.qty, 0);
    expect(after).toBeGreaterThan(before);
    expect(captiveExtractionFailureChance(sh)).toBeGreaterThan(0);
  });

  it('treats disease with medical gel', () => {
    const sh = makeShelter();
    const c = tryAddCaptive(sh, '阿病', 1).captive!;
    c.disease = 'flu';
    c.diseaseSec = 60;
    expect(treatCaptive(sh, c.uid).ok).toBe(true);
    expect(c.disease).toBeNull();
  });

  it('camp occupies a 2x2 footprint and grants population bonus', () => {
    const sh = createInitialShelterState('CAMP2X2');
    sh.buildings = [];
    sh.storage.push({ itemId: 'driftwood', qty: 40 }, { itemId: 'polymer_scrap', qty: 20 });
    const camp = placeBuilding(sh, 'camp_core', 0, 0);
    expect(camp.ok).toBe(true);
    const blocked = placeBuilding(sh, 'water_purifier', 1, 1);
    expect(blocked.ok).toBe(false);
    // No dorm yet, but camp Lv2 progression adds one shared bed.
    sh.progression.campLevel = 2;
    expect(captiveCapacity(sh)).toBeGreaterThanOrEqual(1);
  });

  it('caps each generator at three powered devices', () => {
    const sh = makeShelter();
    const add = (kind: PlacedBuilding['kind'], uid: string, gx: number, gz: number) => {
      sh.buildings.push({
        uid,
        kind,
        gx,
        gz,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 0,
        hp: 100,
        maxHp: 100
      });
    };
    add('pedal_generator', 'gen', 0, 0);
    for (let i = 0; i < 5; i++) add('defense_turret', `t${i}`, i - 2, 1);
    syncGeneratorLinks(sh);
    expect(sh.buildings.find((b) => b.uid === 'gen')?.linkedPowerUids).toHaveLength(3);
  });

  it('a captive builder occupies the worker until construction finishes', () => {
    const sh = makeShelter();
    const c = tryAddCaptive(sh, '阿建', 1).captive!;
    c.specialty = 'construction';
    const res = startBuildingConstruction(sh, 'water_purifier', 1, 0, c.uid);
    expect(res.ok).toBe(true);
    expect(res.building?.constructionSec).toBeGreaterThan(0);
    expect(c.workKind).toBe('construction');
    stepConstructionSites(sh, 999);
    expect(res.building?.constructionSec).toBe(0);
    expect(c.workKind).toBeNull();
  });
});
