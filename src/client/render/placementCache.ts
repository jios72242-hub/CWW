import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import { BARRICADE_SIDES } from '../../shared/config/barricades.ts';
import { WALL_DEFS, isWallKind } from '../../shared/config/walls.ts';
import {
  isAdjacentToRaft,
  isExposedBarricadeSide,
  relocateBuilding,
  validateBarricadePlacement,
  validateBuildingPlacement,
  validateWallPlacement,
  wallPlacementSides
} from '../../shared/sim/shelterSim.ts';
import type { BuildingKind, ShelterState, WallKind } from '../../shared/types.ts';

export interface PlacementAdjacencySession {
  spots: Array<{ gx: number; gz: number }>;
  kind: BuildingKind;
  level: 1 | 2 | 3;
  ignoreUid: string | null;
}

export interface PlacementSpotsResult {
  spots: Array<{ gx: number; gz: number }>;
  adjacencySession: PlacementAdjacencySession | null;
}

export interface PlacementQueryOpts {
  relocateUid: string | null;
  deckPlacement: boolean;
  buildPlacementKind: BuildingKind | 'barricade' | WallKind | null;
  selfX: number;
  selfZ: number;
}

interface CacheEntry {
  sig: string;
  result: PlacementSpotsResult;
}

const placementCache = new WeakMap<object, CacheEntry>();
let lastGlobalSig = '';
let lastGlobalResult: PlacementSpotsResult | null = null;

function buildPlacementSignature(shelter: ShelterState, opts: PlacementQueryOpts): string {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const pgx = Math.round(opts.selfX / step);
  const pgz = Math.round(opts.selfZ / step);

  let mode = 'none';
  if (opts.relocateUid) mode = `rel:${opts.relocateUid}`;
  else if (opts.deckPlacement) mode = 'deck';
  else if (opts.buildPlacementKind) mode = `b:${opts.buildPlacementKind}`;

  // Fast path: when no placement tool is active, skip scanning tiles/walls/buildings entirely.
  if (mode === 'none') return 'none';

  const parts: string[] = [mode, `p:${pgx},${pgz}`, `t:${shelter.tiles.length}`];
  for (let i = 0; i < shelter.tiles.length; i++) {
    const t = shelter.tiles[i];
    parts.push(`${t.gx},${t.gz}`);
  }
  const bs = shelter.buildings;
  parts.push(`b:${bs.length}`);
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    parts.push(`${b.uid}:${b.kind}:${b.gx},${b.gz}:${b.level}:${(b.constructionSec ?? 0) > 0 ? 1 : 0}`);
  }
  const ws = shelter.walls ?? [];
  parts.push(`w:${ws.length}`);
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    parts.push(`${w.kind}:${w.gx},${w.gz}:${w.side}`);
  }
  const bars = shelter.barricades ?? [];
  parts.push(`r:${bars.length}`);
  for (let i = 0; i < bars.length; i++) {
    const r = bars[i];
    parts.push(`${r.gx},${r.gz}:${r.side}`);
  }
  const links = shelter.links ?? [];
  if (opts.relocateUid) {
    parts.push(`l:${links.length}`);
  }
  return parts.join('|');
}

/**
 * Memoizes legal placement/relocation cells behind a compact structural signature plus the
 * player's current grid cell, eliminating per-frame `O(tiles * buildings)` cloning and GC churn.
 */
