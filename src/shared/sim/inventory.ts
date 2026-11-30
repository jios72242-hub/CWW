import { ITEMS } from '../config/items.ts';
import { BOAT_LOAD_CONFIG, GEAR_CONFIG } from '../config/timeAndSurvival.ts';
import type { ItemId, ItemStack, PlayerGear, PlayerInventory } from '../types.ts';

export function calcStacksWeightKg(stacks: readonly ItemStack[]): number {
  let total = 0;
  for (const s of stacks) {
    const def = ITEMS[s.itemId];
    if (def) total += def.weightKg * s.qty;
  }
  return Math.round(total * 100) / 100;
}

export function calcStacksValue(stacks: readonly ItemStack[]): number {
  let total = 0;
  for (const s of stacks) {
    const def = ITEMS[s.itemId];
    if (def) total += def.value * s.qty;
  }
  return total;
}

export function calcOverloadSpeedMultiplier(inv: PlayerInventory): number {
  const w = calcStacksWeightKg(inv.backpack);
  const ratio = inv.maxWeightKg > 0 ? w / inv.maxWeightKg : 0;
  if (ratio <= GEAR_CONFIG.overloadStartRatio + 1e-9) return 1;
  const clamped = Math.min(1, ratio);
  const t =
    (clamped - GEAR_CONFIG.overloadStartRatio) / (1 - GEAR_CONFIG.overloadStartRatio);
  return 1 - t * (1 - GEAR_CONFIG.overloadMinSpeedMult);
}

export interface BoatLoadInfo {
  loadKg: number;
  maxKg: number;
  ratio: number;
  /** Hull speed multiplier from the draft (1 below 50% load, 0.6 at full load). */
  speedMult: number;
  /** How far the hull sinks into the sea, metres. */
  draftMeters: number;
  /** True once the load passes the draft line. */
  overloaded: boolean;
}

/** Weight/draft curve for the bathtub salvage boat (Module 3). */
export function calcBoatLoad(inv: PlayerInventory): BoatLoadInfo {
  const loadKg = calcStacksWeightKg(inv.backpack);
  const maxKg = inv.maxWeightKg > 0 ? inv.maxWeightKg : GEAR_CONFIG.backpackMaxWeightKg;
  const ratio = maxKg > 0 ? loadKg / maxKg : 0;
  const start = BOAT_LOAD_CONFIG.draftStartRatio;
  if (ratio <= start + 1e-9) {
    return { loadKg, maxKg, ratio, speedMult: 1, draftMeters: 0, overloaded: false };
  }
  const t = Math.max(0, Math.min(1, (ratio - start) / (1 - start)));
  return {
    loadKg,
    maxKg,
    ratio,
    speedMult: 1 - t * (1 - BOAT_LOAD_CONFIG.minSpeedMult),
    draftMeters: t * BOAT_LOAD_CONFIG.maxDraftMeters,
    overloaded: true
  };
}

export function countItemInStacks(stacks: readonly ItemStack[], itemId: ItemId): number {
  let total = 0;
  for (const s of stacks) {
    if (s.itemId === itemId) total += s.qty;
  }
  return total;
}

export function hasRequiredItems(stacks: readonly ItemStack[], reqs: readonly ItemStack[]): boolean {
  for (const req of reqs) {
    if (countItemInStacks(stacks, req.itemId) < req.qty) return false;
  }
  return true;
}

export function consumeRequiredItems(stacks: ItemStack[], reqs: readonly ItemStack[]): boolean {
  if (!hasRequiredItems(stacks, reqs)) return false;
  for (const req of reqs) {
    let remaining = req.qty;
    for (let i = 0; i < stacks.length && remaining > 0; i++) {
      if (stacks[i].itemId !== req.itemId) continue;
      const take = Math.min(remaining, stacks[i].qty);
      stacks[i].qty -= take;
      remaining -= take;
    }
  }
  for (let i = stacks.length - 1; i >= 0; i--) {
    if (stacks[i].qty <= 0) stacks.splice(i, 1);
  }
  return true;
}

export function addItemToUnlimitedStacks(stacks: ItemStack[], itemId: ItemId, qty: number): number {
  if (qty <= 0 || !ITEMS[itemId]) return 0;
  const existing = stacks.find((s) => s.itemId === itemId);
  if (existing) {
    existing.qty += qty;
  } else {
    stacks.push({ itemId, qty });
  }
  return qty;
}

/** Adds up to `qty` into slot- and weight-limited backpack, returning actual added amount. */
export function addItemToBackpack(inv: PlayerInventory, itemId: ItemId, qty: number): number {
  const def = ITEMS[itemId];
  if (!def || qty <= 0) return 0;

  let added = 0;
  let rem = qty;
  const availWeight = Math.max(0, inv.maxWeightKg - calcStacksWeightKg(inv.backpack));
  const maxByWeight = def.weightKg > 0 ? Math.floor((availWeight + 1e-6) / def.weightKg) : rem;
  rem = Math.min(rem, maxByWeight);
  if (rem <= 0) return 0;

  for (const slot of inv.backpack) {
    if (slot.itemId === itemId && slot.qty < def.maxStack && rem > 0) {
      const put = Math.min(rem, def.maxStack - slot.qty);
      slot.qty += put;
      rem -= put;
      added += put;
    }
  }
  while (rem > 0 && inv.backpack.length < inv.maxSlots) {
    const put = Math.min(rem, def.maxStack);
    inv.backpack.push({ itemId, qty: put });
    rem -= put;
    added += put;
  }
  return added;
}

