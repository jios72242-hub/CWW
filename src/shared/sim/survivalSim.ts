import { ITEMS } from '../config/items.ts';
import {
  DIVING_CONFIG,
  GEAR_CONFIG,
  SURVIVAL_CONFIG,
  TIME_CONFIG
} from '../config/timeAndSurvival.ts';
import type { ItemId, ItemStack, PlayerGear, PlayerInventory, PlayerVitals } from '../types.ts';
import { countItemInStacks, removeItemFromStacks } from './inventory.ts';

export interface VitalsStepResult {
  speedMultiplier: number;
  isSprinting: boolean;
  suffocating: boolean;
  starving: boolean;
  dehydrated: boolean;
  diedFromSurvival: boolean;
  deathCause: string | null;
}

/**
 * Steps player vitals (hunger, thirst, stamina, underwater oxygen, and HP consequences)
 * using scaled in-game time for survival decay and real seconds for diving/sprint.
 */
export function stepPlayerVitals(
  vitals: PlayerVitals,
  gear: PlayerGear,
  dt: number,
  opts: {
    inRaid: boolean;
    submergedDepthMeters: number;
    wantsSprint: boolean;
    isMoving: boolean;
    /** Multiplier applied to hunger/thirst decay (first-run teaching raids use 0.65). */
    drainMult?: number;
    /** True while sleeping inside the upgraded base cabin in shelter mode. */
    sleepingInCamp?: boolean;
  }
): VitalsStepResult {
  const gameMinutes = (dt * TIME_CONFIG.gameSecondsPerRealSecond) / 60;
  const activityMult =
    (opts.sleepingInCamp && !opts.inRaid
      ? SURVIVAL_CONFIG.campSleepMetabolismMult
      : opts.inRaid
        ? SURVIVAL_CONFIG.seaActivityDrainMult
        : 0.7) * (opts.drainMult ?? 1);

  vitals.hunger = Math.max(
    0,
    vitals.hunger - SURVIVAL_CONFIG.hungerDecayPerGameMin * gameMinutes * activityMult
  );
  vitals.thirst = Math.max(
    0,
    vitals.thirst - SURVIVAL_CONFIG.thirstDecayPerGameMin * gameMinutes * activityMult
  );

  const starving = vitals.hunger <= 0.001;
  const dehydrated = vitals.thirst <= 0.001;
  const lowVitals =
    vitals.hunger < SURVIVAL_CONFIG.lowVitalsThreshold ||
    vitals.thirst < SURVIVAL_CONFIG.lowVitalsThreshold;

  // Stamina drain/recovery: sea outings gradually tire the diver; sleeping in camp restores rapidly.
  const canSprint =
    !opts.sleepingInCamp && opts.wantsSprint && opts.isMoving && vitals.stamina > 2;
  if (opts.sleepingInCamp && !opts.inRaid) {
    vitals.stamina = Math.min(
      vitals.maxStamina,
      vitals.stamina + SURVIVAL_CONFIG.campSleepStaminaPerSec * dt
    );
    if (!starving && !dehydrated) {
      vitals.hp = Math.min(vitals.maxHp, vitals.hp + SURVIVAL_CONFIG.campSleepHpPerSec * dt);
    }
  } else if (opts.inRaid) {
    const diving = Math.max(0, opts.submergedDepthMeters) >= Math.abs(DIVING_CONFIG.submergedThresholdY);
    const passiveDrain =
      SURVIVAL_CONFIG.seaStaminaDrainPerSec +
      (diving ? SURVIVAL_CONFIG.seaDiveStaminaDrainPerSec : 0);
    const sprintDrain = canSprint ? SURVIVAL_CONFIG.staminaSprintDrainPerSec : 0;
    vitals.stamina = Math.max(0, vitals.stamina - (passiveDrain + sprintDrain) * dt);
  } else if (canSprint) {
    vitals.stamina = Math.max(0, vitals.stamina - SURVIVAL_CONFIG.staminaSprintDrainPerSec * dt);
  } else {
    const regenMult = lowVitals ? SURVIVAL_CONFIG.lowVitalsStaminaRegenMult : 1;
    vitals.stamina = Math.min(
      vitals.maxStamina,
      vitals.stamina + SURVIVAL_CONFIG.staminaRegenPerSec * regenMult * dt
    );
  }

  // Diving oxygen calculation
  const maxO2 = DIVING_CONFIG.oxygenMaxByLevel[gear.oxygenLevel];
  vitals.maxOxygen = maxO2;
  const depth = Math.max(0, opts.submergedDepthMeters);
  let suffocating = false;

  if (opts.inRaid && depth >= Math.abs(DIVING_CONFIG.submergedThresholdY)) {
    const gearFactor = DIVING_CONFIG.oxygenDrainReductionByLevel[gear.oxygenLevel];
    const sprintFactor = canSprint ? DIVING_CONFIG.sprintOxygenMult : 1;
    const drain =
      (DIVING_CONFIG.baseOxygenDrainPerSec + depth * DIVING_CONFIG.depthDrainPerMeterPerSec) *
      gearFactor *
      sprintFactor;
    vitals.oxygen = Math.max(0, vitals.oxygen - drain * dt);
    if (vitals.oxygen <= 0.001) {
      suffocating = true;
      vitals.hp = Math.max(0, vitals.hp - DIVING_CONFIG.suffocationHpLossPerSec * dt);
    }
  } else {
    vitals.oxygen = Math.min(maxO2, vitals.oxygen + DIVING_CONFIG.oxygenRecoverPerSec * dt);
  }

  // Starvation / dehydration HP drain
  if (starving) {
    vitals.hp = Math.max(0, vitals.hp - SURVIVAL_CONFIG.starvationHpLossPerSec * dt);
  }
  if (dehydrated) {
    vitals.hp = Math.max(0, vitals.hp - SURVIVAL_CONFIG.dehydrationHpLossPerSec * dt);
  }

  let speedMultiplier = lowVitals ? SURVIVAL_CONFIG.lowVitalsSpeedMult : 1;
  if (vitals.stamina < SURVIVAL_CONFIG.lowStaminaThreshold) {
    speedMultiplier *= SURVIVAL_CONFIG.lowStaminaSpeedMult;
  }
  if (canSprint) {
    speedMultiplier *= GEAR_CONFIG.sprintMultiplier;
  }

  let deathCause: string | null = null;
  if (vitals.hp <= 0) {
    if (suffocating) deathCause = '深潜耗尽氧气溺水';
    else if (dehydrated) deathCause = '严重脱水衰竭';
    else if (starving) deathCause = '极度饥饿力竭';
    else deathCause = '生命归零';
  }

  return {
    speedMultiplier,
    isSprinting: canSprint,
    suffocating,
    starving,
    dehydrated,
    diedFromSurvival: vitals.hp <= 0,
    deathCause
  };
}

