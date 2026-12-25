import { describe, expect, it } from 'vitest';
import { RAFT_GRID_CONFIG, BUILDINGS } from '../src/shared/config/buildings.ts';
import { WALL_DEFS, getWallSpec } from '../src/shared/config/walls.ts';
import {
  createInitialShelterState,
  createNewRoomSaveV2,
  migrateSaveData
} from '../src/shared/save/saveMigration.ts';
import {
  demolishWall,
  placeWall,
  repairWall,
  resolveShelterDeckMove,
  stepShelterTick,
  upgradeWall,
  validateWallPlacement,
  wallPlacementSides
} from '../src/shared/sim/shelterSim.ts';
import {
  damageShelterTile,
  stepShelterDefense
} from '../src/shared/sim/shelterDefense.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import type {
  PlacedBuilding,
  ShelterFishState,
  ShelterState,
  WallKind
} from '../src/shared/types.ts';

const TILE = RAFT_GRID_CONFIG.tileSizeMeters;

function makeShelter(): ShelterState {
  const shelter = createInitialShelterState('WAL001');
  shelter.tutorial.completed = true;
  shelter.tiles.push(
    { gx: 1, gz: 1, tier: 1, hp: 100, maxHp: 100 },
    { gx: -2, gz: 1, tier: 1, hp: 100, maxHp: 100 }
  );
  shelter.storage.push(
    { itemId: 'driftwood', qty: 500 },
    { itemId: 'polymer_scrap', qty: 500 },
    { itemId: 'scrap_alloy', qty: 500 },
    { itemId: 'copper_coil', qty: 500 },
    { itemId: 'titanium_frame', qty: 500 },
    { itemId: 'blueprint_chip', qty: 50 }
  );
  return shelter;
}

function southEdgeTile(shelter: ShelterState): { gx: number; gz: number } {
  const tile = shelter.tiles.find(
    (t) => !shelter.tiles.some((o) => o.gx === t.gx && o.gz === t.gz + 1)
  );
  if (!tile) throw new Error('no south edge tile');
  // Pick a cell without a starter facility.
  const free = shelter.tiles.find(
    (t) =>
      !shelter.tiles.some((o) => o.gx === t.gx && o.gz === t.gz + 1) &&
      !shelter.buildings.some((b) => b.gx === t.gx && b.gz === t.gz)
  );
  return free ?? { gx: tile.gx, gz: tile.gz };
}

function freeSouthEdge(shelter: ShelterState): { gx: number; gz: number } {
  const tile = shelter.tiles.find(
    (t) =>
      !shelter.tiles.some((o) => o.gx === t.gx && o.gz === t.gz + 1) &&
      !shelter.buildings.some((b) => b.gx === t.gx && b.gz === t.gz) &&
      !(shelter.walls ?? []).some((w) => w.gx === t.gx && w.gz === t.gz)
  );
  if (!tile) throw new Error('no free south edge tile');
  return { gx: tile.gx, gz: tile.gz };
}

function makeFish(gx: number, gz: number, zOffset = 6): ShelterFishState {
  return {
    uid: 'fish_test',
    kind: 'mutant',
    x: gx * TILE,
    y: 0.38,
    z: gz * TILE + zOffset,
    angle: Math.PI,
    hp: 500,
    maxHp: 500,
    speed: 2.6,
    targetGx: gx,
    targetGz: gz,
    biteCooldownSec: 0.01,
    biteFlashSec: 0,
    collisionRadius: 0.72,
    attackKind: 'bite',
    attackAnimSec: 0,
    scale: 1.75
  };
}

function placeWallAt(shelter: ShelterState, kind: WallKind, side: 'N' | 'E' | 'S' | 'W') {
  const cell = freeSouthEdge(shelter);
  const water = WALL_DEFS[kind].footprint === 'water_cell';
  const gx = cell.gx;
  const gz = water ? cell.gz + 1 : cell.gz;
  const placed = placeWall(shelter, kind, gx, gz, water ? 'N' : side);
  expect(placed.ok).toBe(true);
  return { wall: placed.wall!, gx, gz, cell };
}

