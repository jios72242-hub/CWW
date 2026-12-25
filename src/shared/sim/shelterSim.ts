import {
  BUILDINGS,
  RAFT_GRID_CONFIG,
  buildingCells,
  buildingCenter,
  nextBuildingLevel
} from '../config/buildings.ts';
import { DEFAULT_LAMP_VARIETY, isOpenLampVariety, type LampVariety } from '../config/lamps.ts';
import { BARRICADE_CONFIG, BARRICADE_SIDE_VECTORS, BARRICADE_SIDES } from '../config/barricades.ts';
import { computeAdjacency } from '../config/adjacency.ts';
import {
  WALL_DEFS,
  WALL_SIDE_VECTORS,
  getWallSpec,
  isWallKind,
  wallCollisionCenter,
  wallStands
} from '../config/walls.ts';
import {
  buildingBoxesOverlap,
  circleOverlapsBuildingBox,
  getBuildingCollisionBox,
  pointIntersectsFacilityBox
} from '../config/buildingCollision.ts';
import { CRAFT_RECIPES, GEAR_REPAIR_COST, GEAR_UPGRADE_RECIPES } from '../config/items.ts';
import { STORM_CONFIG } from '../config/threatsAndWeather.ts';
import { CAPTIVE_CONFIG } from '../config/power.ts';
import { ecologyHalt, ecologySiteProblem, isEcologyKind, storeEcologyRound } from './ecologyOps.ts';
import { growCoral, stepOtters } from './guardOps.ts';
import { pushDefenseEvent, stepShelterDefense } from './shelterDefense.ts';
import {
  captiveByUid,
  captiveEfficiency,
  harvestShelterProduction,
  stepCaptives,
  stepLightning,
  stepPowerGrid
} from './powerSystem.ts';
import { stepNpcEvents } from './npcEvents.ts';
import {
  DIVING_CONFIG,
  FIRST_RUN_CONFIG,
  TIME_CONFIG,
  evaluateDaylight
} from '../config/timeAndSurvival.ts';
import type {
  BuildingKind,
  FishSpeciesId,
  ItemId,
  ItemStack,
  PlacedBuilding,
  PlayerGear,
  PlayerVitals,
  RaftTile,
  BarricadeSide,
  RaftBarricadeState,
  RaftWallState,
  ShelterState,
  UtilityLinkKind,
  WallKind
} from '../types.ts';
import { POWER_CONFIG } from '../config/power.ts';
import {
  addItemToUnlimitedStacks,
  consumeRequiredItems,
  hasRequiredItems
} from './inventory.ts';

export const SHELTER_PLAYER_RADIUS = 0.32;

function tileKey(gx: number, gz: number): string {
  return `${gx},${gz}`;
}

/**
 * Checks whether a circular footprint centered at (x, z) stays strictly on existing raft deck tiles
 * and clear of placed shelter building trunks.
 */
function packTileKey(gx: number, gz: number): number {
  return (gx + 512) * 1024 + (gz + 512);
}

function buildNumericTileSet(tiles: readonly RaftTile[]): Set<number> {
  const set = new Set<number>();
  for (let i = 0; i < tiles.length; i++) {
    set.add(packTileKey(tiles[i].gx, tiles[i].gz));
  }
  return set;
}

export function isWalkableOnShelterDeck(
  shelter: ShelterState,
  x: number,
  z: number,
  radius = SHELTER_PLAYER_RADIUS,
  ignoreBuildings = false,
  tileSetOverride?: ReadonlySet<number>
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(z) || shelter.tiles.length === 0) return false;
  const tileSet = tileSetOverride ?? buildNumericTileSet(shelter.tiles);
  const invStep = 1 / RAFT_GRID_CONFIG.tileSizeMeters;
  const d = radius * 0.72;

  // Check 9 footprint sample points without allocating arrays or template strings.
  if (
    !tileSet.has(packTileKey(Math.round(x * invStep), Math.round(z * invStep))) ||
    !tileSet.has(packTileKey(Math.round((x + radius) * invStep), Math.round(z * invStep))) ||
    !tileSet.has(packTileKey(Math.round((x - radius) * invStep), Math.round(z * invStep))) ||
    !tileSet.has(packTileKey(Math.round(x * invStep), Math.round((z + radius) * invStep))) ||
    !tileSet.has(packTileKey(Math.round(x * invStep), Math.round((z - radius) * invStep))) ||
    !tileSet.has(packTileKey(Math.round((x + d) * invStep), Math.round((z + d) * invStep))) ||
    !tileSet.has(packTileKey(Math.round((x + d) * invStep), Math.round((z - d) * invStep))) ||
    !tileSet.has(packTileKey(Math.round((x - d) * invStep), Math.round((z + d) * invStep))) ||
    !tileSet.has(packTileKey(Math.round((x - d) * invStep), Math.round((z - d) * invStep)))
  ) {
    return false;
  }

  if (!ignoreBuildings) {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    for (const b of shelter.buildings) {
      const box = getBuildingCollisionBox(b.kind, b.level);
      const center = buildingCenter(b.gx, b.gz, b.kind, step);
      if (circleOverlapsBuildingBox(x, z, radius, center.x, center.z, box)) {
        return false;
      }
    }
    for (const w of shelter.walls ?? []) {
      if (WALL_DEFS[w.kind]?.footprint === 'water_cell') continue;
      const box = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
      if (circleOverlapsBuildingBox(x, z, radius, box.x, box.z, box)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Projects any out-of-bounds or overlapping coordinate back onto the nearest valid shelter deck spot.
 */
export function clampToNearestShelterDeckPos(
  shelter: ShelterState,
  x: number,
  z: number,
  radius = SHELTER_PLAYER_RADIUS
): { x: number; z: number } {
  if (shelter.tiles.length === 0) return { x: 0, z: 0 };
  if (isWalkableOnShelterDeck(shelter, x, z, radius, false)) return { x, z };

  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const halfInner = Math.max(0.1, step * 0.5 - radius - 0.02);

  let bestX = shelter.tiles[0].gx * step;
  let bestZ = shelter.tiles[0].gz * step;
  let bestDistSq = Number.POSITIVE_INFINITY;

  // Pass 1: find closest walkable point strictly avoiding buildings
  for (const t of shelter.tiles) {
    const cx = t.gx * step;
    const cz = t.gz * step;
    const clampedX = Math.max(cx - halfInner, Math.min(cx + halfInner, x));
    const clampedZ = Math.max(cz - halfInner, Math.min(cz + halfInner, z));
    if (isWalkableOnShelterDeck(shelter, clampedX, clampedZ, radius, false)) {
      const dSq = (clampedX - x) ** 2 + (clampedZ - z) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestX = clampedX;
        bestZ = clampedZ;
      }
    }
  }
  if (Number.isFinite(bestDistSq)) return { x: bestX, z: bestZ };

  // Pass 2: sample perimeter around closest unoccupied tile or around building tile
  for (const t of shelter.tiles) {
    const cx = t.gx * step;
    const cz = t.gz * step;
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const sx = cx + Math.cos(ang) * (halfInner * 0.9);
      const sz = cz + Math.sin(ang) * (halfInner * 0.9);
      if (isWalkableOnShelterDeck(shelter, sx, sz, radius, false)) {
        const dSq = (sx - x) ** 2 + (sz - z) ** 2;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestX = sx;
          bestZ = sz;
        }
      }
    }
  }
  if (Number.isFinite(bestDistSq)) return { x: bestX, z: bestZ };

  // Fallback: stay inside tile bounds ignoring buildings (if deck is 100% full)
  for (const t of shelter.tiles) {
    const cx = t.gx * step;
    const cz = t.gz * step;
    const clampedX = Math.max(cx - halfInner, Math.min(cx + halfInner, x));
    const clampedZ = Math.max(cz - halfInner, Math.min(cz + halfInner, z));
    const dSq = (clampedX - x) ** 2 + (clampedZ - z) ** 2;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestX = clampedX;
      bestZ = clampedZ;
    }
  }
  return { x: bestX, z: bestZ };
}

/**
 * Removes residual overlap with facility volumes by pushing along the shallowest axis.
 * Used as a corner-assist during movement so the diver does not snag on building corners.
 */
