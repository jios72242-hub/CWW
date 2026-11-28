import { BUILDINGS, RAFT_GRID_CONFIG } from '../config/buildings.ts';
import { CRAFT_RECIPES, GEAR_REPAIR_COST, GEAR_UPGRADE_RECIPES } from '../config/items.ts';
import { STORM_CONFIG } from '../config/threatsAndWeather.ts';
import {
  DIVING_CONFIG,
  GEAR_CONFIG,
  TIME_CONFIG,
  evaluateDaylight
} from '../config/timeAndSurvival.ts';
import type {
  BuildingKind,
  ItemStack,
  PlacedBuilding,
  PlayerGear,
  PlayerVitals,
  RaftTile,
  ShelterState
} from '../types.ts';
import {
  addItemToUnlimitedStacks,
  consumeRequiredItems,
  hasRequiredItems
} from './inventory.ts';

export const SHELTER_PLAYER_RADIUS = 0.36;
export const SHELTER_BUILDING_COLLISION_RADIUS = 0.52;

function tileKey(gx: number, gz: number): string {
  return `${gx},${gz}`;
}

export function worldToRaftCell(x: number, z: number): { gx: number; gz: number } {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  return {
    gx: Math.floor(x / step + 0.5),
    gz: Math.floor(z / step + 0.5)
  };
}

/**
 * Checks whether a circular footprint centered at (x, z) stays strictly on existing raft deck tiles
 * and clear of placed shelter building trunks.
 */
