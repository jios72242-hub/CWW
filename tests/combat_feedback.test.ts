import { describe, expect, it } from 'vitest';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { shelterFishStats } from '../src/shared/config/shelterDefense.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  damageShelterTile,
  startShelterDefenseWaveNow,
  stepShelterDefense
} from '../src/shared/sim/shelterDefense.ts';
import { expandRaftTile } from '../src/shared/sim/shelterSim.ts';
import type { PlacedBuilding, ShelterFishKind, ShelterFishState, ShelterState } from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('FB001');
  sh.buildings = [];
  sh.defense.phase = 'WAVE';
  sh.defense.wave = 1;
  sh.weatherPhase = 'STORM_ACTIVE';
  return sh;
}

function addFish(
  sh: ShelterState,
  kind: ShelterFishKind,
  x: number,
  z: number,
  targetGx = 0,
  targetGz = 0
): ShelterFishState {
  const stats = shelterFishStats(kind, sh.defense.wave);
  const fish: ShelterFishState = {
    uid: `fish_${kind}`,
    kind,
    x,
    y: 0.2,
    z,
    angle: Math.atan2(targetGx * 3.0 - x, targetGz * 3.0 - z),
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
    scale: stats.scale
  };
  sh.defense.fish.push(fish);
  return fish;
}

function addBuilding(sh: ShelterState, hp = 1): PlacedBuilding {
  const b: PlacedBuilding = {
    uid: 'b_target',
    kind: 'crop_planter',
    gx: 0,
    gz: 0,
    level: 1,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp,
    maxHp: BUILDINGS.crop_planter.levels[1].maxHp
  };
  sh.buildings.push(b);
  return b;
}

describe('Combat feedback 路 fish collision and weather elites', () => {
  it('keeps a fish body outside the deck footprint instead of clipping through it', () => {
    const sh = makeShelter();
    const fish = addFish(sh, 'mutant', 0.4, 0.2);
    for (let i = 0; i < 30; i++) stepShelterDefense(sh, 0.1);
    // The tile is 3.0m wide; the fish must be at least half-tile + body radius away.
    const dist = Math.hypot(fish.x, fish.z);
    expect(dist).toBeGreaterThan(1.5 + fish.collisionRadius - 0.06);
  });

  it('gives weather elites more HP, higher damage and a different attack mode', () => {
    const normal = shelterFishStats('mutant', 3);
    const eel = shelterFishStats('storm_eel', 3);
    const angler = shelterFishStats('fog_angler', 3);
    expect(eel.hp).toBeGreaterThan(normal.hp * 2);
    expect(eel.damageMult).toBeGreaterThan(normal.damageMult * 2);
    expect(eel.attackKind).toBe('ranged');
    expect(angler.attackKind).toBe('lunge');
    expect(eel.attackRange).toBeGreaterThan(normal.attackRange);
  });

  it('summons a local thundercloud for the storm manta', () => {
    const sh = makeShelter();
    sh.weatherPhase = 'STORM_ACTIVE';
    sh.defense.wave = 4;
    const manta = addFish(sh, 'storm_manta', 6.0, 0);
    expect(manta.attackKind).toBe('lightning');
    expect(sh.tiles.some((t) => t.gx === 0 && t.gz === 0)).toBe(true);
    stepShelterDefense(sh, 0.2);
    expect(manta.x).toBeCloseTo(6, 1);
    expect(manta.attackAnimSec).toBeGreaterThan(0);
    expect(sh.defense.microWeather.some((z) => z.type === 'local_thundercloud')).toBe(true);
  });

  it('spawns a storm manta when a wave begins during a storm', () => {
    const sh = makeShelter();
    sh.defense.phase = 'PREP';
    sh.defense.prepSec = 10;
    sh.defense.wave = 3;
    sh.weatherPhase = 'STORM_ACTIVE';
    const res = startShelterDefenseWaveNow(sh);
    expect(res.ok).toBe(true);
    const kinds = sh.defense.fish.map((f) => f.kind);
    expect(kinds).toContain('storm_manta');
    expect(kinds).toContain('chainsaw_sawfish');
  });

  it('queues a wall shatter burst when a barrier absorbs its last hit', () => {
    const sh = makeShelter();
    sh.walls = [
      {
        uid: 'wall_weak',
        kind: 'barrel_wall',
        gx: 0,
        gz: 1,
        side: 'S',
        level: 1,
        hp: 1,
        maxHp: 520
      }
    ];
    addFish(sh, 'mutant', 0, 4.6, 0, 1);
    for (let i = 0; i < 4; i++) stepShelterDefense(sh, 0.2);
    expect(sh.walls).toHaveLength(0);
    expect(sh.defense.shatters.some((s) => s.kind === 'wall')).toBe(true);
  });

  it('queues a shatter burst at zero durability for a facility and for the deck', () => {
    const facilityShelter = makeShelter();
    addBuilding(facilityShelter, 1);
    addFish(facilityShelter, 'mutant', 2.15, 0);
    stepShelterDefense(facilityShelter, 0.2);
    expect(facilityShelter.buildings).toHaveLength(0);
    expect(facilityShelter.defense.shatters.some((s) => s.kind === 'building')).toBe(true);

    const deckShelter = makeShelter();
    const targetTile = deckShelter.tiles.find((t) => t.gx === 0 && t.gz === 0)!;
    targetTile.hp = 1;
    addFish(deckShelter, 'mutant', 2.15, 0);
    stepShelterDefense(deckShelter, 0.2);
    expect(targetTile.hp).toBe(0);
    expect(deckShelter.tiles.some((t) => t.gx === 0 && t.gz === 0)).toBe(false);
    expect(deckShelter.defense.shatters.some((s) => s.kind === 'tile')).toBe(true);
    // A destroyed plate must be re-laid before a building can be placed there again.
    expect(expandRaftTile(deckShelter, 0, 0).ok).toBe(true);
    expect(deckShelter.tiles.some((t) => t.gx === 0 && t.gz === 0)).toBe(true);
  });

  it('retargets a fish to the nearest remaining deck edge after its plate breaks', () => {
    const sh = makeShelter();
    const fish = addFish(sh, 'mutant', 2.2, 0, 0, 0);
    damageShelterTile(sh, 0, 0, 999, 'fish');
    expect(sh.tiles.some((t) => t.gx === 0 && t.gz === 0)).toBe(false);
    stepShelterDefense(sh, 0.2);
    expect(fish.targetGx === 0 && fish.targetGz === 0).toBe(false);
    expect(sh.tiles.some((t) => t.gx === fish.targetGx && t.gz === fish.targetGz)).toBe(true);
  });
});

