import type { AdjacencySnapshot } from '../config/adjacency.ts';
import { BARRICADE_SIDE_VECTORS } from '../config/barricades.ts';
import { BUILDINGS, buildingStockCap } from '../config/buildings.ts';
import {
  CRAB_BINS,
  CRAB_FINDS,
  CRAB_STATION_LIMIT,
  ECOLOGY_KINDS,
  OYSTER_SHELLS,
  type EcologyKind
} from '../config/ecology.ts';
import { OTTER_LIMIT, SHRIMP_LIMIT } from '../config/guard.ts';
import { WALL_DEFS } from '../config/walls.ts';
import type { BarricadeSide, BuildingKind, ItemStack, PlacedBuilding, ShelterState } from '../types.ts';

export function isEcologyKind(kind: BuildingKind): kind is EcologyKind {
  return (ECOLOGY_KINDS as readonly BuildingKind[]).includes(kind);
}

/** Crab stations, oyster racks and shrimps work over the edge, so they need sea in front. */
export function needsOpenWater(kind: BuildingKind): boolean {
  return kind === 'crab_salvage' || kind === 'oyster_farm' || kind === 'snap_cannon';
}

/** Kinds of which one raft may only have so many. */
const RAFT_LIMITS: Partial<Record<BuildingKind, number>> = {
  crab_salvage: CRAB_STATION_LIMIT,
  otter_repair: OTTER_LIMIT,
  snap_cannon: SHRIMP_LIMIT
};

/** The parts of a raft that decide where its open water is. */
export type RaftOutline = Pick<ShelterState, 'tiles'> & Partial<Pick<ShelterState, 'walls' | 'barricades'>>;

const hasTile = (s: RaftOutline, gx: number, gz: number) => s.tiles.some((t) => t.gx === gx && t.gz === gz);

/**
 * Whether this side of a deck cell looks out on the sea with no wall or boom in the way. Something
 * that fires over what floats there (`overFloats`) only minds the walls on deck.
 */
export function isClearWaterSide(
  shelter: RaftOutline,
  gx: number,
  gz: number,
  side: BarricadeSide,
  overFloats = false
): boolean {
  const { dx, dz } = BARRICADE_SIDE_VECTORS[side];
  if (!hasTile(shelter, gx, gz) || hasTile(shelter, gx + dx, gz + dz)) return false;
  // The frame of a coral wall is in the way even after the coral on it was eaten.
  if (shelter.walls?.some((w) => (w.hp > 0 || w.broken) && (
    (w.gx === gx && w.gz === gz && w.side === side) ||
    (w.gx === gx + dx && w.gz === gz + dz && !(overFloats && WALL_DEFS[w.kind]?.footprint === 'water_cell'))))) return false;
  return !shelter.barricades?.some((w) => w.hp > 0 && w.gx === gx && w.gz === gz && w.side === side);
}

/** The side players see best comes first. */
const WORK_SIDES: readonly BarricadeSide[] = ['S', 'E', 'W', 'N'];

/** Side a crab station or oyster rack works on; the crew's boat keeps the raft's outer east side. */
export function openWaterSide(
  shelter: RaftOutline,
  gx: number,
  gz: number,
  overFloats = false
): BarricadeSide | null {
  for (const side of WORK_SIDES) {
    if (!isClearWaterSide(shelter, gx, gz, side, overFloats)) continue;
    if (side === 'E' && !shelter.tiles.some((t) => t.gx > gx)) continue;
    return side;
  }
  return null;
}

/** Side a building that needs the sea works on; the shrimp fires over coral and booms. */
export function workSide(shelter: RaftOutline, kind: BuildingKind, gx: number, gz: number): BarricadeSide | null {
  return needsOpenWater(kind) ? openWaterSide(shelter, gx, gz, kind === 'snap_cannon') : null;
}

/** Why a building of this kind may not stand here, beyond the rules every facility has. */
export function ecologySiteProblem(
  shelter: ShelterState,
  kind: BuildingKind,
  gx: number,
  gz: number,
  opts?: { moving?: boolean }
): string | null {
  const limit = RAFT_LIMITS[kind];
  if (limit && !opts?.moving && shelter.buildings.filter((b) => b.kind === kind).length >= limit) {
    return `每座木筏最多 ${limit} 座${BUILDINGS[kind].name}`;
  }
  if (needsOpenWater(kind) && !workSide(shelter, kind, gx, gz)) {
    return `${BUILDINGS[kind].name}前面要有开阔水面，停船那一侧不能用`;
  }
  return null;
}