describe('Modular wall system · placement & footprints', () => {
  it('declares the four sheet walls with the requested footprints', () => {
    expect(WALL_DEFS.scrap_seawall.footprint).toBe('deck_full');
    expect(WALL_DEFS.barrel_wall.footprint).toBe('deck_half');
    expect(WALL_DEFS.spike_fortress.footprint).toBe('deck_half');
    expect(WALL_DEFS.water_boom.footprint).toBe('water_cell');
    for (const def of Object.values(WALL_DEFS)) {
      expect(def.levels[1].maxHp).toBeGreaterThan(0);
      expect(def.buildCosts.length).toBeGreaterThan(0);
      // Every built wall has spiky / barbed surfaces that reflect damage; the coral grows back instead.
      if (def.living) expect(def.levels[1].regrowPerMin).toBeGreaterThan(0);
      else expect(def.levels[1].reflectRatio).toBeGreaterThan(0);
    }
  });

  it('places a full-cell driftwood seawall only on a free, ocean-facing deck tile', () => {
    const shelter = makeShelter();
    const cell = southEdgeTile(shelter);
    expect(wallPlacementSides(shelter, 'scrap_seawall', cell.gx, cell.gz)).toContain('S');
    // Interior side is not ocean-facing.
    expect(validateWallPlacement(shelter, 'scrap_seawall', cell.gx, cell.gz, 'N').ok).toBe(false);
    const r = placeWall(shelter, 'scrap_seawall', cell.gx, cell.gz, 'S');
    expect(r.ok).toBe(true);
    expect(shelter.walls).toHaveLength(1);
    expect(r.wall!.hp).toBe(getWallSpec('scrap_seawall', 1).maxHp);
    // One wall per cell, and never on top of a facility.
    expect(placeWall(shelter, 'scrap_seawall', cell.gx, cell.gz, 'S').ok).toBe(false);
    expect(placeWall(shelter, 'barrel_wall', 0, 0, 'S').ok).toBe(false);
  });

  it('half-cell walls need an exposed rim; a building on the cell blocks them', () => {
    const shelter = makeShelter();
    const cell = freeSouthEdge(shelter);
    expect(placeWall(shelter, 'barrel_wall', cell.gx, cell.gz, 'S').ok).toBe(true);
    const second = freeSouthEdge(shelter);
    const building: PlacedBuilding = {
      uid: 'b_test',
      kind: 'salt_rack',
      gx: second.gx,
      gz: second.gz,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: BUILDINGS.salt_rack.levels[1].maxHp,
      maxHp: BUILDINGS.salt_rack.levels[1].maxHp
    };
    shelter.buildings.push(building);
    expect(placeWall(shelter, 'spike_fortress', second.gx, second.gz, 'S').ok).toBe(false);
  });

  it('floating obstacles deploy only on open water touching the deck', () => {
    const shelter = makeShelter();
    const cell = freeSouthEdge(shelter);
    // On the deck itself is invalid.
    expect(validateWallPlacement(shelter, 'water_boom', cell.gx, cell.gz, 'N').ok).toBe(false);
    // Two cells away from the deck is invalid.
    expect(validateWallPlacement(shelter, 'water_boom', cell.gx, cell.gz + 2, 'N').ok).toBe(false);
    // The adjacent water cell works and faces back at the deck.
    expect(wallPlacementSides(shelter, 'water_boom', cell.gx, cell.gz + 1)).toEqual(['N']);
    const r = placeWall(shelter, 'water_boom', cell.gx, cell.gz + 1, 'N');
    expect(r.ok).toBe(true);
    expect(shelter.tiles.some((t) => t.gx === cell.gx && t.gz === cell.gz + 1)).toBe(false);
  });

  it('consumes build materials and refunds 90% on demolition', () => {
    const shelter = makeShelter();
    const woodBefore = countItemInStacks(shelter.storage, 'driftwood');
    const { wall } = placeWallAt(shelter, 'scrap_seawall', 'S');
    expect(countItemInStacks(shelter.storage, 'driftwood')).toBe(
      woodBefore - WALL_DEFS.scrap_seawall.buildCosts[0].qty
    );
    const woodAfterBuild = countItemInStacks(shelter.storage, 'driftwood');
    const r = demolishWall(shelter, wall.uid);
    expect(r.ok).toBe(true);
    expect(shelter.walls).toHaveLength(0);
    expect(countItemInStacks(shelter.storage, 'driftwood')).toBeGreaterThan(woodAfterBuild);
  });
});

