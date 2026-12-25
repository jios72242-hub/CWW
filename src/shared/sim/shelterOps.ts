import { RAFT_GRID_CONFIG } from '../config/buildings.ts';
import { computeAdjacency } from '../config/adjacency.ts';
import { CAPTIVE_FEED_ITEMS } from '../config/power.ts';
import { WALL_DEFS, WALL_ORDER, getWallSpec } from '../config/walls.ts';
import type { ItemId, ItemStack, RaftTile, RaftWallState, ShelterState, WallKind } from '../types.ts';
import { countItemInStacks } from './inventory.ts';
import { feedCaptive } from './powerSystem.ts';
import { reinforceRaftTile, repairRaftTile, repairWall, upgradeWall } from './shelterSim.ts';

/**
 * One-click base maintenance (P3-8). The planner is shared by the HUD (cost estimate) and the
 * authoritative server (actual spending), so the number the player sees is the number the
 * server charges. Both batch actions reuse the single-target sim functions, which keeps the
 * material rules in exactly one place.
 */

/** A captive is worth a one-click feed at or above this hunger… */
export const FEED_ALL_HUNGER_MIN = 60;
/** …or at or below this morale (feeding gives +35 morale and -45 hunger). */
export const FEED_ALL_MORALE_MAX = 40;

export interface RepairTarget {
  kind: 'tile' | 'wall';
  /** hp / maxHp of the damaged piece; the most damaged pieces are repaired first. */
  ratio: number;
  cost: readonly ItemStack[];
  tile?: RaftTile;
  wall?: RaftWallState;
}

export interface RepairAllPlan {
  /** Damaged tiles and walls in repair order (most damaged first). */
  targets: RepairTarget[];
  /** Merged material cost of repairing everything listed. */
  cost: ItemStack[];
  /** How many of the listed repairs the current storage can fund. */
  affordable: number;
  total: number;
}

export interface FeedAllPlan {
  /** Captives worth feeding, hungriest / most miserable first. */
  uids: string[];
  /** Units of feedable food in the team storage. */
  foodAvailable: number;
  /** How many captives can actually be fed right now. */
  feedable: number;
}

function addCost(map: Map<ItemId, number>, cost: readonly ItemStack[]): void {
  for (const c of cost) map.set(c.itemId, (map.get(c.itemId) ?? 0) + c.qty);
}

function toStacks(map: Map<ItemId, number>): ItemStack[] {
  return [...map].map(([itemId, qty]) => ({ itemId, qty }));
}

/** Damage ratio of a tile or wall, clamped to 0..1. */
function damageRatio(piece: { hp: number; maxHp: number }): number {
  return Math.max(0, Math.min(1, piece.hp / Math.max(1, piece.maxHp)));
}

export function planRepairAll(shelter: ShelterState): RepairAllPlan {
  const targets: RepairTarget[] = [];
  for (const tile of shelter.tiles) {
    if (tile.hp >= tile.maxHp) continue;
    targets.push({ kind: 'tile', ratio: damageRatio(tile), cost: RAFT_GRID_CONFIG.repairCost, tile });
  }
  for (const wall of shelter.walls ?? []) {
    if (wall.hp >= wall.maxHp) continue;
    const def = WALL_DEFS[wall.kind];
    // Coral grows back by itself, so it is no work for anybody.
    if (!def || def.living) continue;
    targets.push({ kind: 'wall', ratio: damageRatio(wall), cost: def.repairCost, wall });
  }
  // Walls first on ties: they are the outer defence, so limited materials go where hits land.
  targets.sort((a, b) => a.ratio - b.ratio || (a.kind === b.kind ? 0 : a.kind === 'wall' ? -1 : 1));

  const total = new Map<ItemId, number>();
  for (const t of targets) addCost(total, t.cost);

  const stock = new Map<ItemId, number>();
  for (const stack of shelter.storage) {
    stock.set(stack.itemId, (stock.get(stack.itemId) ?? 0) + stack.qty);
  }
  let affordable = 0;
  for (const t of targets) {
    if (!t.cost.every((c) => (stock.get(c.itemId) ?? 0) >= c.qty)) continue;
    for (const c of t.cost) stock.set(c.itemId, (stock.get(c.itemId) ?? 0) - c.qty);
    affordable++;
  }

  return { targets, cost: toStacks(total), affordable, total: targets.length };
}