function pushOutOfFacilities(
  shelter: ShelterState,
  x: number,
  z: number,
  radius: number
): { x: number; z: number } {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  let px = x;
  let pz = z;
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const b of shelter.buildings) {
      const box = getBuildingCollisionBox(b.kind, b.level);
      const { x: bx, z: bz } = buildingCenter(b.gx, b.gz, b.kind, step);
      const ex = box.halfX + radius + 0.02;
      const ez = box.halfZ + radius + 0.02;
      const dx = px - bx;
      const dz = pz - bz;
      if (Math.abs(dx) >= ex || Math.abs(dz) >= ez) continue;
      const penX = ex - Math.abs(dx);
      const penZ = ez - Math.abs(dz);
      if (penX <= penZ) px = bx + (dx >= 0 ? 1 : -1) * ex;
      else pz = bz + (dz >= 0 ? 1 : -1) * ez;
      moved = true;
    }
    for (const w of shelter.walls ?? []) {
      if (WALL_DEFS[w.kind]?.footprint === 'water_cell') continue;
      const box = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
      const ex = box.halfX + radius + 0.02;
      const ez = box.halfZ + radius + 0.02;
      const dx = px - box.x;
      const dz = pz - box.z;
      if (Math.abs(dx) >= ex || Math.abs(dz) >= ez) continue;
      const penX = ex - Math.abs(dx);
      const penZ = ez - Math.abs(dz);
      if (penX <= penZ) px = box.x + (dx >= 0 ? 1 : -1) * ex;
      else pz = box.z + (dz >= 0 ? 1 : -1) * ez;
      moved = true;
    }
    if (!moved) break;
  }
  return { x: px, z: pz };
}

/**
 * Resolves movement on the shelter deck with sub-step collision & smooth edge sliding
 * so the character can never step off the raft into the ocean.
 */
export function resolveShelterDeckMove(
  shelter: ShelterState,
  curX: number,
  curZ: number,
  targetX: number,
  targetZ: number,
  radius = SHELTER_PLAYER_RADIUS
): { x: number; z: number } {
  // Only pull the player back onto the deck when they are genuinely standing off it. A start
  // position that merely overlaps a facility used to be clamped to the nearest free cell,
  // which could move the character a whole tile in a single frame - the visible "teleport"
  // whenever the diver brushed against a wall. Overlap is now resolved by the minimal
  // push-out below, so touching a building only ever nudges the diver by the penetration depth.
  const onDeck = isWalkableOnShelterDeck(shelter, curX, curZ, radius, true);
  const start = onDeck
    ? { x: curX, z: curZ }
    : clampToNearestShelterDeckPos(shelter, curX, curZ, radius);
  let px = start.x;
  let pz = start.z;
  if (onDeck && !isWalkableOnShelterDeck(shelter, px, pz, radius)) {
    const freed = pushOutOfFacilities(shelter, px, pz, radius);
    if (isWalkableOnShelterDeck(shelter, freed.x, freed.z, radius)) {
      px = freed.x;
      pz = freed.z;
    }
  }

  const totalDx = targetX - px;
  const totalDz = targetZ - pz;
  const dist = Math.hypot(totalDx, totalDz);
  if (dist <= 1e-6) return { x: px, z: pz };

  const subSteps = Math.max(1, Math.ceil(dist / 0.1));
  const sx = totalDx / subSteps;
  const sz = totalDz / subSteps;

  for (let i = 0; i < subSteps; i++) {
    if (isWalkableOnShelterDeck(shelter, px + sx, pz + sz, radius)) {
      px += sx;
      pz += sz;
    } else if (Math.abs(sx) > 1e-6 && isWalkableOnShelterDeck(shelter, px + sx, pz, radius)) {
      px += sx;
    } else if (Math.abs(sz) > 1e-6 && isWalkableOnShelterDeck(shelter, px, pz + sz, radius)) {
      pz += sz;
    } else {
      // Corner assist: slide around the nearest facility instead of snagging on its corner.
      const pushed = pushOutOfFacilities(shelter, px + sx, pz + sz, radius);
      if (isWalkableOnShelterDeck(shelter, pushed.x, pushed.z, radius)) {
        px = pushed.x;
        pz = pushed.z;
      } else {
        break;
      }
    }
  }
  return { x: px, z: pz };
}

export function hasTileAt(shelter: ShelterState, gx: number, gz: number): boolean {
  return shelter.tiles.some((t) => t.gx === gx && t.gz === gz);
}

export function getTileAt(shelter: ShelterState, gx: number, gz: number): RaftTile | undefined {
  return shelter.tiles.find((t) => t.gx === gx && t.gz === gz);
}

export function isWithinRaftBounds(gx: number, gz: number): boolean {
  return (
    gx >= RAFT_GRID_CONFIG.minCoord &&
    gx <= RAFT_GRID_CONFIG.maxCoord &&
    gz >= RAFT_GRID_CONFIG.minCoord &&
    gz <= RAFT_GRID_CONFIG.maxCoord
  );
}

/** Checks 4-neighbor adjacency to at least one existing raft tile. */
export function isAdjacentToRaft(shelter: ShelterState, gx: number, gz: number): boolean {
  if (!isWithinRaftBounds(gx, gz) || hasTileAt(shelter, gx, gz)) return false;
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
  ];
  return dirs.some(([dx, dz]) => hasTileAt(shelter, gx + dx, gz + dz));
}

/** A tile is an edge-water tile if at least one of its 4 orthogonal neighbors is open ocean. */
export function isEdgeWaterTile(shelter: ShelterState, gx: number, gz: number): boolean {
  if (!hasTileAt(shelter, gx, gz)) return false;
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
  ];
  return dirs.some(([dx, dz]) => !hasTileAt(shelter, gx + dx, gz + dz));
}

export function calcShelterStorageCapacity(shelter: ShelterState): number {
  let cap = 16;
  for (const b of shelter.buildings) {
    if (b.kind === 'storage_chest') {
      const spec = BUILDINGS.storage_chest.levels[b.level];
      cap += spec.storageBonusSlots ?? 12;
    }
  }
  return cap;
}

export function calcShelterRespawnBonus(shelter: ShelterState): {
  extractionSpeedMult: number;
  turretMitigation: number;
} {
  let maxBeaconLv = 0;
  let turretCount = 0;
  for (const b of shelter.buildings) {
    if (b.kind === 'respawn_beacon') {
      maxBeaconLv = Math.max(maxBeaconLv, b.level);
    } else if (b.kind === 'defense_turret') {
      turretCount += b.level;
    }
  }
  const extractionSpeedMult = 1 + Math.max(0, maxBeaconLv - 1) * 0.2;
  const turretMitigation = Math.min(0.85, turretCount * STORM_CONFIG.turretMitigationPerTurret);
  return { extractionSpeedMult, turretMitigation };
}

export function expandRaftTile(
  shelter: ShelterState,
  gx: number,
  gz: number
): { ok: boolean; reason?: string } {
  if (!isWithinRaftBounds(gx, gz)) return { ok: false, reason: '超出木筏最大扩建边界' };
  if (hasTileAt(shelter, gx, gz)) return { ok: false, reason: '该格已是木筏甲板' };
  if (!isAdjacentToRaft(shelter, gx, gz)) {
    return { ok: false, reason: '只能向已有木筏的四邻海面扩建' };
  }
  if (
    (shelter.walls ?? []).some(
      (w) => WALL_DEFS[w.kind]?.footprint === 'water_cell' && w.gx === gx && w.gz === gz
    )
  ) {
    return { ok: false, reason: '该水面已有水上防御设施，不能铺设甲板' };
  }
  if (!consumeRequiredItems(shelter.storage, RAFT_GRID_CONFIG.expandCost)) {
    return { ok: false, reason: '扩建材料不足（需 浮木板×2、聚酯瓶捆×1）' };
  }
  shelter.tiles.push({
    gx,
    gz,
    tier: 1,
    hp: RAFT_GRID_CONFIG.tileMaxHpLv1,
    maxHp: RAFT_GRID_CONFIG.tileMaxHpLv1
  });
  return { ok: true };
}