export function removeItemFromStacks(stacks: ItemStack[], itemId: ItemId, qty: number): number {
  let remaining = qty;
  for (let i = 0; i < stacks.length && remaining > 0; i++) {
    if (stacks[i].itemId !== itemId) continue;
    const take = Math.min(remaining, stacks[i].qty);
    stacks[i].qty -= take;
    remaining -= take;
  }
  for (let i = stacks.length - 1; i >= 0; i--) {
    if (stacks[i].qty <= 0) stacks.splice(i, 1);
  }
  return qty - remaining;
}

/**
 * Moves items among backpack, securePod, and shelter storage with authority checks.
 */
export function moveItemBetweenContainers(params: {
  inv: PlayerInventory;
  gear: PlayerGear;
  storage: ItemStack[];
  maxStorageSlots: number;
  inRaid: boolean;
  from: 'backpack' | 'securePod' | 'storage';
  to: 'backpack' | 'securePod' | 'storage';
  itemId: ItemId;
  qty: number;
}): { ok: boolean; reason?: string; movedQty: number } {
  const { inv, gear, storage, maxStorageSlots, inRaid, from, to, itemId, qty } = params;
  if (from === to || qty <= 0) return { ok: false, reason: '无效转移操作', movedQty: 0 };
  if (inRaid && (from === 'storage' || to === 'storage')) {
    return { ok: false, reason: '出海期间无法直接存取庇护所仓库', movedQty: 0 };
  }
  const def = ITEMS[itemId];
  if (!def) return { ok: false, reason: '未知物品', movedQty: 0 };

  const sourceStacks = from === 'backpack' ? inv.backpack : from === 'securePod' ? inv.securePod : storage;
  const available = countItemInStacks(sourceStacks, itemId);
  if (available <= 0) return { ok: false, reason: '源容器内没有该物品', movedQty: 0 };
  const reqQty = Math.min(qty, available);

  if (to === 'securePod') {
    if (!def.securePodAllowed || def.weightKg > GEAR_CONFIG.securePodSlotMaxWeightKg) {
      return {
        ok: false,
        reason: `${def.name}（${def.weightKg}kg）超重或禁止放入安全箱`,
        movedQty: 0
      };
    }
    if (gear.securePodSlots <= 0) {
      return { ok: false, reason: '当前未解锁安全箱格位', movedQty: 0 };
    }
    // Each secure pod slot holds 1 stack up to slot max weight (or 1 unit for heavy-ish items)
    let room = 0;
    for (const s of inv.securePod) {
      if (s.itemId === itemId) {
        const slotMaxQty = Math.min(
          def.maxStack,
          Math.max(1, Math.floor(GEAR_CONFIG.securePodSlotMaxWeightKg / Math.max(0.1, def.weightKg)))
        );
        room += Math.max(0, slotMaxQty - s.qty);
      }
    }
    const freeSlots = Math.max(0, gear.securePodSlots - inv.securePod.length);
    const perNewSlot = Math.min(
      def.maxStack,
      Math.max(1, Math.floor(GEAR_CONFIG.securePodSlotMaxWeightKg / Math.max(0.1, def.weightKg)))
    );
    room += freeSlots * perNewSlot;
    const putQty = Math.min(reqQty, room);
    if (putQty <= 0) return { ok: false, reason: '安全箱已满', movedQty: 0 };

    removeItemFromStacks(sourceStacks, itemId, putQty);
    let rem = putQty;
    for (const s of inv.securePod) {
      if (s.itemId === itemId && rem > 0) {
        const add = Math.min(rem, perNewSlot - s.qty);
        s.qty += add;
        rem -= add;
      }
    }
    while (rem > 0 && inv.securePod.length < gear.securePodSlots) {
      const add = Math.min(rem, perNewSlot);
      inv.securePod.push({ itemId, qty: add });
      rem -= add;
    }
    return { ok: true, movedQty: putQty };
  }

  if (to === 'backpack') {
    const added = addItemToBackpack(inv, itemId, reqQty);
    if (added <= 0) return { ok: false, reason: '背包容量或负重已满', movedQty: 0 };
    removeItemFromStacks(sourceStacks, itemId, added);
    return { ok: true, movedQty: added };
  }

  // to === 'storage'
  const existing = storage.find((s) => s.itemId === itemId);
  if (!existing && storage.length >= maxStorageSlots) {
    return { ok: false, reason: '庇护所储物舱格位已满，请先建造或升级储物舱', movedQty: 0 };
  }
  removeItemFromStacks(sourceStacks, itemId, reqQty);
  addItemToUnlimitedStacks(storage, itemId, reqQty);
  return { ok: true, movedQty: reqQty };
}

/**
 * Resolves death drop: backpack drops in full on sea floor/surface,
 * securePod stays safe, equipped gear takes durability penalty without dropping.
 */
export function resolveDeathDrop(
  inv: PlayerInventory,
  gear: PlayerGear,
  durabilityLoss: number = GEAR_CONFIG.deathDurabilityLoss
): {
  dropped: ItemStack[];
  secured: ItemStack[];
  durabilityLost: number;
} {
  const dropped = inv.backpack.map((s) => ({ ...s }));
  const secured = inv.securePod.map((s) => ({ ...s }));
  inv.backpack = [];
  const beforeDur = gear.durability;
  gear.durability = Math.max(0, gear.durability - Math.max(0, durabilityLoss));
  return {
    dropped,
    secured,
    durabilityLost: beforeDur - gear.durability
  };
}