export function useConsumableItem(params: {
  inv: PlayerInventory;
  storage: ItemStack[];
  vitals: PlayerVitals;
  itemId: ItemId;
  fromStorage: boolean;
  inRaid: boolean;
}): { ok: boolean; reason?: string } {
  const { inv, storage, vitals, itemId, fromStorage, inRaid } = params;
  const def = ITEMS[itemId];
  if (!def) return { ok: false, reason: '未知物品' };
  const isConsumable =
    def.restoreHp !== undefined ||
    def.restoreHunger !== undefined ||
    def.restoreThirst !== undefined ||
    def.restoreOxygen !== undefined ||
    def.restoreStamina !== undefined;
  if (!isConsumable) return { ok: false, reason: `${def.name}不可直接使用` };

  // Never waste a consumable on a stat that is already full: only the stats this item can
  // actually restore are considered (items may restore several at once, e.g. fish restores HP too).
  const useful =
    ((def.restoreHp ?? 0) > 0 && vitals.hp < vitals.maxHp - 0.5) ||
    ((def.restoreHunger ?? 0) > 0 && vitals.hunger < vitals.maxHunger - 0.5) ||
    ((def.restoreThirst ?? 0) > 0 && vitals.thirst < vitals.maxThirst - 0.5) ||
    ((def.restoreOxygen ?? 0) > 0 && vitals.oxygen < vitals.maxOxygen - 0.5) ||
    ((def.restoreStamina ?? 0) > 0 && vitals.stamina < vitals.maxStamina - 0.5);
  if (!useful) return { ok: false, reason: `${def.name}现在用不上（对应状态已满）` };

  if (fromStorage && inRaid) {
    return { ok: false, reason: '出海期间只能消耗随身背包或安全箱补给' };
  }

  let source: ItemStack[] | null = null;
  if (fromStorage) {
    if (countItemInStacks(storage, itemId) > 0) source = storage;
  } else {
    if (countItemInStacks(inv.backpack, itemId) > 0) source = inv.backpack;
    else if (countItemInStacks(inv.securePod, itemId) > 0) source = inv.securePod;
  }
  if (!source) return { ok: false, reason: `缺少 ${def.name}` };

  removeItemFromStacks(source, itemId, 1);

  if (def.restoreHp) vitals.hp = Math.max(0, Math.min(vitals.maxHp, vitals.hp + def.restoreHp));
  if (def.restoreHunger) {
    vitals.hunger = Math.max(0, Math.min(vitals.maxHunger, vitals.hunger + def.restoreHunger));
  }
  if (def.restoreThirst) {
    vitals.thirst = Math.max(0, Math.min(vitals.maxThirst, vitals.thirst + def.restoreThirst));
  }
  if (def.restoreOxygen) {
    vitals.oxygen = Math.max(0, Math.min(vitals.maxOxygen, vitals.oxygen + def.restoreOxygen));
  }
  if (def.restoreStamina) {
    vitals.stamina = Math.max(0, Math.min(vitals.maxStamina, vitals.stamina + def.restoreStamina));
  }
  return { ok: true };
}