export function reinforceRaftTile(
  shelter: ShelterState,
  gx: number,
  gz: number
): { ok: boolean; reason?: string } {
  const tile = getTileAt(shelter, gx, gz);
  if (!tile) return { ok: false, reason: '该位置没有木筏' };
  if (tile.tier >= 3) return { ok: false, reason: '该地块已达最高加固等级' };
  const nextTier = (tile.tier + 1) as 2 | 3;
  const cost = nextTier === 2 ? RAFT_GRID_CONFIG.reinforceCost : RAFT_GRID_CONFIG.reinforceCostLv3;
  if (!consumeRequiredItems(shelter.storage, cost)) {
    return {
      ok: false,
      reason:
        nextTier === 2
          ? '加固材料不足（需 锈蚀合金×2、浮木板×1）'
          : '重装材料不足（需 锈蚀合金×4、聚酯瓶捆×2、铜线圈×1）'
    };
  }
  tile.tier = nextTier;
  tile.maxHp = nextTier === 2 ? RAFT_GRID_CONFIG.tileMaxHpLv2 : RAFT_GRID_CONFIG.tileMaxHpLv3;
  tile.hp = tile.maxHp;
  return { ok: true };
}

export function repairRaftTile(
  shelter: ShelterState,
  gx: number,
  gz: number
): { ok: boolean; reason?: string } {
  const tile = getTileAt(shelter, gx, gz);
  if (!tile) return { ok: false, reason: '该位置没有木筏' };
  if (tile.hp >= tile.maxHp) return { ok: false, reason: '该地块耐久完好' };
  if (!consumeRequiredItems(shelter.storage, RAFT_GRID_CONFIG.repairCost)) {
    return { ok: false, reason: '缺少浮木板修复材料' };
  }
  tile.hp = tile.maxHp;
  return { ok: true };
}

/**
 * Pure placement validation shared by the server, client ghost/highlight preview and tests.
 * `checkCosts: false` lets the UI highlight geometrically valid deck tiles before pricing.
 */
export function validateBuildingPlacement(
  shelter: ShelterState,
  kind: BuildingKind,
  gx: number,
  gz: number,
  opts?: {
    avoidPoints?: ReadonlyArray<{ x: number; z: number; radius?: number }>;
    checkCosts?: boolean;
  }
): { ok: boolean; reason?: string } {
  const def = BUILDINGS[kind];
  if (!def) return { ok: false, reason: '未知建筑类型' };
  const cells = buildingCells(gx, gz, kind);
  for (const cell of cells) {
    if (!hasTileAt(shelter, cell.gx, cell.gz)) {
      return { ok: false, reason: kind === 'camp_core' ? '大本营需要完整的 2×2 甲板' : '请先在此处扩建木筏甲板' };
    }
  }
  const occupied = new Set<string>();
  for (const b of shelter.buildings) {
    for (const cell of buildingCells(b.gx, b.gz, b.kind)) occupied.add(`${cell.gx},${cell.gz}`);
  }
  for (const cell of cells) {
    if (occupied.has(`${cell.gx},${cell.gz}`)) {
      return { ok: false, reason: '该区域已有其他设施' };
    }
    if ((shelter.walls ?? []).some((w) => w.gx === cell.gx && w.gz === cell.gz)) {
      return { ok: false, reason: '该区域已有围墙' };
    }
    if ((shelter.barricades ?? []).some((w) => w.gx === cell.gx && w.gz === cell.gz)) {
      return { ok: false, reason: '该区域已有护板' };
    }
  }
  if (def.requiresEdgeWater && !isEdgeWaterTile(shelter, gx, gz)) {
    return { ok: false, reason: `${def.name}必须建在临海边缘甲板上` };
  }
  const siteProblem = ecologySiteProblem(shelter, kind, gx, gz);
  if (siteProblem) return { ok: false, reason: siteProblem };
  // Solid facility volumes must never interpenetrate or entomb a player.
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const newBox = getBuildingCollisionBox(kind, 1);
  const newCenter = buildingCenter(gx, gz, kind, step);
  for (const other of shelter.buildings) {
    const otherBox = getBuildingCollisionBox(other.kind, other.level);
    const otherCenter = buildingCenter(other.gx, other.gz, other.kind, step);
    if (buildingBoxesOverlap(newCenter.x, newCenter.z, newBox, otherCenter.x, otherCenter.z, otherBox)) {
      return { ok: false, reason: '与相邻设施碰撞体积重叠，请留出一点空隙' };
    }
  }
  for (const p of opts?.avoidPoints ?? []) {
    if (pointIntersectsFacilityBox(p.x, p.z, p.radius ?? SHELTER_PLAYER_RADIUS, newCenter.x, newCenter.z, newBox)) {
      return { ok: false, reason: '有玩家站在该位置，无法建造（会卡进建筑）' };
    }
  }
  if (opts?.checkCosts !== false && !hasRequiredItems(shelter.storage, def.buildCosts)) {
    return { ok: false, reason: `建造 ${def.name} 所需材料不足` };
  }
  return { ok: true };
}

export function isExposedBarricadeSide(shelter: ShelterState, gx: number, gz: number, side: BarricadeSide): boolean {
  if (!hasTileAt(shelter, gx, gz)) return false;
  const v = BARRICADE_SIDE_VECTORS[side];
  return !hasTileAt(shelter, gx + v.dx, gz + v.dz);
}

export function validateBarricadePlacement(
  shelter: ShelterState,
  gx: number,
  gz: number,
  side: BarricadeSide,
  opts?: { checkCosts?: boolean }
): { ok: boolean; reason?: string } {
  if (!hasTileAt(shelter, gx, gz)) return { ok: false, reason: '防护墙必须装在已有甲板边缘' };
  if (!isExposedBarricadeSide(shelter, gx, gz, side)) {
    return { ok: false, reason: '该侧不是临水甲板边缘，无法挂载防护墙' };
  }
  if (shelter.barricades.some((w) => w.gx === gx && w.gz === gz && w.side === side)) {
    return { ok: false, reason: '该边缘已有防护墙' };
  }
  if (buildingOccupiesCell(shelter, gx, gz)) {
    return { ok: false, reason: '该格已有建筑，不能重合挂防护墙' };
  }
  if ((shelter.walls ?? []).some((w) => w.gx === gx && w.gz === gz)) {
    return { ok: false, reason: '该格已有围墙，不能重合挂防护墙' };
  }
  if (opts?.checkCosts !== false && !hasRequiredItems(shelter.storage, BARRICADE_CONFIG.buildCosts)) {
    return { ok: false, reason: `建造 ${BARRICADE_CONFIG.name} 所需材料不足` };
  }
  return { ok: true };
}

export function placeBarricade(
  shelter: ShelterState,
  gx: number,
  gz: number,
  side: BarricadeSide
): { ok: boolean; barricade?: RaftBarricadeState; reason?: string } {
  const check = validateBarricadePlacement(shelter, gx, gz, side, { checkCosts: true });
  if (!check.ok) return { ok: false, reason: check.reason };
  if (!consumeRequiredItems(shelter.storage, BARRICADE_CONFIG.buildCosts)) {
    return { ok: false, reason: `建造 ${BARRICADE_CONFIG.name} 所需材料不足` };
  }
  const created: RaftBarricadeState = {
    uid: `wall_${shelter.nextUid++}`,
    gx,
    gz,
    side,
    hp: BARRICADE_CONFIG.maxHp,
    maxHp: BARRICADE_CONFIG.maxHp
  };
  shelter.barricades.push(created);
  return { ok: true, barricade: created };
}

/* ------------------------------------------------------------------ */
/* 围墙防御系统（Modular defensive walls）                              */
/* ------------------------------------------------------------------ */

/** True when any building footprint (including the camp's 2x2) covers this cell. */
function buildingOccupiesCell(shelter: ShelterState, gx: number, gz: number): boolean {
  return shelter.buildings.some((b) =>
    buildingCells(b.gx, b.gz, b.kind).some((cell) => cell.gx === gx && cell.gz === gz)
  );
}

export function getWallByUid(shelter: ShelterState, uid: string): RaftWallState | undefined {
  return (shelter.walls ?? []).find((w) => w.uid === uid);
}

/**
 * Sides on which a wall of this kind could stand at (gx, gz):
 * deck walls need an exposed ocean edge, floating obstacles need deck contact in that direction.
 */
export function wallPlacementSides(
  shelter: ShelterState,
  kind: WallKind,
  gx: number,
  gz: number
): BarricadeSide[] {
  const def = WALL_DEFS[kind];
  if (!def) return [];
  if (def.footprint === 'water_cell') {
    return BARRICADE_SIDES.filter((side) => {
      const v = WALL_SIDE_VECTORS[side];
      return hasTileAt(shelter, gx + v.dx, gz + v.dz);
    });
  }
  if (!hasTileAt(shelter, gx, gz)) {
    // An empty water cell next to the raft can receive a deck automatically for a solid wall.
    if (!isAdjacentToRaft(shelter, gx, gz)) return [];
    if ((shelter.walls ?? []).some((w) => w.gx === gx && w.gz === gz)) return [];
    return BARRICADE_SIDES.filter((side) => {
      const v = WALL_SIDE_VECTORS[side];
      if (hasTileAt(shelter, gx + v.dx, gz + v.dz)) return false;
      return BARRICADE_SIDES.some((other) => {
        const ov = WALL_SIDE_VECTORS[other];
        return hasTileAt(shelter, gx + ov.dx, gz + ov.dz);
      });
    });
  }
  return BARRICADE_SIDES.filter((side) => isExposedBarricadeSide(shelter, gx, gz, side));
}