/**
 * Repairs as many damaged tiles and walls as the storage can fund, most damaged first.
 * Pieces that cannot be funded are skipped instead of aborting the whole batch.
 */
export function repairAllShelter(shelter: ShelterState): {
  ok: boolean;
  repairedTiles: number;
  repairedWalls: number;
  skipped: number;
  cost: ItemStack[];
  reason?: string;
} {
  const plan = planRepairAll(shelter);
  if (plan.total === 0) {
    return {
      ok: false,
      repairedTiles: 0,
      repairedWalls: 0,
      skipped: 0,
      cost: [],
      reason: '没有需要修补的甲板或围墙'
    };
  }
  const spent = new Map<ItemId, number>();
  let repairedTiles = 0;
  let repairedWalls = 0;
  for (const t of plan.targets) {
    const r =
      t.kind === 'tile'
        ? repairRaftTile(shelter, t.tile!.gx, t.tile!.gz)
        : repairWall(shelter, t.wall!.uid);
    if (!r.ok) continue;
    if (t.kind === 'tile') repairedTiles++;
    else repairedWalls++;
    addCost(spent, t.cost);
  }
  const repaired = repairedTiles + repairedWalls;
  return {
    ok: repaired > 0,
    repairedTiles,
    repairedWalls,
    skipped: plan.total - repaired,
    cost: toStacks(spent),
    reason: repaired === 0 ? '修补材料不足，一处也没修成' : undefined
  };
}

/** How badly a captive needs food: hunger and low morale both count. */
function feedNeed(captive: { hunger: number; morale: number }): number {
  return Math.max(captive.hunger, 100 - captive.morale);
}

export function planFeedAll(shelter: ShelterState): FeedAllPlan {
  const captives = (shelter.captives ?? []).filter(
    (c) => c.hunger >= FEED_ALL_HUNGER_MIN || c.morale <= FEED_ALL_MORALE_MAX
  );
  captives.sort((a, b) => feedNeed(b) - feedNeed(a));
  const foodAvailable = CAPTIVE_FEED_ITEMS.reduce(
    (n, id) => n + countItemInStacks(shelter.storage, id),
    0
  );
  return {
    uids: captives.map((c) => c.uid),
    foodAvailable,
    feedable: Math.min(captives.length, foodAvailable)
  };
}

/** Feeds every hungry / low-morale captive until the storage runs out of suitable food. */
export function feedAllCaptives(shelter: ShelterState): {
  ok: boolean;
  fed: number;
  skipped: number;
  cost: ItemStack[];
  reason?: string;
} {
  const plan = planFeedAll(shelter);
  if (plan.uids.length === 0) {
    return { ok: false, fed: 0, skipped: 0, cost: [], reason: '没有需要投喂的俘虏' };
  }
  if (plan.foodAvailable === 0) {
    return {
      ok: false,
      fed: 0,
      skipped: plan.uids.length,
      cost: [],
      reason: '仓库里没有可以投喂的食物（海蔬/鱼干/鲜鱼/熏鱼/发光鱼）'
    };
  }
  const spent = new Map<ItemId, number>();
  let fed = 0;
  for (const uid of plan.uids) {
    const r = feedCaptive(shelter, uid);
    if (!r.ok) break;
    fed++;
    if (r.foodId) spent.set(r.foodId, (spent.get(r.foodId) ?? 0) + 1);
  }
  return { ok: fed > 0, fed, skipped: plan.uids.length - fed, cost: toStacks(spent) };
}