export type EcologyHalt = 'full' | 'no_purifier' | 'no_water';

/** Why a finished sponge, crab station or oyster rack stands still; null while it works. */
export function ecologyHalt(
  shelter: ShelterState,
  b: PlacedBuilding,
  adjacency: Pick<AdjacencySnapshot, 'fedSpongeUids'>
): EcologyHalt | null {
  if (b.kind === 'sponge_filter' && !adjacency.fedSpongeUids.has(b.uid)) return 'no_purifier';
  if (needsOpenWater(b.kind) && !openWaterSide(shelter, b.gx, b.gz)) return 'no_water';
  return b.readyQty >= buildingStockCap(b.kind, b.level) ? 'full' : null;
}

export const ECOLOGY_HALT_TEXT: Record<EcologyKind, Partial<Record<EcologyHalt, string>>> = {
  sponge_filter: { full: '淤泥箱满了，收取后继续', no_purifier: '旁边没有净水设施，未工作' },
  crab_salvage: { full: '箱子满了，收取后继续', no_water: '前面没有开阔水面，未工作' },
  oyster_farm: { full: '珍珠都熟了，收取后继续', no_water: '前面没有开阔水面，未工作' }
};

/** Stores what one finished round brought. Never more than fits. */
export function storeEcologyRound(b: PlacedBuilding, rng: () => number): void {
  const room = buildingStockCap(b.kind, b.level) - b.readyQty;
  const spec = BUILDINGS[b.kind].levels[b.level];
  // The black-lipped oyster is the last to ripen and gives two pearls at once.
  const twin = b.kind === 'oyster_farm' && b.level === 3 && b.readyQty >= OYSTER_SHELLS[3] - 1;
  const count = Math.min(room, (spec.outputQty ?? 0) + Number(twin));
  if (count <= 0) return;
  if (b.kind === 'crab_salvage') {
    const bins = crabBins(b);
    for (let i = 0; i < count; i++) bins[rollFind(b.level, rng)] += 1;
    b.crabStock = bins;
    b.crabTrips = (b.crabTrips ?? 0) + 1;
  }
  b.readyQty += count;
}

function rollFind(level: 1 | 2 | 3, rng: () => number): number {
  const odds = CRAB_FINDS[level];
  let roll = rng() * odds.reduce((n, o) => n + o, 0);
  for (let i = 0; i < odds.length; i++) {
    roll -= odds[i];
    if (roll < 0) return i;
  }
  return 0;
}

/** A crab station's bins as a full, safe list. */
export function crabBins(b: Pick<PlacedBuilding, 'crabStock'>): number[] {
  return CRAB_BINS.map((_, i) => {
    const n = b.crabStock?.[i];
    return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  });
}

/** Empties a crab station and returns what was in it. */
export function takeCrabStock(b: PlacedBuilding): ItemStack[] {
  const out = crabBins(b).map((qty, i) => ({ itemId: CRAB_BINS[i], qty })).filter((s) => s.qty > 0);
  b.crabStock = CRAB_BINS.map(() => 0);
  b.readyQty = 0;
  return out;
}

/** Brings the stock of a loaded building back inside its limits. */
export function repairEcologyStock(b: PlacedBuilding, raw: { crabStock?: unknown; crabTrips?: unknown }): void {
  let room = buildingStockCap(b.kind, b.level);
  b.readyQty = Math.max(0, Math.min(room, Math.floor(b.readyQty)));
  if (b.kind !== 'crab_salvage') return;
  b.crabStock = crabBins({ crabStock: Array.isArray(raw.crabStock) ? raw.crabStock : undefined }).map((n) => {
    const kept = Math.min(room, n);
    room -= kept;
    return kept;
  });
  b.readyQty = b.crabStock.reduce((n, q) => n + q, 0);
  b.crabTrips = typeof raw.crabTrips === 'number' && Number.isFinite(raw.crabTrips) ? Math.max(0, Math.floor(raw.crabTrips)) : 0;
}