/** Solid (non-water-obstacle) walls placed on open water auto-lay one deck plate. */
export function wallNeedsAutoDeck(
  shelter: ShelterState,
  kind: WallKind,
  gx: number,
  gz: number
): boolean {
  return (
    WALL_DEFS[kind]?.footprint !== 'water_cell' &&
    !hasTileAt(shelter, gx, gz) &&
    isAdjacentToRaft(shelter, gx, gz)
  );
}

/** True when the wall solid volume would trap a player standing at one of these points. */
function wallTrapsPlayer(
  kind: WallKind,
  side: BarricadeSide,
  gx: number,
  gz: number,
  points: ReadonlyArray<{ x: number; z: number; radius?: number }>
): boolean {
  if (WALL_DEFS[kind].footprint === 'water_cell') return false;
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const box = wallCollisionCenter(kind, side, gx, gz, step);
  for (const p of points) {
    if (pointIntersectsFacilityBox(p.x, p.z, p.radius ?? SHELTER_PLAYER_RADIUS, box.x, box.z, box)) {
      return true;
    }
  }
  return false;
}

/**
 * Pure wall placement validation shared by the server, the client preview and tests.
 * Floating water obstacles only need open water touching the deck; deck walls need the
 * anchoring cell to be free of facilities and any earlier wall.
 */
export function validateWallPlacement(
  shelter: ShelterState,
  kind: WallKind,
  gx: number,
  gz: number,
  side: BarricadeSide,
  opts?: {
    avoidPoints?: ReadonlyArray<{ x: number; z: number; radius?: number }>;
    checkCosts?: boolean;
  }
): { ok: boolean; reason?: string } {
  if (!isWallKind(kind)) return { ok: false, reason: '未知围墙类型' };
  const def = WALL_DEFS[kind];
  if (!isWithinRaftBounds(gx, gz)) return { ok: false, reason: '超出木筏可建造边界' };

  if (def.footprint === 'water_cell') {
    if (hasTileAt(shelter, gx, gz)) {
      return { ok: false, reason: `${def.name}必须部署在甲板外侧的水面上` };
    }
    const v = WALL_SIDE_VECTORS[side];
    if (!hasTileAt(shelter, gx + v.dx, gz + v.dz)) {
      return { ok: false, reason: `${def.name}必须紧贴甲板外缘的水面部署` };
    }
    if ((shelter.walls ?? []).some((w) => w.gx === gx && w.gz === gz)) {
      return { ok: false, reason: '该水格已有水面障碍' };
    }
    if (opts?.checkCosts !== false && !hasRequiredItems(shelter.storage, def.buildCosts)) {
      return { ok: false, reason: `建造 ${def.name} 所需材料不足` };
    }
    return { ok: true };
  }

  if (!hasTileAt(shelter, gx, gz)) {
    if (!wallNeedsAutoDeck(shelter, kind, gx, gz)) {
      return { ok: false, reason: `${def.name}必须建在木筏甲板或紧邻甲板的水面上` };
    }
    if (side) {
      const v = WALL_SIDE_VECTORS[side];
      if (hasTileAt(shelter, gx + v.dx, gz + v.dz)) {
        return { ok: false, reason: '围墙必须朝向外面的大海，不能朝回甲板' };
      }
    }
    if ((shelter.walls ?? []).some((w) => w.gx === gx && w.gz === gz)) {
      return { ok: false, reason: '该水格已有一座围墙' };
    }
    if (opts?.avoidPoints && wallTrapsPlayer(kind, side, gx, gz, opts.avoidPoints)) {
      return { ok: false, reason: '有玩家站在围墙位置，无法建造（会卡进围墙）' };
    }
    if (
      opts?.checkCosts !== false &&
      !hasRequiredItems(shelter.storage, mergeItemCosts(def.buildCosts, RAFT_GRID_CONFIG.expandCost))
    ) {
      return { ok: false, reason: `自动铺板 + ${def.name} 所需材料不足` };
    }
    return { ok: true };
  }
  if (!isExposedBarricadeSide(shelter, gx, gz, side)) {
    return { ok: false, reason: '该侧不是临水甲板边缘，围墙必须朝向外面的大海' };
  }
  if (buildingOccupiesCell(shelter, gx, gz)) {
    return { ok: false, reason: '该格被大本营或其他建筑占用，不能建围墙' };
  }
  if ((shelter.walls ?? []).some((w) => w.gx === gx && w.gz === gz)) {
    return { ok: false, reason: '该甲板格已有一座围墙' };
  }
  if ((shelter.barricades ?? []).some((w) => w.gx === gx && w.gz === gz)) {
    return { ok: false, reason: '该甲板格已有防护墙，不能重合建围墙' };
  }
  if (opts?.avoidPoints && wallTrapsPlayer(kind, side, gx, gz, opts.avoidPoints)) {
    return { ok: false, reason: '有玩家站在围墙位置，无法建造（会卡进围墙）' };
  }
  if (opts?.checkCosts !== false && !hasRequiredItems(shelter.storage, def.buildCosts)) {
    return { ok: false, reason: `建造 ${def.name} 所需材料不足` };
  }
  return { ok: true };
}

function mergeItemCosts(a: readonly ItemStack[], b: readonly ItemStack[]): ItemStack[] {
  const map = new Map<ItemId, number>();
  for (const s of a) map.set(s.itemId, (map.get(s.itemId) ?? 0) + s.qty);
  for (const s of b) map.set(s.itemId, (map.get(s.itemId) ?? 0) + s.qty);
  return Array.from(map, ([itemId, qty]) => ({ itemId, qty }));
}

export function placeWall(
  shelter: ShelterState,
  kind: WallKind,
  gx: number,
  gz: number,
  side: BarricadeSide,
  opts?: { avoidPoints?: ReadonlyArray<{ x: number; z: number; radius?: number }> }
): { ok: boolean; wall?: RaftWallState; reason?: string } {
  const check = validateWallPlacement(shelter, kind, gx, gz, side, {
    checkCosts: true,
    avoidPoints: opts?.avoidPoints
  });
  if (!check.ok) return { ok: false, reason: check.reason };
  const def = WALL_DEFS[kind];
  const autoDeck = wallNeedsAutoDeck(shelter, kind, gx, gz);
  const totalCosts = autoDeck
    ? mergeItemCosts(def.buildCosts, RAFT_GRID_CONFIG.expandCost)
    : def.buildCosts;
  if (!consumeRequiredItems(shelter.storage, totalCosts)) {
    return { ok: false, reason: autoDeck ? `自动铺板 + ${def.name} 所需材料不足` : `建造 ${def.name} 所需材料不足` };
  }
  if (autoDeck) {
    shelter.tiles.push({
      gx,
      gz,
      tier: 1,
      hp: RAFT_GRID_CONFIG.tileMaxHpLv1,
      maxHp: RAFT_GRID_CONFIG.tileMaxHpLv1
    });
  }
  const spec = getWallSpec(kind, 1);
  const created: RaftWallState = {
    uid: `w_${shelter.nextUid++}`,
    kind,
    gx,
    gz,
    side,
    level: 1,
    hp: spec.maxHp,
    maxHp: spec.maxHp
  };
  if (!Array.isArray(shelter.walls)) shelter.walls = [];
  shelter.walls.push(created);
  return { ok: true, wall: created };
}

export function upgradeWall(
  shelter: ShelterState,
  uid: string
): { ok: boolean; wall?: RaftWallState; reason?: string } {
  const wall = getWallByUid(shelter, uid);
  if (!wall) return { ok: false, reason: '未找到该围墙' };
  if (wall.level >= 3) return { ok: false, reason: '围墙已升至最高 Lv3' };
  const nextLv = (wall.level + 1) as 2 | 3;
  const def = WALL_DEFS[wall.kind];
  const spec = getWallSpec(wall.kind, nextLv);
  if (!consumeRequiredItems(shelter.storage, spec.upgradeCosts)) {
    return { ok: false, reason: `升级 ${def.name} Lv${nextLv} 材料不足` };
  }
  wall.level = nextLv;
  wall.maxHp = spec.maxHp;
  wall.hp = spec.maxHp;
  delete wall.broken;
  delete wall.restSec;
  return { ok: true, wall };
}

