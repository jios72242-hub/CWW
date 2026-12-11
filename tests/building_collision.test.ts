import { describe, expect, it } from 'vitest';
import { RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import {
  buildingBoxesOverlap,
  circleOverlapsBuildingBox,
  getBuildingCollisionBox
} from '../src/shared/config/buildingCollision.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  clampToNearestShelterDeckPos,
  isWalkableOnShelterDeck,
  placeBuilding,
  resolveShelterDeckMove,
  SHELTER_PLAYER_RADIUS
} from '../src/shared/sim/shelterSim.ts';
import type { PlacedBuilding } from '../src/shared/types.ts';

const TILE = RAFT_GRID_CONFIG.tileSizeMeters;

function shelterWithMaterials() {
  const shelter = createInitialShelterState('COL01');
  shelter.tutorial.completed = true;
  shelter.storage.push(
    { itemId: 'driftwood', qty: 30 },
    { itemId: 'polymer_scrap', qty: 30 },
    { itemId: 'scrap_alloy', qty: 30 },
    { itemId: 'copper_coil', qty: 20 }
  );
  return shelter;
}

function assertOutsideChest(shelter: ReturnType<typeof shelterWithMaterials>, x: number, z: number): void {
  const chest = shelter.buildings.find((b) => b.kind === 'storage_chest')!;
  const box = getBuildingCollisionBox(chest.kind, chest.level);
  expect(
    circleOverlapsBuildingBox(x, z, SHELTER_PLAYER_RADIUS, chest.gx * TILE, chest.gz * TILE, box)
  ).toBe(false);
}

