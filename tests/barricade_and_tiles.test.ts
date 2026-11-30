import { describe, expect, it } from 'vitest';
import { RAFT_GRID_CONFIG, BUILDINGS } from '../src/shared/config/buildings.ts';
import { WALL_DEFS } from '../src/shared/config/walls.ts';
import { BARRICADE_CONFIG } from '../src/shared/config/barricades.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  demolishBuilding,
  expandRaftTile,
  isExposedBarricadeSide,
  placeBarricade,
  placeBuilding,
  placeWall,
  validateBarricadePlacement
} from '../src/shared/sim/shelterSim.ts';
import { damageShelterTile } from '../src/shared/sim/shelterDefense.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import type { PlacedBuilding, ShelterState } from '../src/shared/types.ts';

const TILE = RAFT_GRID_CONFIG.tileSizeMeters;

function makeShelter(): ShelterState {
  const shelter = createInitialShelterState('WALL01');
  shelter.tutorial.completed = true;
  shelter.storage.push(
    { itemId: 'driftwood', qty: 300 },
    { itemId: 'polymer_scrap', qty: 300 },
    { itemId: 'scrap_alloy', qty: 300 },
    { itemId: 'copper_coil', qty: 300 },
    { itemId: 'titanium_frame', qty: 300 }
  );
  return shelter;
}

function addBuildingAt(shelter: ShelterState, kind: PlacedBuilding['kind'], gx: number, gz: number): PlacedBuilding {
  const b: PlacedBuilding = {
    uid: `b_${kind}_${gx}_${gz}`,
    kind,
    gx,
    gz,
    level: 1,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: BUILDINGS[kind].levels[1].maxHp,
    maxHp: BUILDINGS[kind].levels[1].maxHp
  };
  shelter.buildings.push(b);
  return b;
}

function southEdgeTile(shelter: ShelterState): { gx: number; gz: number } {
  const tile = shelter.tiles.find((t) => !shelter.tiles.some((o) => o.gx === t.gx && o.gz === t.gz + 1));
  if (!tile) throw new Error('no south edge tile');
  return { gx: tile.gx, gz: tile.gz };
}