/** One shout raises every captive by this much morale… */
export const SOOTHE_MORALE_GAIN = 12;
/** …and this much when a megaphone is on the raft. */
export const SOOTHE_MEGAPHONE_MORALE_GAIN = 18;
export const SOOTHE_COOLDOWN_SEC = 45;
export const SOOTHE_MEGAPHONE_COOLDOWN_SEC = 30;

/**
 * 喊话安抚: one shout that lifts the morale of every captive on the raft. It is on a
 * cooldown (shorter and stronger with a megaphone) so it is a management tool, not a
 * way to keep everyone at 100 morale forever.
 */
export function sootheCaptives(shelter: ShelterState): {
  ok: boolean;
  soothed: number;
  cooldownSec: number;
  reason?: string;
} {
  const captives = shelter.captives ?? [];
  if (captives.length === 0) {
    return { ok: false, soothed: 0, cooldownSec: 0, reason: '甲板上没有俘虏' };
  }
  const wait = (shelter.sootheReadyAtSec ?? 0) - shelter.worldTimeSec;
  if (wait > 0) {
    return {
      ok: false,
      soothed: 0,
      cooldownSec: Math.ceil(wait),
      reason: `嗓子冒烟：还需 ${Math.ceil(wait)} 秒才能再次喊话`
    };
  }
  const megaphone = computeAdjacency(shelter.buildings).hasMegaphone;
  const gain = megaphone ? SOOTHE_MEGAPHONE_MORALE_GAIN : SOOTHE_MORALE_GAIN;
  let soothed = 0;
  for (const c of captives) {
    const before = c.morale;
    c.morale = Math.min(100, c.morale + gain);
    if (c.morale > before) soothed++;
  }
  const cooldownSec = megaphone ? SOOTHE_MEGAPHONE_COOLDOWN_SEC : SOOTHE_COOLDOWN_SEC;
  shelter.sootheReadyAtSec = shelter.worldTimeSec + cooldownSec;
  return { ok: true, soothed, cooldownSec };
}

// ---------------------------------------------------------------------------------------------
// Batch upgrades: every wall of one kind (or every deck tile of one tier) goes up one level in a
// single request. Same planner for the HUD estimate and the authoritative spend, like REPAIR_ALL.
// ---------------------------------------------------------------------------------------------

export interface BatchUpgradePlan<T> {
  /** Pieces that would go up one level, in upgrade order (most damaged first). */
  targets: T[];
  /** Cost of one upgrade step at this level. */
  costEach: readonly ItemStack[];
  /** How many of `targets` the current storage can fund. */
  affordable: number;
  total: number;
  /** Merged cost of the affordable part of the batch. */
  costAffordable: ItemStack[];
}

function planAffordable<T>(
  shelter: ShelterState,
  targets: T[],
  costEach: readonly ItemStack[]
): BatchUpgradePlan<T> {
  const stock = new Map<ItemId, number>();
  for (const stack of shelter.storage) {
    stock.set(stack.itemId, (stock.get(stack.itemId) ?? 0) + stack.qty);
  }
  let affordable = 0;
  const spent = new Map<ItemId, number>();
  for (let i = 0; i < targets.length; i++) {
    if (!costEach.every((c) => (stock.get(c.itemId) ?? 0) >= c.qty)) break;
    for (const c of costEach) stock.set(c.itemId, (stock.get(c.itemId) ?? 0) - c.qty);
    addCost(spent, costEach);
    affordable++;
  }
  return { targets, costEach, affordable, total: targets.length, costAffordable: toStacks(spent) };
}

/** Walls of `kind` currently at `fromLevel`, most damaged first (an upgrade also refills HP). */
export function planWallBatchUpgrade(
  shelter: ShelterState,
  kind: WallKind,
  fromLevel: 1 | 2
): BatchUpgradePlan<RaftWallState> {
  const targets = (shelter.walls ?? [])
    .filter((w) => w.kind === kind && w.level === fromLevel)
    .sort((a, b) => damageRatio(a) - damageRatio(b) || (a.uid < b.uid ? -1 : 1));
  const nextLv = (fromLevel + 1) as 2 | 3;
  return planAffordable(shelter, targets, getWallSpec(kind, nextLv).upgradeCosts);
}