export function repairWall(
  shelter: ShelterState,
  uid: string
): { ok: boolean; wall?: RaftWallState; reason?: string } {
  const wall = getWallByUid(shelter, uid);
  if (!wall) return { ok: false, reason: '未找到该围墙' };
  if (wall.hp >= wall.maxHp) return { ok: false, reason: '围墙耐久完好' };
  const def = WALL_DEFS[wall.kind];
  if (def.living) return { ok: false, reason: `${def.name}会自己长回来，不用修` };
  if (!consumeRequiredItems(shelter.storage, def.repairCost)) {
    return { ok: false, reason: `修补 ${def.name} 材料不足` };
  }
  wall.hp = wall.maxHp;
  return { ok: true, wall };
}

export function demolishWall(
  shelter: ShelterState,
  uid: string
): { ok: boolean; reason?: string; refund?: ItemStack[] } {
  const idx = (shelter.walls ?? []).findIndex((w) => w.uid === uid);
  if (idx < 0) return { ok: false, reason: '未找到该围墙' };
  const wall = shelter.walls[idx];
  const def = WALL_DEFS[wall.kind];
  const refund: ItemStack[] = [];
  const refundQty = (qty: number): number => (qty > 0 ? Math.max(1, Math.floor(qty * 0.9)) : 0);
  for (const c of def.buildCosts) {
    const qty = refundQty(c.qty);
    if (qty > 0) {
      addItemToUnlimitedStacks(shelter.storage, c.itemId, qty);
      refund.push({ itemId: c.itemId, qty });
    }
  }
  for (let lv = 2 as 2 | 3; lv <= wall.level; lv = (lv + 1) as 2 | 3) {
    for (const c of def.levels[lv].upgradeCosts) {
      const qty = refundQty(c.qty);
      if (qty > 0) {
        addItemToUnlimitedStacks(shelter.storage, c.itemId, qty);
        const existing = refund.find((r) => r.itemId === c.itemId);
        if (existing) existing.qty += qty;
        else refund.push({ itemId: c.itemId, qty });
      }
    }
  }
  shelter.walls.splice(idx, 1);
  return { ok: true, refund };
}

/** Walls whose solid volume protects this deck tile (used by storm wear and durability UI). */
export function wallsCoveringTile(shelter: ShelterState, gx: number, gz: number): RaftWallState[] {
  const out: RaftWallState[] = [];
  for (const w of shelter.walls ?? []) {
    if (w.gx === gx && w.gz === gz) out.push(w);
    else if (WALL_DEFS[w.kind]?.footprint === 'water_cell') {
      const v = WALL_SIDE_VECTORS[w.side];
      if (w.gx + v.dx === gx && w.gz + v.dz === gz) out.push(w);
    }
  }
  return out;
}

const LAMP_REFUSED = '这种水母灯还不能建造';

/** Variety a new building starts with: undefined for anything but a lamp, null for one not on offer. */
function lampVarietyFor(kind: BuildingKind, wanted: LampVariety | undefined): LampVariety | null | undefined {
  if (kind !== 'jellyfish_lamp') return undefined;
  if (wanted === undefined) return DEFAULT_LAMP_VARIETY;
  return isOpenLampVariety(wanted) ? wanted : null;
}

/** Swaps the creature inside a lamp. Free, because every variety costs the same and does nothing. */
export function setLampVariety(
  shelter: ShelterState,
  uid: string,
  variety: LampVariety | undefined
): { ok: boolean; building?: PlacedBuilding; reason?: string } {
  const b = shelter.buildings.find((it) => it.uid === uid);
  if (!b || b.hp <= 0 || b.kind !== 'jellyfish_lamp') return { ok: false, reason: '未找到水母灯' };
  if (!isOpenLampVariety(variety)) return { ok: false, reason: LAMP_REFUSED };
  if (b.lampVariety === variety) return { ok: false, reason: '已经是这种水母灯了' };
  b.lampVariety = variety;
  return { ok: true, building: b };
}

export function placeBuilding(
  shelter: ShelterState,
  kind: BuildingKind,
  gx: number,
  gz: number,
  opts?: {
    avoidPoints?: ReadonlyArray<{ x: number; z: number; radius?: number }>;
    lampVariety?: LampVariety;
  }
): { ok: boolean; building?: PlacedBuilding; reason?: string } {
  const lampVariety = lampVarietyFor(kind, opts?.lampVariety);
  if (lampVariety === null) return { ok: false, reason: LAMP_REFUSED };
  const validation = validateBuildingPlacement(shelter, kind, gx, gz, {
    avoidPoints: opts?.avoidPoints,
    checkCosts: true
  });
  if (!validation.ok) return { ok: false, reason: validation.reason };
  const def = BUILDINGS[kind];
  if (!consumeRequiredItems(shelter.storage, def.buildCosts)) {
    return { ok: false, reason: `建造 ${def.name} 所需材料不足` };
  }

  const maxHp = def.levels[1].maxHp;
  const created: PlacedBuilding = {
    uid: `b_${shelter.nextUid++}`,
    kind,
    gx,
    gz,
    level: 1,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: maxHp,
    maxHp,
    // The first water purifier must be explicitly started by the player (P1-4).
    runState: kind === 'water_purifier' ? 'OFF' : undefined,
    lampVariety
  };
  shelter.buildings.push(created);
  return { ok: true, building: created };
}

export function startBuildingConstruction(
  shelter: ShelterState,
  kind: BuildingKind,
  gx: number,
  gz: number,
  builderUid: string | null,
  opts?: { lampVariety?: LampVariety }
): { ok: boolean; building?: PlacedBuilding; reason?: string } {
  const lampVariety = lampVarietyFor(kind, opts?.lampVariety);
  if (lampVariety === null) return { ok: false, reason: LAMP_REFUSED };
  const builder = builderUid ? captiveByUid(shelter, builderUid) : undefined;
  if (builderUid && !builder) return { ok: false, reason: '未找到建造俘虏' };
  if (builder?.workKind) return { ok: false, reason: '该俘虏正在做其他工作' };
  const validation = validateBuildingPlacement(shelter, kind, gx, gz, { checkCosts: true });
  if (!validation.ok) return { ok: false, reason: validation.reason };
  const def = BUILDINGS[kind];
  if (!consumeRequiredItems(shelter.storage, def.buildCosts)) {
    return { ok: false, reason: `建造 ${def.name} 所需材料不足` };
  }
  const costQty = def.buildCosts.reduce((n, c) => n + c.qty, 0);
  const eff = builder ? Math.max(0.35, captiveEfficiency(builder, 'construction')) : 1;
  // Player builds are shorter; captive construction scales with materials and specialty.
  const totalSec = ((CAPTIVE_CONFIG.buildBaseSec + costQty * CAPTIVE_CONFIG.buildCostSec) / eff) *
    (builder ? 1 : 0.55);
  const maxHp = def.levels[1].maxHp;
  const created: PlacedBuilding = {
    uid: `b_${shelter.nextUid++}`,
    kind,
    gx,
    gz,
    level: 1,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: maxHp,
    maxHp,
    runState: kind === 'water_purifier' ? 'OFF' : undefined,
    constructionSec: totalSec,
    constructionTotalSec: totalSec,
    builderCaptiveUid: builder?.uid ?? null,
    lampVariety
  };
  shelter.buildings.push(created);
  if (builder) {
    builder.assignmentUid = created.uid;
    builder.workKind = 'construction';
  }
  return { ok: true, building: created };
}

export function stepConstructionSites(shelter: ShelterState, dt: number): void {
  for (const b of shelter.buildings) {
    if ((b.constructionSec ?? 0) <= 0) continue;
    const builder = b.builderCaptiveUid ? captiveByUid(shelter, b.builderCaptiveUid) : undefined;
    const speed = builder ? Math.max(0.4, captiveEfficiency(builder, 'construction')) : 1.0;
    b.constructionSec = Math.max(0, (b.constructionSec ?? 0) - dt * speed);
    if ((b.constructionSec ?? 0) > 0) continue;
    b.constructionSec = 0;
    b.constructionTotalSec = 0;
    if (builder) {
      builder.assignmentUid = null;
      builder.workKind = null;
      builder.stamina = Math.max(0, (builder.stamina ?? 70) - 12);
    }
    b.builderCaptiveUid = null;
  }
}