describe('Building collision volumes (no clipping through facilities)', () => {
  it('uses measured per-kind/per-level collision boxes', () => {
    expect(getBuildingCollisionBox('storage_chest', 1).halfX).toBeGreaterThan(0.75);
    expect(getBuildingCollisionBox('water_purifier', 3).halfX).toBeGreaterThan(0.8);
    expect(getBuildingCollisionBox('defense_turret', 3).halfX).toBeGreaterThan(0.95);
    expect(buildingBoxesOverlap(0, 0, { halfX: 0.8, halfZ: 0.8 }, 1.2, 0, { halfX: 0.8, halfZ: 0.8 })).toBe(true);
    expect(buildingBoxesOverlap(0, 0, { halfX: 0.8, halfZ: 0.8 }, 2.2, 0, { halfX: 0.8, halfZ: 0.8 })).toBe(false);
  });

  it('marks the facility interior as non-walkable and keeps the surrounding deck walkable', () => {
    const shelter = shelterWithMaterials();
    const chest = shelter.buildings.find((b) => b.kind === 'storage_chest')!;
    expect(isWalkableOnShelterDeck(shelter, chest.gx * TILE, chest.gz * TILE)).toBe(false);
    expect(isWalkableOnShelterDeck(shelter, chest.gx * TILE, chest.gz * TILE + 1.45)).toBe(true);
    expect(isWalkableOnShelterDeck(shelter, chest.gx * TILE, chest.gz * TILE, 0.36, true)).toBe(true);
  });

  it('stops forward movement at the wall instead of passing through the model', () => {
    const shelter = shelterWithMaterials();
    const chest = shelter.buildings.find((b) => b.kind === 'storage_chest')!;
    let x = 0;
    let z = 2.0;
    for (let i = 0; i < 80; i++) {
      const next = resolveShelterDeckMove(shelter, x, z, 0, 0);
      x = next.x;
      z = next.z;
    }
    // Chest half depth 0.84 + diver radius 0.36 => cannot reach z < 1.2.
    expect(z).toBeGreaterThan(1.1);
    assertOutsideChest(shelter, x, z);
    // Walk away freely again.
    const back = resolveShelterDeckMove(shelter, x, z, 0, 2.6);
    expect(back.z).toBeGreaterThan(2.3);
  });

  it('slides along a facility instead of sticking (diagonal movement)', () => {
    const shelter = shelterWithMaterials();
    let x = -0.9;
    let z = 1.9;
    for (let i = 0; i < 40; i++) {
      const next = resolveShelterDeckMove(shelter, x, z, x + 0.35, z - 0.35);
      x = next.x;
      z = next.z;
    }
    assertOutsideChest(shelter, x, z);
    expect(x).toBeGreaterThan(-0.4);
  });

  it('clamps a spawned/teleported player out of a facility volume', () => {
    const shelter = shelterWithMaterials();
    const clamped = clampToNearestShelterDeckPos(shelter, 0, 0);
    expect(isWalkableOnShelterDeck(shelter, clamped.x, clamped.z)).toBe(true);
    assertOutsideChest(shelter, clamped.x, clamped.z);
    const spawn = clampToNearestShelterDeckPos(shelter, 0, 2.0);
    expect(spawn).toEqual({ x: 0, z: 2.0 });
    assertOutsideChest(shelter, spawn.x, spawn.z);
  });

  it('refuses to place a facility on top of a standing player', () => {
    const shelter = shelterWithMaterials();
    const gx = 1;
    const gz = 1;
    const blocked = placeBuilding(shelter, 'salt_rack', gx, gz, {
      avoidPoints: [{ x: gx * TILE, z: gz * TILE }]
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toContain('玩家');
    const placed = placeBuilding(shelter, 'salt_rack', gx, gz);
    expect(placed.ok).toBe(true);
    expect(isWalkableOnShelterDeck(shelter, gx * TILE, gz * TILE)).toBe(false);
  });

  it('increased deck spacing lets the diver walk between adjacent facilities', () => {
    const shelter = shelterWithMaterials();
    shelter.buildings = [];
    const chest = (uid: string, gx: number): PlacedBuilding => ({
      uid, kind: 'storage_chest', gx, gz: 0, level: 1, rotation: 0, progressSec: 0, readyQty: 0,
      hp: 140, maxHp: 140
    });
    shelter.buildings.push(chest('left', 0), chest('right', 1));
    const corridorX = TILE / 2;
    let x = corridorX;
    let z = 2.2;
    expect(isWalkableOnShelterDeck(shelter, x, z)).toBe(true);
    for (let i = 0; i < 40; i++) {
      const moved = resolveShelterDeckMove(shelter, x, z, x, z - 0.16);
      x = moved.x;
      z = moved.z;
      expect(isWalkableOnShelterDeck(shelter, x, z)).toBe(true);
    }
    expect(z).toBeLessThan(-1.6);
    expect(x).toBeCloseTo(corridorX, 1);
  });

  it('slides smoothly through the corridor at a diagonal angle', () => {
    const shelter = shelterWithMaterials();
    shelter.buildings = [];
    const box = (uid: string, gx: number, gz: number): PlacedBuilding => ({
      uid, kind: 'storage_chest', gx, gz, level: 1, rotation: 0, progressSec: 0, readyQty: 0,
      hp: 140, maxHp: 140
    });
    shelter.buildings.push(box('left', 0, 0), box('right', 1, 0));
    let x = TILE / 2;
    let z = 2.2;
    for (let i = 0; i < 70; i++) {
      const moved = resolveShelterDeckMove(shelter, x, z, TILE / 2 + 0.1, z - 0.16);
      x = moved.x;
      z = moved.z;
      expect(isWalkableOnShelterDeck(shelter, x, z)).toBe(true);
    }
    expect(z).toBeLessThan(-1.3);
  });

  it('legacy saves with overlapping facilities cannot be walked through', () => {
    const shelter = shelterWithMaterials();
    const overlap: PlacedBuilding = {
      uid: 'legacy_overlap',
      kind: 'gear_bench',
      gx: 0,
      gz: 0,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: 160,
      maxHp: 160
    };
    shelter.buildings.push(overlap);
    expect(isWalkableOnShelterDeck(shelter, 0.1, 0.1)).toBe(false);
    const clamped = clampToNearestShelterDeckPos(shelter, 0.1, 0.1);
    expect(isWalkableOnShelterDeck(shelter, clamped.x, clamped.z)).toBe(true);
  });

  it('never teleports when a step starts while touching a facility', () => {
    const shelter = shelterWithMaterials();
    const chest = shelter.buildings.find((b) => b.kind === 'storage_chest')!;
    const box = getBuildingCollisionBox(chest.kind, chest.level);
    // 2 cm inside the collision skin: exactly where a diagonal slide can leave the diver.
    const startZ = chest.gz * TILE + box.halfZ + SHELTER_PLAYER_RADIUS - 0.02;
    expect(isWalkableOnShelterDeck(shelter, 0, startZ)).toBe(false);
    const moved = resolveShelterDeckMove(shelter, 0, startZ, 0, startZ + 0.05);
    // Resolved by a minimal push-out, never by snapping to the nearest free cell.
    expect(Math.hypot(moved.x, moved.z - startZ)).toBeLessThan(0.2);
    expect(isWalkableOnShelterDeck(shelter, moved.x, moved.z)).toBe(true);
    assertOutsideChest(shelter, moved.x, moved.z);
  });
});