describe('Edge barricades + edge-deck durability', () => {
  it('places only on exposed deck rims and blocks duplicates', () => {
    const shelter = makeShelter();
    const edge = southEdgeTile(shelter);
    expect(isExposedBarricadeSide(shelter, edge.gx, edge.gz, 'S')).toBe(true);
    expect(isExposedBarricadeSide(shelter, 0, 0, 'N')).toBe(false);
    expect(validateBarricadePlacement(shelter, edge.gx, edge.gz, 'S', { checkCosts: false }).ok).toBe(true);
    const placed = placeBarricade(shelter, edge.gx, edge.gz, 'S');
    expect(placed.ok).toBe(true);
    expect(shelter.barricades.length).toBe(1);
    expect(placeBarricade(shelter, edge.gx, edge.gz, 'S').ok).toBe(false);
  });

  it('barricade absorbs attacks before the deck (then overflow hits the deck)', () => {
    const shelter = makeShelter();
    const edge = southEdgeTile(shelter);
    placeBarricade(shelter, edge.gx, edge.gz, 'S');
    const tile = shelter.tiles.find((t) => t.gx === edge.gx && t.gz === edge.gz)!;
    const wall = shelter.barricades[0];
    const tileHpBefore = tile.hp;
    const wallHpBefore = wall.hp;
    // Attacker approaching from the south => hits the S wall.
    damageShelterTile(shelter, edge.gx, edge.gz, 40, 'fish', { x: edge.gx * TILE, z: edge.gz * TILE + 6 });
    expect(tile.hp).toBe(tileHpBefore);
    expect(wall.hp).toBe(wallHpBefore - 40);
    expect(shelter.defense.tileHits.some((h) => h.gx === edge.gx && h.gz === edge.gz)).toBe(true);
    // Huge hit destroys the wall; the overflow finally damages the deck.
    damageShelterTile(shelter, edge.gx, edge.gz, 500, 'fish', { x: edge.gx * TILE, z: edge.gz * TILE + 6 });
    expect(shelter.barricades.length).toBe(0);
    expect(tile.hp).toBeLessThan(tileHpBefore);
  });

  it('a facility on a deck tile reduces tile damage (higher effective durability)', () => {
    const a = makeShelter();
    const b = makeShelter();
    const edge = southEdgeTile(a);
    addBuildingAt(b, 'storage_chest', edge.gx, edge.gz);
    const ta = a.tiles.find((t) => t.gx === edge.gx && t.gz === edge.gz)!;
    const tb = b.tiles.find((t) => t.gx === edge.gx && t.gz === edge.gz)!;
    const da = ta.hp;
    const db = tb.hp;
    damageShelterTile(a, edge.gx, edge.gz, 60, 'fish', { x: edge.gx * TILE, z: edge.gz * TILE + 6 });
    damageShelterTile(b, edge.gx, edge.gz, 60, 'fish', { x: edge.gx * TILE, z: edge.gz * TILE + 6 });
    const dropA = da - ta.hp;
    const dropB = db - tb.hp;
    expect(dropA).toBeGreaterThan(dropB);
    expect(dropB).toBeCloseTo(dropA * 0.6, 1);
  });

  it('demolishing returns 90% of construction/upgrade materials', () => {
    const shelter = makeShelter();
    const placed = placeBuilding(shelter, 'salt_rack', 1, 1);
    expect(placed.ok).toBe(true);
    const uid = placed.building!.uid;
    const woodBefore = countItemInStacks(shelter.storage, 'driftwood');
    const alloyBefore = countItemInStacks(shelter.storage, 'scrap_alloy');
    expect(demolishBuilding(shelter, uid).ok).toBe(true);
    // salt_rack build cost: driftwood 3 -> 90% = 2, scrap_alloy 1 -> 1
    expect(countItemInStacks(shelter.storage, 'driftwood')).toBe(woodBefore + 2);
    expect(countItemInStacks(shelter.storage, 'scrap_alloy')).toBe(alloyBefore + 1);
  });

  it('will not lay a deck tile under a floating water obstacle', () => {
    const shelter = makeShelter();
    shelter.walls.push({
      uid: 'w_water',
      kind: 'water_boom',
      gx: 2,
      gz: 0,
      side: 'W',
      level: 1,
      hp: 200,
      maxHp: 200
    });
    const blocked = expandRaftTile(shelter, 2, 0);
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toContain('水上');
  });

  it('auto-lays a deck under a solid wall placed on adjacent water and charges both', () => {
    const shelter = makeShelter();
    const woodBefore = countItemInStacks(shelter.storage, 'driftwood');
    const polymerBefore = countItemInStacks(shelter.storage, 'polymer_scrap');
    const wallKind = 'scrap_seawall';
    const placed = placeWall(shelter, wallKind, 2, 0, 'E');
    expect(placed.ok).toBe(true);
    expect(shelter.tiles.some((t) => t.gx === 2 && t.gz === 0)).toBe(true);
    expect(countItemInStacks(shelter.storage, 'driftwood')).toBeLessThanOrEqual(
      woodBefore - (WALL_DEFS[wallKind].buildCosts.find((c) => c.itemId === 'driftwood')?.qty ?? 0)
    );
    expect(countItemInStacks(shelter.storage, 'polymer_scrap')).toBeLessThanOrEqual(
      polymerBefore - (RAFT_GRID_CONFIG.expandCost.find((c) => c.itemId === 'polymer_scrap')?.qty ?? 0)
    );
  });

  it('floating water obstacles do not auto-lay a deck', () => {
    const shelter = makeShelter();
    const res = placeWall(shelter, 'water_boom', 2, 0, 'W');
    expect(res.ok).toBe(true);
    expect(shelter.tiles.some((t) => t.gx === 2 && t.gz === 0)).toBe(false);
  });

  it('barricade config survives save normalization shape', () => {
    expect(BARRICADE_CONFIG.maxHp).toBeGreaterThan(0);
    expect(BARRICADE_CONFIG.buildCosts.length).toBeGreaterThan(0);
  });
});