describe('Modular wall system · collision volumes', () => {
  it('a full-cell seawall is now solid only on the outer half-cell', () => {
    const shelter = makeShelter();
    const cell = freeSouthEdge(shelter);
    expect(placeWall(shelter, 'scrap_seawall', cell.gx, cell.gz, 'S').ok).toBe(true);
    const cx = cell.gx * TILE;
    const cz = cell.gz * TILE;
    const moved = resolveShelterDeckMove(shelter, cx, cz - 2.0, cx, cz + 1.0);
    expect(moved.z).toBeLessThan(cz + 0.1);
    // The inner half stays walkable so the player can step close to the wall.
    const inner = resolveShelterDeckMove(shelter, cx, cz - 2.0, cx, cz - 1.9);
    expect(inner.z).toBeCloseTo(cz - 1.9, 1);
  });

  it('a half-cell wall blocks the outer half but leaves the inner half walkable', () => {
    const shelter = makeShelter();
    const cell = freeSouthEdge(shelter);
    expect(placeWall(shelter, 'barrel_wall', cell.gx, cell.gz, 'S').ok).toBe(true);
    const cx = cell.gx * TILE;
    const cz = cell.gz * TILE;
    const blocked = resolveShelterDeckMove(shelter, cx, cz - 2.0, cx, cz + 0.9);
    expect(blocked.z).toBeLessThan(cz + 0.1);
    // Standing behind the wall on the still-free inner half is fine.
    const behind = resolveShelterDeckMove(shelter, cx, cz - 1.0, cx, cz - 0.9);
    expect(behind.z).toBeCloseTo(cz - 0.9, 1);
  });
});