export function upgradeBuilding(
  shelter: ShelterState,
  uid: string
): { ok: boolean; building?: PlacedBuilding; reason?: string } {
  const b = shelter.buildings.find((it) => it.uid === uid);
  if (!b) return { ok: false, reason: '未找到指定建筑' };
  const nextLv = nextBuildingLevel(b.kind, b.level);
  if (!nextLv) {
    return { ok: false, reason: b.level >= 3 ? '建筑已升至最高 Lv3' : `${BUILDINGS[b.kind].name}没有等级可升` };
  }
  const def = BUILDINGS[b.kind];
  const spec = def.levels[nextLv];
  // Upgrades always succeed once materials are paid; players are pushed out of the new
  // footprint by the core afterwards. Never block progression on cosmetic neighbours.
  if (!consumeRequiredItems(shelter.storage, spec.upgradeCosts)) {
    return { ok: false, reason: `升级 ${def.name} Lv${nextLv} 材料不足` };
  }
  b.level = nextLv;
  b.maxHp = spec.maxHp;
  b.hp = spec.maxHp;
  return { ok: true, building: b };
}

/** Relocates an existing completed building to another valid deck coordinate for free. */
export function relocateBuilding(
  shelter: ShelterState,
  uid: string,
  targetGx: number,
  targetGz: number,
  occupiedPoints?: ReadonlyArray<{ x: number; z: number; radius?: number }>
): { ok: boolean; building?: PlacedBuilding; reason?: string } {
  const b = shelter.buildings.find((it) => it.uid === uid);
  if (!b || b.hp <= 0) return { ok: false, reason: '未找到可搬迁的建筑' };
  if ((b.constructionSec ?? 0) > 0) return { ok: false, reason: '建造中的设施暂不能搬迁' };
  if (targetGx === b.gx && targetGz === b.gz) return { ok: false, reason: '设施已经在目标位置' };

  const def = BUILDINGS[b.kind];
  const cells = buildingCells(targetGx, targetGz, b.kind);
  for (const cell of cells) {
    if (!hasTileAt(shelter, cell.gx, cell.gz)) {
      return {
        ok: false,
        reason: b.kind === 'camp_core' ? '大本营搬迁需要完整的 2×2 甲板' : '目标位置没有木筏甲板'
      };
    }
  }

  const occupied = new Set<string>();
  for (const other of shelter.buildings) {
    if (other.uid === b.uid) continue;
    for (const cell of buildingCells(other.gx, other.gz, other.kind)) occupied.add(`${cell.gx},${cell.gz}`);
  }
  for (const cell of cells) {
    if (occupied.has(`${cell.gx},${cell.gz}`)) {
      return { ok: false, reason: '目标区域已有其他设施' };
    }
    if ((shelter.walls ?? []).some((w) => w.gx === cell.gx && w.gz === cell.gz)) {
      return { ok: false, reason: '目标区域已有围墙' };
    }
    if ((shelter.barricades ?? []).some((w) => w.gx === cell.gx && w.gz === cell.gz)) {
      return { ok: false, reason: '目标区域已有护板' };
    }
  }
  if (def.requiresEdgeWater && !isEdgeWaterTile(shelter, targetGx, targetGz)) {
    return { ok: false, reason: `${def.name}必须摆放在临海边缘甲板上` };
  }
  const siteProblem = ecologySiteProblem(shelter, b.kind, targetGx, targetGz, { moving: true });
  if (siteProblem) return { ok: false, reason: siteProblem };

  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const newBox = getBuildingCollisionBox(b.kind, b.level);
  const newCenter = buildingCenter(targetGx, targetGz, b.kind, step);
  for (const other of shelter.buildings) {
    if (other.uid === b.uid) continue;
    const otherBox = getBuildingCollisionBox(other.kind, other.level);
    const otherCenter = buildingCenter(other.gx, other.gz, other.kind, step);
    if (buildingBoxesOverlap(newCenter.x, newCenter.z, newBox, otherCenter.x, otherCenter.z, otherBox)) {
      return { ok: false, reason: '与相邻设施碰撞体积重叠，请留出一点空隙' };
    }
  }
  for (const p of occupiedPoints ?? []) {
    if (pointIntersectsFacilityBox(p.x, p.z, p.radius ?? SHELTER_PLAYER_RADIUS, newCenter.x, newCenter.z, newBox)) {
      return { ok: false, reason: '有船员站在目标位置，请先让开再搬迁' };
    }
  }

  b.gx = targetGx;
  b.gz = targetGz;
  return { ok: true, building: b };
}

export function demolishBuilding(
  shelter: ShelterState,
  uid: string
): { ok: boolean; reason?: string } {
  const idx = shelter.buildings.findIndex((it) => it.uid === uid);
  if (idx < 0) return { ok: false, reason: '未找到建筑' };
  const b = shelter.buildings[idx];
  const def = BUILDINGS[b.kind];
  // Demolition returns 90% of the invested build + upgrade materials (whole items, at least 1).
  const refundQty = (qty: number): number => (qty > 0 ? Math.max(1, Math.floor(qty * 0.9)) : 0);
  for (const c of def.buildCosts) {
    const qty = refundQty(c.qty);
    if (qty > 0) addItemToUnlimitedStacks(shelter.storage, c.itemId, qty);
  }
  for (let lv = 2 as 2 | 3; lv <= b.level; lv = (lv + 1) as 2 | 3) {
    for (const c of def.levels[lv].upgradeCosts) {
      const qty = refundQty(c.qty);
      if (qty > 0) addItemToUnlimitedStacks(shelter.storage, c.itemId, qty);
    }
  }
  shelter.buildings.splice(idx, 1);
  if (Array.isArray(shelter.links)) {
    shelter.links = shelter.links.filter((l) => l.fromUid !== uid && l.toUid !== uid);
  }
  return { ok: true };
}

export interface BuildingUtilityPorts {
  powerSource: boolean;
  powerConsumer: boolean;
  waterSource: boolean;
  waterConsumer: boolean;
}

const POWER_SOURCES = new Set<BuildingKind>([
  'pedal_generator',
  'eel_generator',
  'lightning_rod',
  'camp_core'
]);
const POWER_CONSUMERS = new Set<BuildingKind>([
  'defense_turret',
  'sea_purifier',
  'water_purifier',
  'wok_radar',
  'respawn_beacon',
  'megaphone',
  'puffer_oxygen',
  'gear_bench',
  'crop_planter',
  'fish_farm'
]);
const WATER_SOURCES = new Set<BuildingKind>(['water_purifier', 'sea_purifier']);
const WATER_CONSUMERS = new Set<BuildingKind>([
  'crop_planter',
  'salt_rack',
  'fish_farm',
  'golden_toilet',
  'camp_core',
  'dormitory'
]);

export const MAX_UTILITY_LINKS_PER_PORT = 4;

export function getBuildingUtilityPorts(kind: BuildingKind): BuildingUtilityPorts {
  return {
    powerSource: POWER_SOURCES.has(kind),
    powerConsumer: POWER_CONSUMERS.has(kind),
    waterSource: WATER_SOURCES.has(kind),
    waterConsumer: WATER_CONSUMERS.has(kind)
  };
}

export function canLinkBuildings(
  shelter: ShelterState,
  uidA: string,
  uidB: string,
  preferredKind?: UtilityLinkKind
): { ok: boolean; kind?: UtilityLinkKind; fromUid?: string; toUid?: string; reason?: string } {
  if (!uidA || !uidB || uidA === uidB) {
    return { ok: false, reason: '请选择两个不同的设施端口' };
  }
  const a = shelter.buildings.find((b) => b.uid === uidA && b.hp > 0);
  const b = shelter.buildings.find((it) => it.uid === uidB && it.hp > 0);
  if (!a || !b) return { ok: false, reason: '设施不存在或已损坏' };
  const pa = getBuildingUtilityPorts(a.kind);
  const pb = getBuildingUtilityPorts(b.kind);

  const tryPower = (): { fromUid: string; toUid: string } | null => {
    if (pa.powerSource && pb.powerConsumer) return { fromUid: a.uid, toUid: b.uid };
    if (pb.powerSource && pa.powerConsumer) return { fromUid: b.uid, toUid: a.uid };
    return null;
  };
  const tryWater = (): { fromUid: string; toUid: string } | null => {
    if (pa.waterSource && pb.waterConsumer) return { fromUid: a.uid, toUid: b.uid };
    if (pb.waterSource && pa.waterConsumer) return { fromUid: b.uid, toUid: a.uid };
    return null;
  };

  if (preferredKind === 'power') {
    const p = tryPower();
    if (p) return { ok: true, kind: 'power', ...p };
  } else if (preferredKind === 'water') {
    const w = tryWater();
    if (w) return { ok: true, kind: 'water', ...w };
  }
  const powerPair = tryPower();
  if (powerPair) return { ok: true, kind: 'power', ...powerPair };
  const waterPair = tryWater();
  if (waterPair) return { ok: true, kind: 'water', ...waterPair };
  return { ok: false, reason: '端口不匹配（需要供电↔用电，或净化器↔用水设施）' };
}

