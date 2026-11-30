import { addExperience, canUpgradeCamp, campUpgradeCost, xpToNextLevel } from '../config/progression.ts';
import { consumeRequiredItems, hasRequiredItems } from './inventory.ts';
import type { ShelterState } from '../types.ts';

export interface XpGainResult {
  amount: number;
  levelsGained: number;
  levelBefore: number;
  levelAfter: number;
}

export function awardShelterXp(shelter: ShelterState, amount: number): XpGainResult {
  const clean = Math.max(0, Math.floor(amount));
  const result = addExperience(shelter.progression, clean);
  return { amount: clean, ...result };
}

export function campUpgrade(shelter: ShelterState): {
  ok: boolean;
  reason?: string;
  newCampLevel?: number;
} {
  const p = shelter.progression;
  if (!canUpgradeCamp(p)) {
    if (p.campLevel >= 5) return { ok: false, reason: '大本营已升到最高等级' };
    return {
      ok: false,
      reason: `需要船长等级 ${p.campLevel * 10} 才能升级大本营（当前 Lv.${p.level}）`
    };
  }
  const costs = campUpgradeCost(p.campLevel);
  if (!hasRequiredItems(shelter.storage, costs)) {
    return { ok: false, reason: '升级材料不足，先去出海打捞' };
  }
  consumeRequiredItems(shelter.storage, costs);
  p.campLevel += 1;
  return { ok: true, newCampLevel: p.campLevel };
}

export function xpProgress(shelter: ShelterState): { current: number; next: number; ratio: number } {
  const next = xpToNextLevel(shelter.progression.level);
  return {
    current: shelter.progression.xp,
    next,
    ratio: next > 0 ? Math.min(1, shelter.progression.xp / next) : 1
  };
}
