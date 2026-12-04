import { ITEMS, SEALED_CRATE_CONFIG } from '../config/items.ts';
import type { ItemId, ItemStack, PlayerVitals, ShelterState } from '../types.ts';
import {
  addItemToUnlimitedStacks,
  countItemInStacks,
  removeItemFromStacks
} from './inventory.ts';

export interface CrateOpenResult {
  ok: boolean;
  reason?: string;
  kind?: 'rare' | 'surprise' | 'prank';
  items?: ItemStack[];
  prankDamage?: number;
  techAssisted?: boolean;
}

function pick<T>(list: readonly T[], rng: () => number): T {
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
}

function grant(shelter: ShelterState, itemId: ItemId, qty: number, out: ItemStack[]): void {
  addItemToUnlimitedStacks(shelter.storage, itemId, qty);
  const existing = out.find((s) => s.itemId === itemId);
  if (existing) existing.qty += qty;
  else out.push({ itemId, qty });
}

/**
 * 拆盲盒: consumes one sealed crate and rolls 60% rare materials / 25% surprise bonus /
 * 15% comic prank (a crab bite that costs a little HP).
 */
export function openSealedCrate(
  shelter: ShelterState,
  vitals: PlayerVitals,
  rng: () => number = Math.random
): CrateOpenResult {
  if (countItemInStacks(shelter.storage, 'sealed_crate') < 1) {
    return { ok: false, reason: '仓库里没有未鉴定密封箱' };
  }
  removeItemFromStacks(shelter.storage, 'sealed_crate', 1);
  const techAssisted = (shelter.captives ?? []).some(
    (c) => c.specialty === 'technology' && (c.health ?? 100) > 20 && !c.disease
  );
  const rareChance = SEALED_CRATE_CONFIG.rareChance + (techAssisted ? 0.1 : 0);
  const surpriseChance = SEALED_CRATE_CONFIG.surpriseChance - (techAssisted ? 0.05 : 0);
  const items: ItemStack[] = [];
  const roll = rng();
  if (roll < rareChance) {
    const picks = rng() < 0.45 ? 3 : 2;
    for (let i = 0; i < picks; i++) {
      const id = pick(SEALED_CRATE_CONFIG.rareMaterials, rng);
      grant(shelter, id, 1 + (rng() < 0.3 ? 1 : 0), items);
    }
    return { ok: true, kind: 'rare', items, techAssisted };
  }
  if (roll < rareChance + surpriseChance) {
    // Surprise: the base rare haul plus a high-value bonus (double-loot feeling).
    for (let i = 0; i < 2; i++) {
      grant(shelter, pick(SEALED_CRATE_CONFIG.rareMaterials, rng), 1, items);
    }
    grant(shelter, pick(SEALED_CRATE_CONFIG.surpriseBonus, rng), 1, items);
    return { ok: true, kind: 'surprise', items, techAssisted };
  }
  const damage = SEALED_CRATE_CONFIG.prankDamage;
  vitals.hp = Math.max(1, vitals.hp - damage);
  return { ok: true, kind: 'prank', prankDamage: damage, items, techAssisted };
}

/** Human-readable summary for the HUD toast. */
export function describeCrateOpen(result: CrateOpenResult): string {
  if (!result.ok) return result.reason ?? '开箱失败';
  const list = (result.items ?? [])
    .map((s) => `${ITEMS[s.itemId]?.name ?? s.itemId}×${s.qty}`)
    .join('、');
  const techTag = result.techAssisted ? '（🔧科技俘虏协助破译）' : '';
  if (result.kind === 'prank') {
    return `🦀 整蛊！箱子里蹦出一只夹人的红螃蟹，扣了 ${result.prankDamage} 点血，什么也没捞到。`;
  }
  if (result.kind === 'surprise') {
    return `🎉 意外惊喜！${techTag}密封箱开出额外珍藏：${list}（已直接入库）。`;
  }
  return `📦 拆箱成功${techTag}：${list}（已直接入库）。`;
}