export function isWalkableOnShelterDeck(
  shelter: ShelterState,
  x: number,
  z: number,
  radius = SHELTER_PLAYER_RADIUS,
  ignoreBuildings = false
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(z) || shelter.tiles.length === 0) return false;
  const tileSet = new Set<string>();
  for (const t of shelter.tiles) {
    tileSet.add(tileKey(t.gx, t.gz));
  }

  const d = radius * 0.72;
  const sampleOffsets: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [radius, 0],
    [-radius, 0],
    [0, radius],
    [0, -radius],
    [d, d],
    [d, -d],
    [-d, d],
    [-d, -d]
  ];

  for (const [ox, oz] of sampleOffsets) {
    const cell = worldToRaftCell(x + ox, z + oz);
    if (!tileSet.has(tileKey(cell.gx, cell.gz))) {
      return false;
    }
  }

  if (!ignoreBuildings) {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const minSep = SHELTER_BUILDING_COLLISION_RADIUS;
    for (const b of shelter.buildings) {
      const bx = b.gx * step;
      const bz = b.gz * step;
      if (Math.hypot(x - bx, z - bz) < minSep) {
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
  const start = clampToNearestShelterDeckPos(shelter, curX, curZ, radius);
  let px = start.x;
  let pz = start.z;

  const totalDx = targetX - px;
  const totalDz = targetZ - pz;
  const dist = Math.hypot(totalDx, totalDz);
  if (dist <= 1e-6) return { x: px, z: pz };

  const subSteps = Math.max(1, Math.ceil(dist / 0.18));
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
      break;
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
  if (tile.tier >= 2) return { ok: false, reason: '该地块已达最高加固等级' };
  if (!consumeRequiredItems(shelter.storage, RAFT_GRID_CONFIG.reinforceCost)) {
    return { ok: false, reason: '加固材料不足（需 锈蚀合金×2、浮木板×1）' };
  }
  tile.tier = 2;
  tile.maxHp = RAFT_GRID_CONFIG.tileMaxHpLv2;
  tile.hp = RAFT_GRID_CONFIG.tileMaxHpLv2;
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

export function placeBuilding(
  shelter: ShelterState,
  kind: BuildingKind,
  gx: number,
  gz: number
): { ok: boolean; building?: PlacedBuilding; reason?: string } {
  const def = BUILDINGS[kind];
  if (!def) return { ok: false, reason: '未知建筑类型' };
  if (!hasTileAt(shelter, gx, gz)) return { ok: false, reason: '请先在此处扩建木筏甲板' };
  if (shelter.buildings.some((b) => b.gx === gx && b.gz === gz)) {
    return { ok: false, reason: '该甲板格已有其他设施' };
  }
  if (def.requiresEdgeWater && !isEdgeWaterTile(shelter, gx, gz)) {
    return { ok: false, reason: `${def.name}必须建在临海边缘甲板上` };
  }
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
    maxHp
  };
  shelter.buildings.push(created);
  return { ok: true, building: created };
}

export function upgradeBuilding(
  shelter: ShelterState,
  uid: string
): { ok: boolean; building?: PlacedBuilding; reason?: string } {
  const b = shelter.buildings.find((it) => it.uid === uid);
  if (!b) return { ok: false, reason: '未找到指定建筑' };
  if (b.level >= 3) return { ok: false, reason: '建筑已升至最高 Lv3' };
  const nextLv = (b.level + 1) as 2 | 3;
  const def = BUILDINGS[b.kind];
  const spec = def.levels[nextLv];
  if (!consumeRequiredItems(shelter.storage, spec.upgradeCosts)) {
    return { ok: false, reason: `升级 ${def.name} Lv${nextLv} 材料不足` };
  }
  b.level = nextLv;
  b.maxHp = spec.maxHp;
  b.hp = spec.maxHp;
  return { ok: true, building: b };
}

export function demolishBuilding(
  shelter: ShelterState,
  uid: string
): { ok: boolean; reason?: string } {
  const idx = shelter.buildings.findIndex((it) => it.uid === uid);
  if (idx < 0) return { ok: false, reason: '未找到建筑' };
  const b = shelter.buildings[idx];
  if (b.kind === 'storage_chest' && shelter.buildings.filter((x) => x.kind === 'storage_chest').length <= 1) {
    return { ok: false, reason: '至少保留一座密封储物舱' };
  }
  const def = BUILDINGS[b.kind];
  // Refund 70% rounded down (at least 1 unit of first cost)
  for (let i = 0; i < def.buildCosts.length; i++) {
    const c = def.buildCosts[i];
    const back = Math.max(i === 0 ? 1 : 0, Math.floor(c.qty * 0.7));
    if (back > 0) addItemToUnlimitedStacks(shelter.storage, c.itemId, back);
  }
  shelter.buildings.splice(idx, 1);
  return { ok: true };
}

export function collectAllShelterProduction(shelter: ShelterState): ItemStack[] {
  const collected: ItemStack[] = [];
  for (const b of shelter.buildings) {
    if (b.readyQty <= 0) continue;
    const def = BUILDINGS[b.kind];
    if (!def.producesItemId) continue;
    addItemToUnlimitedStacks(shelter.storage, def.producesItemId, b.readyQty);
    addItemToUnlimitedStacks(collected, def.producesItemId, b.readyQty);
    b.readyQty = 0;
  }
  return collected;
}

/** Steps shelter daylight cycle, storm warnings/wear on outer raft tiles, and facility production. */
export function stepShelterTick(shelter: ShelterState, dt: number): void {
  shelter.worldTimeSec += dt * TIME_CONFIG.gameSecondsPerRealSecond;
  const daylight = evaluateDaylight(shelter.worldTimeSec);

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

  // Storm wear on unreinforced edge tiles (mitigated by defense turrets)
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
      const tierMult = tile.tier === 2 ? 0.35 : 1.0;
      const dmg =
        STORM_CONFIG.shelterOuterTileDamagePerSec * tierMult * (1 - turretMitigation) * dt;
      tile.hp = Math.max(15, tile.hp - dmg);
    }
  }

  // Automatic production across water_purifier, fishing_net, crop_planter, salt_rack
  for (const b of shelter.buildings) {
    const def = BUILDINGS[b.kind];
    const spec = def.levels[b.level];
    if (!def.producesItemId || !spec.productionIntervalSec || !spec.outputQty) continue;

    const rateMult = def.daylightBoost ? 0.6 + daylight * 0.85 : 1.0;
    const stormWaterBoost =
      b.kind === 'water_purifier' && shelter.weatherPhase === 'STORM_ACTIVE' ? 1.5 : 1.0;
    b.progressSec += dt * rateMult * stormWaterBoost;

    if (b.progressSec >= spec.productionIntervalSec) {
      b.progressSec -= spec.productionIntervalSec;
      b.readyQty = Math.min(10, b.readyQty + spec.outputQty);
    }
  }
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
  recipeKey: string
): { ok: boolean; reason?: string } {
  const [kind, lvStr] = recipeKey.split(':');
  const targetLv = Number(lvStr);
  const recipe = GEAR_UPGRADE_RECIPES.find(
    (r) => r.kind === kind && r.targetLevel === targetLv
  );
  if (!recipe) return { ok: false, reason: '未知装备升级项' };

  const currentLv =
    recipe.kind === 'hook'
      ? gear.hookLevel
      : recipe.kind === 'oxygen'
        ? gear.oxygenLevel
        : recipe.kind === 'weapon'
          ? gear.weaponLevel
          : Math.max(1, gear.securePodSlots);

  if (currentLv >= recipe.targetLevel) {
    return { ok: false, reason: '该装备已达到或超过此等级' };
  }
  if (recipe.targetLevel === 3 && currentLv < 2 && recipe.kind !== 'securePod') {
    return { ok: false, reason: '请先升级到 Lv2' };
  }
  if (!consumeRequiredItems(shelter.storage, recipe.costs)) {
    return { ok: false, reason: `升级 ${recipe.title} 材料不足` };
  }

  if (recipe.kind === 'hook') gear.hookLevel = recipe.targetLevel;
  else if (recipe.kind === 'oxygen') {
    gear.oxygenLevel = recipe.targetLevel;
    vitals.maxOxygen = DIVING_CONFIG.oxygenMaxByLevel[gear.oxygenLevel];
    vitals.oxygen = vitals.maxOxygen;
  } else if (recipe.kind === 'weapon') {
    gear.weaponLevel = recipe.targetLevel;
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
  if (!consumeRequiredItems(shelter.storage, GEAR_REPAIR_COST)) {
    return { ok: false, reason: '修理材料不足（需 浮木板×1、锈蚀合金×1）' };
  }
  gear.durability = Math.min(GEAR_CONFIG.maxDurability, gear.durability + 50);
  return { ok: true };
}