export interface WallBatchGroup {
  kind: WallKind;
  fromLevel: 1 | 2;
  plan: BatchUpgradePlan<RaftWallState>;
}

/** Every (wall kind, level) pair that has at least one wall left to upgrade, in catalogue order. */
export function listWallBatchGroups(shelter: ShelterState): WallBatchGroup[] {
  const groups: WallBatchGroup[] = [];
  for (const kind of WALL_ORDER) {
    for (const fromLevel of [1, 2] as const) {
      if (!(shelter.walls ?? []).some((w) => w.kind === kind && w.level === fromLevel)) continue;
      groups.push({ kind, fromLevel, plan: planWallBatchUpgrade(shelter, kind, fromLevel) });
    }
  }
  return groups;
}

export function upgradeWallsBatch(
  shelter: ShelterState,
  kind: WallKind,
  fromLevel: 1 | 2
): { ok: boolean; upgraded: number; skipped: number; cost: ItemStack[]; reason?: string } {
  if (!WALL_DEFS[kind]) {
    return { ok: false, upgraded: 0, skipped: 0, cost: [], reason: '未知围墙类型' };
  }
  const plan = planWallBatchUpgrade(shelter, kind, fromLevel);
  if (plan.total === 0) {
    return {
      ok: false,
      upgraded: 0,
      skipped: 0,
      cost: [],
      reason: `没有 Lv${fromLevel} 的${WALL_DEFS[kind].name}可以升级`
    };
  }
  const spent = new Map<ItemId, number>();
  let upgraded = 0;
  for (const w of plan.targets) {
    const r = upgradeWall(shelter, w.uid);
    if (!r.ok) break;
    upgraded++;
    addCost(spent, plan.costEach);
  }
  return {
    ok: upgraded > 0,
    upgraded,
    skipped: plan.total - upgraded,
    cost: toStacks(spent),
    reason: upgraded === 0 ? `升级 ${WALL_DEFS[kind].name} Lv${fromLevel + 1} 材料不足` : undefined
  };
}

/** Deck tiles at `fromTier`, most damaged first. */
export function planTileBatchReinforce(
  shelter: ShelterState,
  fromTier: 1 | 2
): BatchUpgradePlan<RaftTile> {
  const targets = shelter.tiles
    .filter((t) => t.tier === fromTier)
    .sort((a, b) => damageRatio(a) - damageRatio(b) || a.gx - b.gx || a.gz - b.gz);
  const cost = fromTier === 1 ? RAFT_GRID_CONFIG.reinforceCost : RAFT_GRID_CONFIG.reinforceCostLv3;
  return planAffordable(shelter, targets, cost);
}

export function reinforceTilesBatch(
  shelter: ShelterState,
  fromTier: 1 | 2
): { ok: boolean; upgraded: number; skipped: number; cost: ItemStack[]; reason?: string } {
  const plan = planTileBatchReinforce(shelter, fromTier);
  if (plan.total === 0) {
    return { ok: false, upgraded: 0, skipped: 0, cost: [], reason: `没有 Lv${fromTier} 的甲板可以加固` };
  }
  const spent = new Map<ItemId, number>();
  let upgraded = 0;
  for (const t of plan.targets) {
    const r = reinforceRaftTile(shelter, t.gx, t.gz);
    if (!r.ok) break;
    upgraded++;
    addCost(spent, plan.costEach);
  }
  return {
    ok: upgraded > 0,
    upgraded,
    skipped: plan.total - upgraded,
    cost: toStacks(spent),
    reason: upgraded === 0 ? `加固甲板 Lv${fromTier + 1} 材料不足` : undefined
  };
}
