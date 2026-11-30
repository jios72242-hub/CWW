import { describe, expect, it } from 'vitest';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import {
  FISH_CATALOG,
  FISH_SPECIES_ORDER,
  fishDropsFor,
  rollFishSpecies
} from '../src/shared/config/fishCatalog.ts';
import { HOSTILE_FISH } from '../src/shared/config/hostileFish.ts';
import { ADJACENCY_RULES, computeAdjacency } from '../src/shared/config/adjacency.ts';
import { shelterFishStats } from '../src/shared/config/shelterDefense.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { collectShelterProductionDetailed } from '../src/shared/sim/shelterSim.ts';
import {
  startShelterDefenseWaveNow,
  stepShelterDefense
} from '../src/shared/sim/shelterDefense.ts';
import type {
  PlacedBuilding,
  ShelterFishKind,
  ShelterFishState,
  ShelterState
} from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('FISH001');
  sh.buildings = [];
  sh.defense.phase = 'WAVE';
  sh.defense.wave = 1;
  sh.weatherPhase = 'CLEAR';
  return sh;
}

function addBuilding(sh: ShelterState, kind: PlacedBuilding['kind'], gx = 0, gz = 0): PlacedBuilding {
  const spec = BUILDINGS[kind].levels[1];
  const b: PlacedBuilding = {
    uid: `b_${kind}_${gx}_${gz}`,
    kind,
    gx,
    gz,
    level: 1,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: spec.maxHp,
    maxHp: spec.maxHp
  };
  sh.buildings.push(b);
  return b;
}