describe('Modular wall system · durability, absorption and spike reflect', () => {
  it('walls eat the bite before the deck and reflect damage back onto the fish', () => {
    const shelter = makeShelter();
    const { wall, cell } = placeWallAt(shelter, 'spike_fortress', 'S');
    const tile = shelter.tiles.find((t) => t.gx === cell.gx && t.gz === cell.gz)!;
    const tileHp = tile.hp;
    const wallHp = wall.hp;
    const fish = makeFish(cell.gx, cell.gz);
    const dmg = 100;
    damageShelterTile(shelter, cell.gx, cell.gz, dmg, 'fish', { x: fish.x, z: fish.z }, fish);
    expect(wall.hp).toBeCloseTo(wallHp - dmg, 3);
    expect(tile.hp).toBe(tileHp);
    const spec = getWallSpec('spike_fortress', wall.level);
    expect(fish.hp).toBeCloseTo(fish.maxHp - (dmg * spec.reflectRatio + spec.reflectFlat), 3);
    expect(shelter.defense.wallHits.some((h) => h.uid === wall.uid)).toBe(true);
  });

  it('a floating boom shields the deck edge it is moored to', () => {
    const shelter = makeShelter();
    const { wall, cell } = placeWallAt(shelter, 'water_boom', 'S');
    const tile = shelter.tiles.find((t) => t.gx === cell.gx && t.gz === cell.gz)!;
    const tileHp = tile.hp;
    damageShelterTile(shelter, cell.gx, cell.gz, 50, 'fish', { x: cell.gx * TILE, z: cell.gz * TILE + 6 });
    expect(wall.hp).toBeLessThan(wall.maxHp);
    expect(tile.hp).toBeCloseTo(tileHp, 3);
  });

  it('slows and shreds fish swimming through the spiked water boom field', () => {
    const shelter = makeShelter();
    const { wall, cell } = placeWallAt(shelter, 'water_boom', 'S');
    const fish = makeFish(cell.gx, cell.gz, 0);
    fish.x = cell.gx * TILE;
    fish.z = (cell.gz + 1) * TILE;
    fish.speed = 20;
    shelter.defense.phase = 'WAVE';
    shelter.defense.wave = 1;
    shelter.defense.fish = [fish];
    const tile = shelter.tiles.find((t) => t.gx === cell.gx && t.gz === cell.gz)!;
    const tileHp = tile.hp;
    const hpBefore = fish.hp;
    const zBefore = fish.z;
    stepShelterDefense(shelter, 0.1);
    const surviving = shelter.defense.fish[0];
    expect(surviving.hp).toBeLessThan(hpBefore);
    // Slowed far below the raw 20 m/s, and pushed toward the deck at the reduced speed.
    expect(Math.abs(surviving.z - zBefore)).toBeLessThan(20 * 0.1 * 0.7);
    // The boom soaks the bite (and may take a little damage) so the deck plate is untouched.
    expect(tile.hp).toBe(tileHp);
    expect(wall.hp).toBeGreaterThan(0);
  });

  it('destroys a wall when it absorbs more than its durability, leaking the rest to the deck', () => {
    const shelter = makeShelter();
    const { wall, cell } = placeWallAt(shelter, 'barrel_wall', 'S');
    const tile = shelter.tiles.find((t) => t.gx === cell.gx && t.gz === cell.gz)!;
    const tileHp = tile.hp;
    damageShelterTile(shelter, cell.gx, cell.gz, wall.maxHp + 60, 'fish', {
      x: cell.gx * TILE,
      z: cell.gz * TILE + 6
    });
    expect(shelter.walls).toHaveLength(0);
    expect(tile.hp).toBeLessThan(tileHp);
    expect(shelter.defense.events.some((e) => e.text.includes('被摧毁'))).toBe(true);
  });

  it('upgrades raise durability and repair restores it', () => {
    const shelter = makeShelter();
    const { wall } = placeWallAt(shelter, 'spike_fortress', 'S');
    expect(upgradeWall(shelter, wall.uid).ok).toBe(true);
    expect(wall.level).toBe(2);
    expect(wall.maxHp).toBe(getWallSpec('spike_fortress', 2).maxHp);
    wall.hp = 100;
    expect(repairWall(shelter, wall.uid).ok).toBe(true);
    expect(wall.hp).toBe(wall.maxHp);
    expect(repairWall(shelter, wall.uid).ok).toBe(false);
    expect(upgradeWall(shelter, wall.uid).ok).toBe(true);
    expect(upgradeWall(shelter, wall.uid).ok).toBe(false);
  });

  it('walls shelter their deck tile from storm wear', () => {
    const exposed = makeShelter();
    const sheltered = makeShelter();
    const cell = freeSouthEdge(sheltered);
    expect(placeWall(sheltered, 'barrel_wall', cell.gx, cell.gz, 'S').ok).toBe(true);
    exposed.weatherPhase = 'STORM_ACTIVE';
    sheltered.weatherPhase = 'STORM_ACTIVE';
    exposed.weatherTimerSec = 120;
    sheltered.weatherTimerSec = 120;
    const tileA = exposed.tiles.find((t) => t.gx === cell.gx && t.gz === cell.gz)!;
    const tileB = sheltered.tiles.find((t) => t.gx === cell.gx && t.gz === cell.gz)!;
    const hpA = tileA.hp;
    const hpB = tileB.hp;
    stepShelterTick(exposed, 8, { defense: false });
    stepShelterTick(sheltered, 8, { defense: false });
    const dropA = hpA - tileA.hp;
    const dropB = hpB - tileB.hp;
    expect(dropA).toBeGreaterThan(0);
    expect(dropB).toBeLessThan(dropA * 0.5);
  });
});

describe('Modular wall system · persistence', () => {
  it('old saves without walls load with an empty wall list', () => {
    const room = createNewRoomSaveV2('WAL002');
    const raw = JSON.parse(JSON.stringify(room)) as Record<string, unknown>;
    const shelter = raw.shelter as Record<string, unknown>;
    delete shelter.walls;
    const migrated = migrateSaveData(raw, 'WAL002');
    expect(migrated).not.toBeNull();
    expect(migrated!.shelter.walls).toEqual([]);
  });

  it('round-trips placed walls with level and hp', () => {
    const shelter = makeShelter();
    const { wall } = placeWallAt(shelter, 'water_boom', 'S');
    upgradeWall(shelter, wall.uid);
    wall.hp = wall.maxHp * 0.5;
    const room = createNewRoomSaveV2('WAL003');
    room.shelter = shelter;
    const migrated = migrateSaveData(JSON.parse(JSON.stringify(room)), 'WAL003');
    expect(migrated!.shelter.walls).toHaveLength(1);
    const restored = migrated!.shelter.walls[0];
    expect(restored.kind).toBe('water_boom');
    expect(restored.level).toBe(2);
    expect(restored.maxHp).toBe(getWallSpec('water_boom', 2).maxHp);
    expect(restored.hp).toBeCloseTo(wall.maxHp * 0.5, 0);
  });
});