export function computePlacementSpotsCached(
  shelter: ShelterState,
  opts: PlacementQueryOpts
): PlacementSpotsResult {
  const sig = buildPlacementSignature(shelter, opts);
  if (sig === 'none') {
    const empty: PlacementSpotsResult = { spots: [], adjacencySession: null };
    if (lastGlobalSig === 'none' && lastGlobalResult) return lastGlobalResult;
    lastGlobalSig = 'none';
    lastGlobalResult = empty;
    return empty;
  }

  const weakHit = placementCache.get(shelter);
  if (weakHit && weakHit.sig === sig) return weakHit.result;
  if (lastGlobalSig === sig && lastGlobalResult) {
    placementCache.set(shelter, { sig, result: lastGlobalResult });
    return lastGlobalResult;
  }

  const spots: Array<{ gx: number; gz: number }> = [];
  let adjacencySession: PlacementAdjacencySession | null = null;
  const avoid = [{ x: opts.selfX, z: opts.selfZ }];

  if (opts.relocateUid) {
    const targetB = shelter.buildings.find((x) => x.uid === opts.relocateUid);
    if (targetB && (targetB.constructionSec ?? 0) <= 0) {
      // Reuse a single shallow copy of the shelter across all tile checks instead of cloning per tile.
      const baseBuildings = shelter.buildings;
      const tempBuildings = baseBuildings.map((x) => ({ ...x }));
      const tempLinks = [...(shelter.links ?? [])];
      const tempShelter: ShelterState = {
        ...shelter,
        buildings: tempBuildings,
        links: tempLinks
      };
      const targetIdx = tempBuildings.findIndex((x) => x.uid === opts.relocateUid);
      const origGx = targetB.gx;
      const origGz = targetB.gz;
      for (let i = 0; i < shelter.tiles.length; i++) {
        const t = shelter.tiles[i];
        if (t.gx === origGx && t.gz === origGz) continue;
        // Restore target slot and links in case the previous check succeeded and mutated them.
        if (targetIdx >= 0) {
          tempBuildings[targetIdx].gx = origGx;
          tempBuildings[targetIdx].gz = origGz;
        }
        tempShelter.links = tempLinks.length > 0 ? tempLinks.slice() : [];
        const check = relocateBuilding(tempShelter, opts.relocateUid, t.gx, t.gz, avoid);
        if (check.ok) spots.push({ gx: t.gx, gz: t.gz });
      }
      adjacencySession = { spots, kind: targetB.kind, level: targetB.level, ignoreUid: opts.relocateUid };
    }
  } else if (opts.deckPlacement) {
    const waterCells = new Set<string>();
    for (const w of shelter.walls ?? []) {
      if (WALL_DEFS[w.kind]?.footprint === 'water_cell') {
        waterCells.add(`${w.gx},${w.gz}`);
      }
    }
    for (let gx = RAFT_GRID_CONFIG.minCoord; gx <= RAFT_GRID_CONFIG.maxCoord; gx++) {
      for (let gz = RAFT_GRID_CONFIG.minCoord; gz <= RAFT_GRID_CONFIG.maxCoord; gz++) {
        if (waterCells.has(`${gx},${gz}`)) continue;
        if (!isAdjacentToRaft(shelter, gx, gz)) continue;
        spots.push({ gx, gz });
      }
    }
  } else if (opts.buildPlacementKind === 'barricade') {
    for (const t of shelter.tiles) {
      const okSide = BARRICADE_SIDES.some(
        (side) =>
          isExposedBarricadeSide(shelter, t.gx, t.gz, side) &&
          validateBarricadePlacement(shelter, t.gx, t.gz, side, { checkCosts: false }).ok
      );
      if (okSide) spots.push({ gx: t.gx, gz: t.gz });
    }
  } else if (opts.buildPlacementKind && isWallKind(opts.buildPlacementKind)) {
    const kind = opts.buildPlacementKind;
    for (let gx = RAFT_GRID_CONFIG.minCoord; gx <= RAFT_GRID_CONFIG.maxCoord; gx++) {
      for (let gz = RAFT_GRID_CONFIG.minCoord; gz <= RAFT_GRID_CONFIG.maxCoord; gz++) {
        const sides = wallPlacementSides(shelter, kind, gx, gz);
        if (sides.length === 0) continue;
        if (!validateWallPlacement(shelter, kind, gx, gz, sides[0], { checkCosts: false }).ok) continue;
        spots.push({ gx, gz });
      }
    }
  } else if (opts.buildPlacementKind) {
    for (const t of shelter.tiles) {
      const check = validateBuildingPlacement(shelter, opts.buildPlacementKind, t.gx, t.gz, {
        checkCosts: false,
        avoidPoints: avoid
      });
      if (check.ok) spots.push({ gx: t.gx, gz: t.gz });
    }
    adjacencySession = {
      spots,
      kind: opts.buildPlacementKind as BuildingKind,
      level: 1,
      ignoreUid: null
    };
  }

  const result: PlacementSpotsResult = { spots, adjacencySession };
  placementCache.set(shelter, { sig, result });
  lastGlobalSig = sig;
  lastGlobalResult = result;
  return result;
}

/** Clears the cached placement result (useful for unit tests). */
export function clearPlacementSpotsCache(): void {
  lastGlobalSig = '';
  lastGlobalResult = null;
}