function addFish(
  sh: ShelterState,
  kind: ShelterFishKind,
  x: number,
  z: number,
  targetGx = 0,
  targetGz = 0
): ShelterFishState {
  const stats = shelterFishStats(kind, sh.defense.wave, sh.weatherPhase);
  const fish: ShelterFishState = {
    uid: `fish_${kind}_${x}`,
    kind,
    x,
    y: 0.2,
    z,
    angle: Math.atan2(targetGx * 2.6 - x, targetGz * 2.6 - z),
    hp: stats.hp,
    maxHp: stats.hp,
    speed: stats.speed,
    targetGx,
    targetGz,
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

describe('8-species fish catalog and farm mutations', () => {
  it('ships all eight species with the documented rarities and drops', () => {
    expect(FISH_SPECIES_ORDER).toHaveLength(8);
    for (const id of FISH_SPECIES_ORDER) {
      expect(FISH_CATALOG[id].name.length).toBeGreaterThan(0);
      expect(FISH_CATALOG[id].basePrice).toBeGreaterThan(0);
      expect(fishDropsFor(id).length).toBeGreaterThan(0);
    }
    expect(FISH_CATALOG.golden_koi_king.rarity).toBe('legendary');
  });

  it('rolls the golden koi, neon angler and volt eel mutations deterministically', () => {
    expect(
      rollFishSpecies({ storm: false, oxygen: false, golden: true }, () => 0.01).species
    ).toBe('golden_koi_king');
    expect(
      rollFishSpecies({ storm: false, oxygen: true, golden: false }, () => 0.1).species
    ).toBe('bulb_angler');
    expect(
      rollFishSpecies({ storm: true, oxygen: false, golden: false }, () => 0.1).species
    ).toBe('volt_eel');
    expect(
      rollFishSpecies({ storm: false, oxygen: false, golden: false }, () => 0).species
    ).toBe('striped_bream');
  });

  it('adds the golden-koi adjacency rule and only triggers 4-neighbour fish farms', () => {
    expect(ADJACENCY_RULES.some((r) => r.id === 'golden_koi')).toBe(true);
    const sh = makeShelter();
    const farm = addBuilding(sh, 'fish_farm', 0, 0);
    addBuilding(sh, 'golden_toilet', 1, 0);
    const adj = computeAdjacency(sh.buildings);
    expect(adj.koiChance.get(farm.uid)).toBeCloseTo(0.05, 5);

    const diagonal = makeShelter();
    const farm2 = addBuilding(diagonal, 'fish_farm', 0, 0);
    addBuilding(diagonal, 'golden_toilet', 1, 1);
    expect(computeAdjacency(diagonal.buildings).koiChance.get(farm2.uid)).toBeUndefined();
  });

  it('harvests species-specific drops and updates the fish codex', () => {
    const sh = makeShelter();
    const farm = addBuilding(sh, 'fish_farm', 0, 0);
    addBuilding(sh, 'puffer_oxygen', 1, 0);
    farm.readyQty = 1;
    const picks = collectShelterProductionDetailed(sh, () => 0.1);
    expect(sh.fishCaught.bulb_angler).toBe(1);
    expect(picks.some((p) => p.itemId === 'raw_fish')).toBe(true);
    expect(picks.some((p) => p.itemId === 'glow_fish')).toBe(true);
    expect(picks.some((p) => p.itemId === 'blueprint_chip')).toBe(true);
    expect(Object.keys(sh.fishCaught)).toHaveLength(8);
    expect(sh.fishCaught.bulb_angler).toBe(1);
  });

  it('produces industrial cores from a golden koi harvest', () => {
    const sh = makeShelter();
    const farm = addBuilding(sh, 'fish_farm', 0, 0);
    addBuilding(sh, 'golden_toilet', -1, 0);
    farm.readyQty = 1;
    const picks = collectShelterProductionDetailed(sh, () => 0.01);
    expect(picks.some((p) => p.itemId === 'industrial_core')).toBe(true);
    expect(sh.fishCaught.golden_koi_king).toBe(1);
  });
});

describe('6 hostile fish state machine and micro-weather', () => {
  it('exposes the documented base stats', () => {
    expect(HOSTILE_FISH.chainsaw_sawfish.hp).toBe(120);
    expect(HOSTILE_FISH.mine_puffer.hp).toBe(80);
    expect(HOSTILE_FISH.acid_archerfish.attack).toBe('acid');
    expect(HOSTILE_FISH.storm_manta.attack).toBe('lightning');
    expect(HOSTILE_FISH.vortex_swordfish.attack).toBe('waterspout');
    expect(HOSTILE_FISH.frost_hail_whale.hp).toBe(600);
    expect(shelterFishStats('frost_hail_whale', 1).hp).toBe(600);
  });

  it('spawns the hostile roster in waves with the right minimum waves', () => {
    const sh = makeShelter();
    sh.defense.phase = 'PREP';
    sh.defense.wave = 6;
    sh.weatherPhase = 'STORM_ACTIVE';
    expect(startShelterDefenseWaveNow(sh).ok).toBe(true);
    const kinds = sh.defense.fish.map((f) => f.kind);
    expect(kinds).toContain('chainsaw_sawfish');
    expect(kinds).toContain('storm_manta');
    expect(kinds).toContain('mine_puffer');
    expect(kinds).toContain('frost_hail_whale');
  });

  it('keeps a fish outside the whole raft footprint when it attacks a seam', () => {
    const sh = makeShelter();
    const targetGx = 1;
    const targetGz = 1;
    const fish = addFish(sh, 'chainsaw_sawfish', 3.8, 1.4, targetGx, targetGz);
    stepShelterDefense(sh, 0.2);
    const maxX = 3.9 + fish.collisionRadius;
    const maxZ = 3.9 + fish.collisionRadius;
    expect(fish.x >= maxX - 0.02 || fish.z >= maxZ - 0.02).toBe(true);
  });

  it('only gives ranged attacks to special fish; basic fish bite or ram', () => {
    expect(shelterFishStats('darter', 1).attackKind).toBe('bite');
    expect(shelterFishStats('mutant', 1).attackKind).toBe('bite');
    expect(shelterFishStats('puffer', 1).attackKind).toBe('ram');
    expect(shelterFishStats('armor', 1).attackKind).toBe('ram');
    expect(shelterFishStats('shark', 1).attackKind).toBe('ram');
    expect(shelterFishStats('storm_eel', 1).attackKind).toBe('ranged');
    expect(shelterFishStats('acid_archerfish', 1).attackKind).toBe('acid');
  });

  it('runs the mine-puffer 3s fuse and explodes', () => {
    const sh = makeShelter();
    addBuilding(sh, 'crop_planter');
    const puffer = addFish(sh, 'mine_puffer', 2.7, 0);
    stepShelterDefense(sh, 0.2);
    expect(puffer.aiState).toBe('TELEGRAPH');
    expect(puffer.chargeSec).toBeGreaterThan(2.5);
    for (let i = 0; i < 16; i++) stepShelterDefense(sh, 0.2);
    expect(sh.defense.fish.some((f) => f.uid === puffer.uid)).toBe(false);
    expect(sh.defense.shatters.some((s) => s.kind === 'tile')).toBe(true);
  });

  it('applies acid rust to a turret for 6 seconds', () => {
    const sh = makeShelter();
    const turret = addBuilding(sh, 'defense_turret');
    addFish(sh, 'acid_archerfish', 8, 0);
    stepShelterDefense(sh, 0.2);
    expect(turret.rustedSec).toBeGreaterThan(5.5);
    expect(sh.defense.shots.some((s) => s.hostile)).toBe(true);
  });

  it('charges the battery when the storm manta thundercloud meets a lightning rod', () => {
    const sh = makeShelter();
    addBuilding(sh, 'lightning_rod');
    sh.weatherPhase = 'STORM_ACTIVE';
    sh.defense.wave = 4;
    addFish(sh, 'storm_manta', 6, 0);
    stepShelterDefense(sh, 0.2);
    expect(sh.defense.microWeather.some((z) => z.type === 'local_thundercloud')).toBe(true);
    const before = sh.power.charge;
    for (let i = 0; i < 22; i++) stepShelterDefense(sh, 0.2);
    expect(sh.power.charge).toBeGreaterThan(before);
  });

  it('burns a powered facility when the storm manta cloud has no lightning rod', () => {
    const sh = makeShelter();
    const generator = addBuilding(sh, 'pedal_generator');
    sh.weatherPhase = 'STORM_ACTIVE';
    sh.defense.wave = 4;
    addFish(sh, 'storm_manta', 6, 0);
    stepShelterDefense(sh, 0.2);
    for (let i = 0; i < 22; i++) stepShelterDefense(sh, 0.2);
    expect(generator.hp).toBeLessThan(generator.maxHp);
    expect(sh.power.fires.some((f) => f.uid === generator.uid)).toBe(true);
  });

  it('lets the megaphone interrupt the vortex swordfish telegraph', () => {
    const sh = makeShelter();
    addBuilding(sh, 'megaphone');
    const vortex = addFish(sh, 'vortex_swordfish', 5.2, 0);
    sh.defense.wave = 5;
    stepShelterDefense(sh, 0.2);
    expect(vortex.aiState).toBe('TELEGRAPH');
    stepShelterDefense(sh, 0.2);
    expect(vortex.aiState).toBe('STUNNED');
    expect(vortex.stateTimerSec).toBeGreaterThan(3);
  });

  it('telegraphs a waterspout and freezes purifier pipes with the frost whale', () => {
    const vortexShelter = makeShelter();
    const vortex = addFish(vortexShelter, 'vortex_swordfish', 5.2, 0);
    vortexShelter.defense.wave = 5;
    stepShelterDefense(vortexShelter, 0.2);
    expect(vortex.aiState).toBe('TELEGRAPH');
    expect(vortex.chargeSec).toBeGreaterThan(4);
    for (let i = 0; i < 27; i++) stepShelterDefense(vortexShelter, 0.2);
    expect(vortexShelter.defense.microWeather.some((z) => z.type === 'waterspout')).toBe(true);

    const frostShelter = makeShelter();
    const purifier = addBuilding(frostShelter, 'water_purifier');
    frostShelter.defense.wave = 7;
    addFish(frostShelter, 'frost_hail_whale', 7, 0);
    stepShelterDefense(frostShelter, 0.2);
    expect(frostShelter.defense.microWeather.some((z) => z.type === 'frost_fog_hail')).toBe(true);
    expect(purifier.frozenSec).toBeGreaterThan(7);
  });
});