export function toggleFacilityLink(
  shelter: ShelterState,
  uidA: string,
  uidB: string,
  preferredKind?: UtilityLinkKind
): { ok: boolean; action?: 'connected' | 'disconnected'; kind?: UtilityLinkKind; reason?: string } {
  const check = canLinkBuildings(shelter, uidA, uidB, preferredKind);
  if (!check.ok || !check.kind || !check.fromUid || !check.toUid) {
    return { ok: false, reason: check.reason };
  }
  if (!Array.isArray(shelter.links)) shelter.links = [];
  const existingIdx = shelter.links.findIndex(
    (l) =>
      l.kind === check.kind &&
      ((l.fromUid === check.fromUid && l.toUid === check.toUid) ||
        (l.fromUid === check.toUid && l.toUid === check.fromUid))
  );
  if (existingIdx >= 0) {
    shelter.links.splice(existingIdx, 1);
    return { ok: true, action: 'disconnected', kind: check.kind };
  }
  const sourceLinks = shelter.links.filter(
    (l) => l.kind === check.kind && l.fromUid === check.fromUid
  ).length;
  if (sourceLinks >= MAX_UTILITY_LINKS_PER_PORT) {
    return {
      ok: false,
      reason: `该${check.kind === 'power' ? '电源' : '水源'}端口最多连接 ${MAX_UTILITY_LINKS_PER_PORT} 台设备`
    };
  }
  shelter.links.push({
    id: `link_${shelter.nextUid++}`,
    kind: check.kind,
    fromUid: check.fromUid,
    toUid: check.toUid
  });
  return { ok: true, action: 'connected', kind: check.kind };
}

export function getFacilityLinkBonuses(
  shelter: ShelterState,
  uid: string
): { powered: boolean; watered: boolean } {
  const links = shelter.links ?? [];
  let powered = false;
  let watered = false;
  for (const l of links) {
    if (l.fromUid !== uid && l.toUid !== uid) continue;
    const otherUid = l.fromUid === uid ? l.toUid : l.fromUid;
    const other = shelter.buildings.find(
      (it) => it.uid === otherUid && it.hp > 0 && (it.constructionSec ?? 0) <= 0
    );
    if (!other) continue;
    if (l.kind === 'power') powered = true;
    else if (l.kind === 'water') watered = true;
  }
  return { powered, watered };
}

export interface ShelterProductionPickup {
  buildingUid: string;
  buildingKind: BuildingKind;
  itemId: ItemStack['itemId'];
  qty: number;
  /** Set for fish-farm harvests so the HUD can show the species/mutation. */
  fishSpecies?: FishSpeciesId;
  fishMutation?: 'oxygen' | 'golden' | 'storm' | null;
}

/** Starts a machine (only the water purifier has a manual start state in this milestone). */
export function startBuilding(
  shelter: ShelterState,
  uid: string
): { ok: boolean; reason?: string } {
  const b = shelter.buildings.find((it) => it.uid === uid);
  if (!b) return { ok: false, reason: '未找到指定设施' };
  if (b.kind !== 'water_purifier') return { ok: false, reason: '该设施无需启动' };
  if (b.runState === 'RUNNING' || b.runState === 'OUTPUT_FULL') {
    return { ok: false, reason: '净水器已经在运行中' };
  }
  b.runState = 'RUNNING';
  return { ok: true };
}

/** Stops a machine without destroying it (progress is kept, can be restarted). */
export function stopBuilding(
  shelter: ShelterState,
  uid: string
): { ok: boolean; reason?: string } {
  const b = shelter.buildings.find((it) => it.uid === uid);
  if (!b) return { ok: false, reason: '未找到指定设施' };
  if (b.kind !== 'water_purifier') return { ok: false, reason: '该设施无需停止' };
  if (b.runState === 'OFF') return { ok: false, reason: '净水器已经停止' };
  b.runState = 'OFF';
  return { ok: true };
}

/** Harvests every building with stored output, reporting which building produced what. */
export function collectShelterProductionDetailed(
  shelter: ShelterState,
  rng: () => number = Math.random,
  opts?: { excludeKinds?: readonly BuildingKind[] }
): ShelterProductionPickup[] {
  const adjacency = computeAdjacency(shelter.buildings);
  return harvestShelterProduction(shelter, adjacency, rng, opts);
}

export function collectAllShelterProduction(shelter: ShelterState): ItemStack[] {
  const merged: ItemStack[] = [];
  for (const pick of collectShelterProductionDetailed(shelter)) {
    const existing = merged.find((s) => s.itemId === pick.itemId);
    if (existing) existing.qty += pick.qty;
    else merged.push({ itemId: pick.itemId, qty: pick.qty });
  }
  return merged;
}

