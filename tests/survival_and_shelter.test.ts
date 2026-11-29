import { describe, expect, it } from 'vitest';
import { RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import {
  clampToNearestShelterDeckPos,
  collectAllShelterProduction,
  demolishBuilding,
  expandRaftTile,
  isWalkableOnShelterDeck,
  placeBuilding,
  reinforceRaftTile,
  resolveShelterDeckMove,
  startBuilding,
  stepShelterTick,
  upgradeBuilding
} from '../src/shared/sim/shelterSim.ts';
import { stepPlayerVitals, useConsumableItem } from '../src/shared/sim/survivalSim.ts';
import {
  createDefaultPlayerProfile,
  createInitialShelterState
} from '../src/shared/save/saveMigration.ts';

describe('M2 Survival & Diving + M3 Shelter Grid Expansion & Production', () => {
  it('drains hunger/thirst over scaled time, accelerates oxygen drain with depth, and consumes supplies', () => {
    const prof = createDefaultPlayerProfile('p1', 'tok1', '测试海员', 'orange_diver');

    // Simulate 5 real seconds at 25m underwater vs 3m underwater
    const shallowVitals = { ...prof.vitals };
    const deepVitals = { ...prof.vitals };

    for (let i = 0; i < 100; i++) {
      stepPlayerVitals(shallowVitals, prof.gear, 0.05, {
        inRaid: true,
        submergedDepthMeters: 3,
        wantsSprint: false,
        isMoving: true
      });
      stepPlayerVitals(deepVitals, prof.gear, 0.05, {
        inRaid: true,
        submergedDepthMeters: 25,
        wantsSprint: false,
        isMoving: true
      });
    }

    expect(shallowVitals.hunger).toBeLessThan(prof.vitals.hunger);
    expect(shallowVitals.thirst).toBeLessThan(prof.vitals.thirst);
    expect(deepVitals.oxygen).toBeLessThan(shallowVitals.oxygen);

    // Exhaust oxygen -> HP suffocation damage
    deepVitals.oxygen = 0;
    const hpBefore = deepVitals.hp;
    stepPlayerVitals(deepVitals, prof.gear, 0.5, {
      inRaid: true,
      submergedDepthMeters: 25,
      wantsSprint: false,
      isMoving: false
    });
    expect(deepVitals.hp).toBeLessThan(hpBefore);

    // Drink water_pouch from backpack
    prof.inventory.backpack.push({ itemId: 'water_pouch', qty: 1 });
    deepVitals.thirst = 30;
    const useRes = useConsumableItem({
      inv: prof.inventory,
      storage: [],
      vitals: deepVitals,
      itemId: 'water_pouch',
      fromStorage: false,
      inRaid: true
    });
    expect(useRes.ok).toBe(true);
    expect(deepVitals.thirst).toBeGreaterThan(60);
    expect(countItemInStacks(prof.inventory.backpack, 'water_pouch')).toBe(0);
  });

  it('validates 4-neighbor raft expansion, edge-only fishing nets, upgrades, and production cycles', () => {
    const shelter = createInitialShelterState('RAFT99');
    // Give extra building materials
    shelter.storage.push(
      { itemId: 'driftwood', qty: 20 },
      { itemId: 'polymer_scrap', qty: 20 },
      { itemId: 'scrap_alloy', qty: 20 },
      { itemId: 'copper_coil', qty: 10 },
      { itemId: 'titanium_frame', qty: 5 }
    );

    // Disconnected tile fails
    expect(expandRaftTile(shelter, 5, 5).ok).toBe(false);
    // Adjacent tile (2, 0) succeeds (initial raft spans -2..1)
    const exp = expandRaftTile(shelter, 2, 0);
    expect(exp.ok).toBe(true);

    // Interior tile (-1, -1) cannot hold fishing_net
    expect(placeBuilding(shelter, 'fishing_net', -1, -1).ok).toBe(false);
    // Edge tile (2, 0) accepts fishing_net
    const netRes = placeBuilding(shelter, 'fishing_net', 2, 0);
    expect(netRes.ok).toBe(true);

    // Place water_purifier, crop_planter, salt_rack on free tiles
    const wp = placeBuilding(shelter, 'water_purifier', 1, 0);
    const cp = placeBuilding(shelter, 'crop_planter', 1, 1);
    const sr = placeBuilding(shelter, 'salt_rack', -1, 1);
    expect(wp.ok && cp.ok && sr.ok).toBe(true);

    // P1-4: a freshly placed water purifier is OFF and must be started manually.
    expect(wp.building!.runState).toBe('OFF');

    // Upgrade water_purifier to Lv2
    const up = upgradeBuilding(shelter, wp.building!.uid);
    expect(up.ok).toBe(true);
    expect(wp.building!.level).toBe(2);

    // Step shelter 40 seconds -> all 4 facilities produce outputs -> collect into storage
    for (let i = 0; i < 800; i++) {
      stepShelterTick(shelter, 0.05);
    }
    // The purifier was never started, so it must not have produced anything.
    const collectedBeforeStart = collectAllShelterProduction(shelter);
    expect(collectedBeforeStart.some((s) => s.itemId === 'water_pouch')).toBe(false);

    // Start the purifier and step again -> it produces within its upgrade interval.
    expect(startBuilding(shelter, wp.building!.uid).ok).toBe(true);
    for (let i = 0; i < 800; i++) {
      stepShelterTick(shelter, 0.05);
    }
    const collected = collectAllShelterProduction(shelter);
    expect(collected.some((s) => s.itemId === 'water_pouch')).toBe(true);
    expect(collected.some((s) => s.itemId === 'raw_fish')).toBe(true);
    expect(collected.some((s) => s.itemId === 'sea_greens')).toBe(true);
    expect(collected.some((s) => s.itemId === 'sea_salt')).toBe(true);

    // Demolish fishing net succeeds and refunds 90% of build cost, and starter buildings can also be demolished
    const woodBefore = countItemInStacks(shelter.storage, 'driftwood');
    expect(demolishBuilding(shelter, netRes.building!.uid).ok).toBe(true);
    expect(countItemInStacks(shelter.storage, 'driftwood')).toBe(woodBefore + 2);

    // Demolish upgraded Lv2 water purifier -> refunds 90% build + Lv2 upgrade costs
    const scrapBefore = countItemInStacks(shelter.storage, 'scrap_alloy');
    expect(demolishBuilding(shelter, wp.building!.uid).ok).toBe(true);
    expect(countItemInStacks(shelter.storage, 'scrap_alloy')).toBe(scrapBefore + 2);

    // Starter storage chest is also demolishable now
    const starterChest = shelter.buildings.find((b) => b.kind === 'storage_chest');
    expect(starterChest).toBeDefined();
    expect(demolishBuilding(shelter, starterChest!.uid).ok).toBe(true);
  });

  it('keeps shelter character strictly inside raft deck bounds and allows walking onto newly expanded tiles', () => {
    const shelter = createInitialShelterState('DECK01');
    shelter.storage.push({ itemId: 'driftwood', qty: 10 }, { itemId: 'polymer_scrap', qty: 10 });

    const TILE = RAFT_GRID_CONFIG.tileSizeMeters;
    const maxDeckEdge = 1.5 * TILE;
    const minDeckEdge = -2.5 * TILE;
    // Initial raft tiles cover gx in [-2..1], gz in [-2..1]; outer edges depend on tile size.
    let px = 0;
    let pz = 2.0;

    // Push hard East (+X) and South (+Z) repeatedly — must never leave deck
    for (let i = 0; i < 60; i++) {
      const moved = resolveShelterDeckMove(shelter, px, pz, px + 0.5, pz + 0.5);
      px = moved.x;
      pz = moved.z;
      expect(isWalkableOnShelterDeck(shelter, px, pz)).toBe(true);
    }
    expect(px).toBeLessThanOrEqual(maxDeckEdge);
    expect(pz).toBeLessThanOrEqual(maxDeckEdge);

    // Push hard West (-X) and North (-Z) — must stay inside [-5.5, +3.3]
    for (let i = 0; i < 120; i++) {
      const moved = resolveShelterDeckMove(shelter, px, pz, px - 0.5, pz - 0.5);
      px = moved.x;
      pz = moved.z;
      expect(isWalkableOnShelterDeck(shelter, px, pz)).toBe(true);
    }
    expect(px).toBeGreaterThanOrEqual(minDeckEdge);
    expect(pz).toBeGreaterThanOrEqual(minDeckEdge);

    // Out-of-bounds legacy coordinate (12, 12) is clamped back onto walkable deck
    const recovered = clampToNearestShelterDeckPos(shelter, 12, 12);
    expect(isWalkableOnShelterDeck(shelter, recovered.x, recovered.z)).toBe(true);

    // Expand an L-shaped tile at (2, 0) (center x=4.4, z=0) -> now walkable onto (2, 0), blocked toward ocean (2, 1)
    expect(expandRaftTile(shelter, 2, 0).ok).toBe(true);
    let lx: number = TILE;
    let lz = 0;
    for (let i = 0; i < 30; i++) {
      const m = resolveShelterDeckMove(shelter, lx, lz, lx + 0.4, lz);
      lx = m.x;
      lz = m.z;
    }
    expect(lx).toBeGreaterThan(TILE + 1.2);
    expect(isWalkableOnShelterDeck(shelter, lx, lz)).toBe(true);
    // Push South from (2, 0) into unbuilt ocean (2, 1) -> remains strictly on (2, 0)
    const blockSouth = resolveShelterDeckMove(shelter, lx, lz, lx, lz + 3.0);
    expect(blockSouth.z).toBeLessThanOrEqual(TILE / 2 + 0.05);
    expect(isWalkableOnShelterDeck(shelter, blockSouth.x, blockSouth.z)).toBe(true);
  });

  it('reinforces a raft tile through three visual tiers (wood -> patchwork iron -> riveted steel)', () => {
    const shelter = createInitialShelterState('SOLO01');
    shelter.storage.push(
      { itemId: 'scrap_alloy', qty: 20 },
      { itemId: 'driftwood', qty: 20 },
      { itemId: 'polymer_scrap', qty: 10 },
      { itemId: 'copper_coil', qty: 10 }
    );
    const tile = shelter.tiles.find((t) => t.gx === -2 && t.gz === -2)!;
    expect(tile.tier).toBe(1);

    const lv2 = reinforceRaftTile(shelter, -2, -2);
    expect(lv2.ok).toBe(true);
    expect(tile.tier).toBe(2);
    expect(tile.maxHp).toBe(200);

    const lv3 = reinforceRaftTile(shelter, -2, -2);
    expect(lv3.ok).toBe(true);
    expect(tile.tier).toBe(3);
    expect(tile.maxHp).toBe(320);
    expect(tile.hp).toBe(320);

    const capped = reinforceRaftTile(shelter, -2, -2);
    expect(capped.ok).toBe(false);
    expect(capped.reason).toContain('最高');
  });
});
