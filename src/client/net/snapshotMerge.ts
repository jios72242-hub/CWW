import type { AuthoritativeWorldSnapshot, SeaPoiState, WorldLootNode } from '../../shared/types.ts';

export interface RaidStaticsCache {
  raidId: string;
  lootNodes: WorldLootNode[];
  pois: SeaPoiState[];
}

/**
 * The server omits the near-static raid lists (loot nodes, POIs) while their content signature
 * is unchanged. Refill them from the last full payload so every consumer sees a complete
 * snapshot, and return the cache to keep for the next frame.
 */
export function mergeRaidStatics(
  snapshot: AuthoritativeWorldSnapshot,
  cache: RaidStaticsCache | null
): RaidStaticsCache | null {
  const raid = snapshot.raid;
  if (!raid) return null;
  if (raid.lootNodes && raid.pois) {
    return { raidId: raid.raidId, lootNodes: raid.lootNodes, pois: raid.pois };
  }
  const usable = cache && cache.raidId === raid.raidId ? cache : null;
  raid.lootNodes = raid.lootNodes ?? usable?.lootNodes ?? [];
  raid.pois = raid.pois ?? usable?.pois ?? [];
  return usable ?? { raidId: raid.raidId, lootNodes: raid.lootNodes, pois: raid.pois };
}
