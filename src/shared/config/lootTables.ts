import type { ItemId, LootBandId, ReturnBeaconState } from '../types.ts';

export const SEA_MAP_CONFIG = {
  /** Initial loot seeding radius around origin & beacons (sea itself is unbounded) */
  halfSize: 300,
  /** Return beacons sit around radius 220m on outer ring */
  beaconRingRadius: 220,
  /** Inside 26m of ANY return beacon: near-zero loot and no pirates */
  beaconSafeNoLootRadius: 26,
  /** Channel radius to extract at own team's beacon */
  beaconInteractRadius: 10,
  /** Grid step for procedural loot sampling */
  lootSampleStepMeters: 20,
  /** Max live loot nodes maintained around active players */
  maxWorldLootNodes: 320,
  /** Respawn check interval in seconds */
  lootRespawnIntervalSec: 5,
  /** Loot bag lifetime after player/pirate death */
  lootBagTtlSec: 240
} as const;

export interface WeightedLootEntry {
  itemId: ItemId;
  minQty: number;
  maxQty: number;
  weight: number;
  minDepth: number;
  maxDepth: number;
}

export interface LootBandConfig {
  band: LootBandId;
  name: string;
  minNearestBeaconDist: number;
  maxNearestBeaconDist: number;
  /** Spawn probability at each candidate sample point (0..1) */
  densityProb: number;
  entries: WeightedLootEntry[];
}

export const LOOT_BANDS: Record<LootBandId, LootBandConfig> = {
  0: {
    band: 0,
    name: '归航安全圈',
    minNearestBeaconDist: 0,
    maxNearestBeaconDist: 26,
    densityProb: 0.02,
    entries: [
      { itemId: 'driftwood', minQty: 1, maxQty: 2, weight: 65, minDepth: 0, maxDepth: 0 },
      { itemId: 'polymer_scrap', minQty: 1, maxQty: 2, weight: 35, minDepth: 0, maxDepth: 0 }
    ]
  },
  1: {
    band: 1,
    name: '近海漂流带',
    minNearestBeaconDist: 26,
    maxNearestBeaconDist: 120,
    densityProb: 0.54,
    entries: [
      { itemId: 'driftwood', minQty: 1, maxQty: 3, weight: 32, minDepth: 0, maxDepth: 2 },
      { itemId: 'polymer_scrap', minQty: 1, maxQty: 3, weight: 28, minDepth: 0, maxDepth: 3 },
      { itemId: 'scrap_alloy', minQty: 1, maxQty: 2, weight: 16, minDepth: 0, maxDepth: 7 },
      { itemId: 'raw_fish', minQty: 1, maxQty: 2, weight: 12, minDepth: 0, maxDepth: 6 },
      { itemId: 'seed_pack', minQty: 1, maxQty: 1, weight: 6, minDepth: 0, maxDepth: 5 },
      { itemId: 'water_pouch', minQty: 1, maxQty: 1, weight: 6, minDepth: 0, maxDepth: 3 }
    ]
  },
  2: {
    band: 2,
    name: '暗礁沉船带',
    minNearestBeaconDist: 120,
    maxNearestBeaconDist: 215,
    densityProb: 0.75,
    entries: [
      { itemId: 'scrap_alloy', minQty: 2, maxQty: 4, weight: 24, minDepth: 0, maxDepth: 14 },
      { itemId: 'copper_coil', minQty: 1, maxQty: 3, weight: 24, minDepth: 10, maxDepth: 20 },
      { itemId: 'polymer_scrap', minQty: 2, maxQty: 3, weight: 14, minDepth: 0, maxDepth: 8 },
      { itemId: 'titanium_frame', minQty: 1, maxQty: 2, weight: 14, minDepth: 18, maxDepth: 28 },
      { itemId: 'dried_fish', minQty: 1, maxQty: 2, weight: 8, minDepth: 0, maxDepth: 6 },
      { itemId: 'med_gel', minQty: 1, maxQty: 1, weight: 6, minDepth: 0, maxDepth: 12 },
      { itemId: 'blueprint_chip', minQty: 1, maxQty: 1, weight: 6, minDepth: 18, maxDepth: 28 },
      { itemId: 'filter_core', minQty: 1, maxQty: 1, weight: 5, minDepth: 14, maxDepth: 26 },
      { itemId: 'sealed_crate', minQty: 1, maxQty: 1, weight: 6, minDepth: 16, maxDepth: 28 },
      { itemId: 'treasure_cask', minQty: 1, maxQty: 1, weight: 4, minDepth: 20, maxDepth: 30 }
    ]
  },
  3: {
    band: 3,
    name: '远海深渊区',
    minNearestBeaconDist: 215,
    maxNearestBeaconDist: 999999,
    densityProb: 0.94,
    entries: [
      { itemId: 'copper_coil', minQty: 2, maxQty: 4, weight: 18, minDepth: 12, maxDepth: 28 },
      { itemId: 'titanium_frame', minQty: 1, maxQty: 2, weight: 24, minDepth: 20, maxDepth: 36 },
      { itemId: 'blueprint_chip', minQty: 1, maxQty: 2, weight: 18, minDepth: 22, maxDepth: 38 },
      { itemId: 'treasure_cask', minQty: 1, maxQty: 2, weight: 16, minDepth: 22, maxDepth: 36 },
      { itemId: 'sealed_crate', minQty: 1, maxQty: 1, weight: 12, minDepth: 18, maxDepth: 34 },
      { itemId: 'filter_core', minQty: 1, maxQty: 1, weight: 8, minDepth: 16, maxDepth: 32 },
      { itemId: 'abyssal_core', minQty: 1, maxQty: 1, weight: 12, minDepth: 28, maxDepth: 42 },
      { itemId: 'oxygen_canister', minQty: 1, maxQty: 1, weight: 6, minDepth: 12, maxDepth: 26 },
      { itemId: 'salted_fish', minQty: 1, maxQty: 2, weight: 6, minDepth: 0, maxDepth: 12 }
    ]
  }
};

/**
 * Computes shortest planar distance from (x, z) to any active return beacon.
 * Returns both minimum beacon distance and the configured loot band.
 */
export function evaluateDistanceLootBand(
  x: number,
  z: number,
  beacons: readonly Pick<ReturnBeaconState, 'x' | 'z'>[]
): { nearestBeaconDist: number; band: LootBandId; config: LootBandConfig } {
  let minD = Number.POSITIVE_INFINITY;
  for (const b of beacons) {
    const d = Math.hypot(x - b.x, z - b.z);
    if (d < minD) minD = d;
  }
  if (!Number.isFinite(minD)) {
    minD = Math.hypot(x, z);
  }
  // Core abyssal center boost: points very close to map center (r < 85m) elevate to Band 3.
  const centerDist = Math.hypot(x, z);
  let band: LootBandId = 1;
  if (minD < LOOT_BANDS[0].maxNearestBeaconDist) {
    band = 0;
  } else if (minD >= LOOT_BANDS[3].minNearestBeaconDist || centerDist < 85) {
    band = 3;
  } else if (minD >= LOOT_BANDS[2].minNearestBeaconDist) {
    band = 2;
  } else {
    band = 1;
  }
  return {
    nearestBeaconDist: minD,
    band,
    config: LOOT_BANDS[band]
  };
}