/** Steps shelter daylight cycle, storm warnings/wear on outer raft tiles, and facility production. */
export function stepShelterTick(
  shelter: ShelterState,
  dt: number,
  opts?: { defense?: boolean; rng?: () => number }
): void {
  shelter.worldTimeSec += dt * TIME_CONFIG.gameSecondsPerRealSecond;
  const daylight = evaluateDaylight(shelter.worldTimeSec);
  const adjacency = computeAdjacency(shelter.buildings);

  // Weather cycle in shelter
  shelter.weatherTimerSec -= dt;
  if (shelter.weatherTimerSec <= 0) {
    if (shelter.weatherPhase === 'CLEAR') {
      shelter.weatherPhase = 'STORM_WARNING';
      shelter.weatherTimerSec = STORM_CONFIG.shelterWarningDurationSec;
    } else if (shelter.weatherPhase === 'STORM_WARNING') {
      shelter.weatherPhase = 'STORM_ACTIVE';
      shelter.weatherTimerSec = STORM_CONFIG.shelterActiveDurationSec;
    } else {
      shelter.weatherPhase = 'CLEAR';
      shelter.weatherTimerSec = STORM_CONFIG.shelterClearDurationSec;
    }
  }

  // Storm wear on unreinforced edge tiles (mitigated by defense turrets and covered by walls)
  if (shelter.weatherPhase === 'STORM_ACTIVE') {
    const { turretMitigation } = calcShelterRespawnBonus(shelter);
    const tileSet = new Set(shelter.tiles.map((t) => tileKey(t.gx, t.gz)));
    for (const tile of shelter.tiles) {
      const isEdge =
        !tileSet.has(tileKey(tile.gx + 1, tile.gz)) ||
        !tileSet.has(tileKey(tile.gx - 1, tile.gz)) ||
        !tileSet.has(tileKey(tile.gx, tile.gz + 1)) ||
        !tileSet.has(tileKey(tile.gx, tile.gz - 1));
      if (!isEdge) continue;
      const tierMult = tile.tier >= 3 ? 0.15 : tile.tier === 2 ? 0.35 : 1.0;
      // Solid walls break the swell before it reaches the planks; a floating boom cushions it.
      const covering = wallsCoveringTile(shelter, tile.gx, tile.gz).filter(wallStands);
      const wallMult = covering.some((w) => WALL_DEFS[w.kind]?.footprint !== 'water_cell')
        ? 0.35
        : covering.length > 0
          ? 0.62
          : 1;
      const dmg =
        STORM_CONFIG.shelterOuterTileDamagePerSec *
        tierMult *
        wallMult *
        (1 - turretMitigation) *
        dt;
      // Storm wear alone never breaks a plate, but it must not mend a badly damaged one either.
      if (tile.hp > 15) tile.hp = Math.max(15, tile.hp - dmg);
    }
  }

  // Automatic production across water_purifier, fishing_net, crop_planter, salt_rack.
  // The water purifier only produces while it is RUNNING (first-run machine ritual, P1-4).
  for (const b of shelter.buildings) {
    const def = BUILDINGS[b.kind];
    const spec = def.levels[b.level];
    if (!def.producesItemId || !spec.productionIntervalSec || !spec.outputQty) continue;
    if ((b.constructionSec ?? 0) > 0) continue;

    if (b.kind === 'water_purifier') {
      if (b.runState === 'OUTPUT_FULL') continue;
      if (b.runState !== 'RUNNING') continue;
      if ((b.frozenSec ?? 0) > 0) continue;
    }
    const ecology = isEcologyKind(b.kind);
    if (ecology && ecologyHalt(shelter, b, adjacency)) continue;

    let rateMult = def.daylightBoost ? 0.6 + daylight * 0.85 : 1.0;
    // Camp tier is a global production buff for every facility.
    rateMult *= 1 + Math.max(0, (shelter.progression?.campLevel ?? 1) - 1) * 0.08;
    if (b.kind === 'crop_planter') rateMult *= adjacency.cropGrowthMult.get(b.uid) ?? 1;
    if (b.kind === 'salt_rack') rateMult *= adjacency.saltSpeedMult.get(b.uid) ?? 1;
    if (b.kind === 'fish_farm') rateMult *= adjacency.fishGrowthMult.get(b.uid) ?? 1;
    rateMult *= adjacency.waterSpeedMult.get(b.uid) ?? 1;
    if (b.kind === 'water_purifier') {
      const worker = (shelter.captives ?? []).find(
        (c) => c.assignmentUid === b.uid && c.workKind === 'water_purifier'
      );
      if (worker) rateMult *= 1 + 0.6 * captiveEfficiency(worker);
    }
    const stormWaterBoost =
      (b.kind === 'water_purifier' || b.kind === 'sea_purifier') &&
      shelter.weatherPhase === 'STORM_ACTIVE'
        ? 1.5
        : 1.0;
    const linkBonus = getFacilityLinkBonuses(shelter, b.uid);
    const wireMult =
      (linkBonus.powered && (b.kind === 'sea_purifier' || b.kind === 'water_purifier' || b.kind === 'crop_planter' || b.kind === 'fish_farm')
        ? 1.45
        : 1.0) *
      (linkBonus.watered && (b.kind === 'crop_planter' || b.kind === 'fish_farm' || b.kind === 'salt_rack')
        ? 1.3
        : 1.0);
    b.progressSec += dt * rateMult * stormWaterBoost * wireMult;

    if (b.progressSec >= spec.productionIntervalSec) {
      b.progressSec -= spec.productionIntervalSec;
      if (ecology) storeEcologyRound(b, opts?.rng ?? Math.random);
      else b.readyQty = Math.min(10, b.readyQty + spec.outputQty);
      if (b.kind === 'water_purifier' && b.readyQty >= FIRST_RUN_CONFIG.purifierMaxStored) {
        b.runState = 'OUTPUT_FULL';
      }
    }
  }

  // Grid charging + the 150% overload switch; captive hunger/morale and workstation cleanup.
  stepPowerGrid(shelter, dt, adjacency);
  stepCaptives(shelter, dt, adjacency);
  stepConstructionSites(shelter, dt);
  stepOtters(shelter, dt);
  if (growCoral(shelter, dt).length > 0 && shelter.defense) {
    pushDefenseEvent(shelter.defense, 'info', '🪸 珊瑚防波堤长回来了，又能挡浪了。');
  }
  // First-run calm: no random storm bolts until the crew has cleared at least one raid.
  // Boss/fish lightning still works, but the early base won't be sniped from the sky.
  if (shelter.totalRaidsCompleted > 0) {
    stepLightning(shelter, shelter.weatherPhase, dt);
  } else if (shelter.power) {
    shelter.power.nextLightningSec = Math.max(
      shelter.power.nextLightningSec,
      POWER_CONFIG.lightningIntervalSec * 1.5
    );
  }
  stepNpcEvents(shelter, dt);

  // Post-apocalyptic tower-defense waves run only while the base is attended (core gates this).
  if (opts?.defense) stepShelterDefense(shelter, dt);
}

export function craftAtBench(
  shelter: ShelterState,
  recipeId: string
): { ok: boolean; reason?: string; output?: ItemStack } {
  const recipe = CRAFT_RECIPES.find((r) => r.id === recipeId);
  if (!recipe) return { ok: false, reason: '未知配方' };
  if (!hasRequiredItems(shelter.storage, recipe.inputs)) {
    return { ok: false, reason: '仓库材料不足' };
  }
  consumeRequiredItems(shelter.storage, recipe.inputs);
  addItemToUnlimitedStacks(shelter.storage, recipe.output.itemId, recipe.output.qty);
  return { ok: true, output: { ...recipe.output } };
}

export function upgradeGearAtBench(
  shelter: ShelterState,
  gear: PlayerGear,
  vitals: PlayerVitals,
  recipeKey: string,
  opts?: { hookLv2Unlocked?: boolean }
): { ok: boolean; reason?: string } {
  const [kind, lvStr] = recipeKey.split(':');
  const targetLv = Number(lvStr);
  const recipe = GEAR_UPGRADE_RECIPES.find(
    (r) => r.kind === kind && r.targetLevel === targetLv
  );
  if (!recipe) return { ok: false, reason: '未知装备升级项' };

  // First-water milestone unlocks the Hook Lv.2 upgrade entry (P1-6).
  if (recipe.kind === 'hook' && recipe.targetLevel === 2 && !opts?.hookLv2Unlocked) {
    return { ok: false, reason: '需要先让净水器产出并收取一份淡水，才能解锁钩爪 Lv.2 整备' };
  }

  const currentLv =
    recipe.kind === 'hook'
      ? gear.hookLevel
      : recipe.kind === 'oxygen'
        ? gear.oxygenLevel
        : recipe.kind === 'weapon'
          ? gear.weaponLevel
          : recipe.kind === 'boat'
            ? (gear.boatLevel ?? 1)
            : Math.max(1, gear.securePodSlots);

  if (currentLv >= recipe.targetLevel) {
    return { ok: false, reason: '该装备已达到或超过此等级' };
  }
  if (recipe.kind !== 'securePod' && recipe.targetLevel > currentLv + 1) {
    return { ok: false, reason: `请先升级到 Lv${recipe.targetLevel - 1}` };
  }
  if (!consumeRequiredItems(shelter.storage, recipe.costs)) {
    return { ok: false, reason: `升级 ${recipe.title} 材料不足` };
  }

  if (recipe.kind === 'hook') gear.hookLevel = recipe.targetLevel as 1 | 2 | 3;
  else if (recipe.kind === 'oxygen') {
    gear.oxygenLevel = recipe.targetLevel as 1 | 2 | 3;
    vitals.maxOxygen = DIVING_CONFIG.oxygenMaxByLevel[gear.oxygenLevel];
    vitals.oxygen = vitals.maxOxygen;
  } else if (recipe.kind === 'weapon') {
    gear.weaponLevel = recipe.targetLevel as 1 | 2 | 3;
  } else if (recipe.kind === 'boat') {
    gear.boatLevel = recipe.targetLevel as 1 | 2 | 3 | 4;
  } else if (recipe.kind === 'securePod') {
    gear.securePodSlots = recipe.targetLevel as 2 | 3;
  }
  return { ok: true };
}

export function repairGearAtBench(
  shelter: ShelterState,
  gear: PlayerGear
): { ok: boolean; reason?: string } {
  if (gear.durability >= gear.maxDurability) {
    return { ok: false, reason: '装备耐久已满，无需修理' };
  }
  // Higher-level gear benches restore more durability per repair (Lv1 +50, Lv2 +65, Lv3 +80).
  let benchLevel = 0;
  for (const b of shelter.buildings) {
    if (b.kind === 'gear_bench' && b.hp > 0) benchLevel = Math.max(benchLevel, b.level);
  }
  if (!consumeRequiredItems(shelter.storage, GEAR_REPAIR_COST)) {
    return { ok: false, reason: '修理材料不足（需 浮木板×1、锈蚀合金×1）' };
  }
  const repairAmount = 50 + Math.max(0, benchLevel - 1) * 15;
  gear.durability = Math.min(gear.maxDurability, gear.durability + repairAmount);
  return { ok: true };
}
