import type {
  BuildingKind,
  ItemStack,
  ShelterProgression,
  ShelterState
} from '../types.ts';

export const PROGRESSION_CONFIG = {
  maxLevel: 60,
  maxCampLevel: 5,
  /** Big camp 2 unlocks at captain 10, camp 3 at 20, etc. */
  campLevelStep: 10,
  /** Extra gear durability per big-camp tier. */
  durabilityPerCampLevel: 22,
  /** Enemy HP/damage boost per big-camp tier. */
  enemyPowerPerCampLevel: 0.16,
  /** Small extra enemy power from captain levels, so late levels still matter. */
  enemyPowerPerCaptainLevel: 0.006
} as const;

/** Requirement is intentionally super-linear: early levels are quick, later ones are a grind. */
export function xpToNextLevel(level: number): number {
  if (level >= PROGRESSION_CONFIG.maxLevel) return 0;
  return Math.round(55 + level * 26 + Math.pow(level, 1.52) * 8);
}

export function addExperience(
  progression: ShelterProgression,
  amount: number
): { levelsGained: number; levelBefore: number; levelAfter: number } {
  const levelBefore = progression.level;
  const clean = Math.max(0, Math.floor(amount));
  progression.totalXp += clean;
  progression.xp += clean;
  let guard = 0;
  while (
    progression.level < PROGRESSION_CONFIG.maxLevel &&
    progression.xp >= xpToNextLevel(progression.level) &&
    guard++ < 200
  ) {
    progression.xp -= xpToNextLevel(progression.level);
    progression.level += 1;
  }
  if (progression.level >= PROGRESSION_CONFIG.maxLevel) progression.xp = 0;
  return {
    levelsGained: progression.level - levelBefore,
    levelBefore,
    levelAfter: progression.level
  };
}

export function campUpgradeRequirement(campLevel: number): number {
  return campLevel * PROGRESSION_CONFIG.campLevelStep;
}

export function canUpgradeCamp(progression: ShelterProgression): boolean {
  if (progression.campLevel >= PROGRESSION_CONFIG.maxCampLevel) return false;
  return progression.level >= campUpgradeRequirement(progression.campLevel);
}

export const CAMP_UPGRADE_COSTS: Record<number, ItemStack[]> = {
  1: [
    { itemId: 'driftwood', qty: 40 },
    { itemId: 'polymer_scrap', qty: 20 },
    { itemId: 'scrap_alloy', qty: 10 }
  ],
  2: [
    { itemId: 'driftwood', qty: 70 },
    { itemId: 'scrap_alloy', qty: 35 },
    { itemId: 'copper_coil', qty: 12 }
  ],
  3: [
    { itemId: 'scrap_alloy', qty: 70 },
    { itemId: 'copper_coil', qty: 30 },
    { itemId: 'blueprint_chip', qty: 2 }
  ],
  4: [
    { itemId: 'scrap_alloy', qty: 120 },
    { itemId: 'copper_coil', qty: 45 },
    { itemId: 'blueprint_chip', qty: 5 },
    { itemId: 'industrial_core', qty: 1 }
  ]
};

export function campUpgradeCost(campLevel: number): ItemStack[] {
  return CAMP_UPGRADE_COSTS[campLevel] ?? [];
}

export function maxDurabilityForCamp(campLevel: number, base = 100): number {
  return base + Math.max(0, campLevel - 1) * PROGRESSION_CONFIG.durabilityPerCampLevel;
}

export function enemyPowerMultiplier(shelter: ShelterState): number {
  const p = shelter.progression;
  return (
    1 +
    Math.max(0, p.campLevel - 1) * PROGRESSION_CONFIG.enemyPowerPerCampLevel +
    Math.max(0, p.level - 1) * PROGRESSION_CONFIG.enemyPowerPerCaptainLevel
  );
}

/** XP payouts. Tuned so the first big-camp unlock is reachable in a normal session. */
export const XP_REWARD = {
  salvagePerItem: 2,
  rareSalvageBonus: 2,
  harvestPerItem: 1,
  fishKill: 9,
  waveClear: 25,
  pirateKillBase: 14,
  extractionBase: 12,
  extractionValueDivisor: 30,
  explorationRaid: 12
} as const;

export function xpForSalvage(rarity: string, qty: number): number {
  const bonus = rarity === 'rare' || rarity === 'epic' || rarity === 'legendary' ? 2 : 0;
  return Math.max(1, Math.round(qty * (XP_REWARD.salvagePerItem + bonus)));
}

export function xpForPirateKill(tier: number): number {
  return XP_REWARD.pirateKillBase * Math.max(1, tier);
}

/**
 * Progressive building eligibility. The captain level is the main gate; the two late
 * utility buildings also require a bigger camp so the camp tier matters.
 */
export const BUILDING_UNLOCKS: Record<BuildingKind, { level: number; campLevel: number }> = {
  camp_core: { level: 1, campLevel: 1 },
  dormitory: { level: 1, campLevel: 1 },
  water_purifier: { level: 1, campLevel: 1 },
  sea_purifier: { level: 3, campLevel: 1 },
  crop_planter: { level: 1, campLevel: 1 },
  storage_chest: { level: 1, campLevel: 1 },
  fishing_net: { level: 2, campLevel: 1 },
  gear_bench: { level: 2, campLevel: 1 },
  defense_turret: { level: 2, campLevel: 1 },
  salt_rack: { level: 3, campLevel: 1 },
  respawn_beacon: { level: 3, campLevel: 1 },
  eel_generator: { level: 3, campLevel: 1 },
  pedal_generator: { level: 4, campLevel: 1 },
  golden_toilet: { level: 4, campLevel: 1 },
  puffer_oxygen: { level: 5, campLevel: 1 },
  fish_farm: { level: 6, campLevel: 1 },
  megaphone: { level: 7, campLevel: 1 },
  lightning_rod: { level: 9, campLevel: 2 },
  wok_radar: { level: 12, campLevel: 2 }
};

export function buildingUnlock(kind: BuildingKind): { level: number; campLevel: number } {
  return BUILDING_UNLOCKS[kind] ?? { level: 1, campLevel: 1 };
}

export function isBuildingUnlocked(kind: BuildingKind, progression: ShelterProgression): boolean {
  const req = buildingUnlock(kind);
  return progression.level >= req.level && progression.campLevel >= req.campLevel;
}

export function buildingUnlockText(kind: BuildingKind): string {
  const req = buildingUnlock(kind);
  if (req.campLevel > 1) return `Lv.${req.level} + 大本营 Lv.${req.campLevel} 解锁`;
  return `Lv.${req.level} 解锁`;
}

/** Building Lv2/Lv3 upgrade gates. Lv3 requires the second big-camp tier. */
export function buildingUpgradeRequirement(nextLevel: 2 | 3): {
  level: number;
  campLevel: number;
} {
  return nextLevel === 2
    ? { level: 6, campLevel: 1 }
    : { level: 16, campLevel: 3 };
}

export function canUpgradeBuildingLevel(
  progression: ShelterProgression,
  nextLevel: 2 | 3
): boolean {
  const req = buildingUpgradeRequirement(nextLevel);
  return progression.level >= req.level && progression.campLevel >= req.campLevel;
}

export function buildingUpgradeRequirementText(nextLevel: 2 | 3): string {
  const req = buildingUpgradeRequirement(nextLevel);
  return `Lv.${req.level} + 大本营 Lv.${req.campLevel}`;
}

export type GearUnlockKind = 'hook' | 'oxygen' | 'weapon' | 'securePod' | 'boat';

const GEAR_LEVEL_GATES: Record<string, { level: number; campLevel: number }> = {
  'hook:2': { level: 3, campLevel: 1 },
  'hook:3': { level: 9, campLevel: 2 },
  'oxygen:2': { level: 2, campLevel: 1 },
  'oxygen:3': { level: 8, campLevel: 1 },
  'weapon:2': { level: 4, campLevel: 1 },
  'weapon:3': { level: 10, campLevel: 2 },
  'securePod:2': { level: 5, campLevel: 1 },
  'securePod:3': { level: 12, campLevel: 2 },
  'boat:2': { level: 3, campLevel: 1 },
  'boat:3': { level: 9, campLevel: 2 },
  'boat:4': { level: 16, campLevel: 3 }
};

export function gearUnlockRequirement(
  kind: GearUnlockKind,
  targetLevel: 2 | 3 | 4
): { level: number; campLevel: number } {
  return GEAR_LEVEL_GATES[`${kind}:${targetLevel}`] ?? { level: 1, campLevel: 1 };
}

export function canUpgradeGear(
  progression: ShelterProgression,
  kind: GearUnlockKind,
  targetLevel: 2 | 3 | 4
): boolean {
  const req = gearUnlockRequirement(kind, targetLevel);
  return progression.level >= req.level && progression.campLevel >= req.campLevel;
}

export function gearUnlockText(kind: GearUnlockKind, targetLevel: 2 | 3 | 4): string {
  const req = gearUnlockRequirement(kind, targetLevel);
  return req.campLevel > 1
    ? `Lv.${req.level} + 大本营 Lv.${req.campLevel} 解锁`
    : `Lv.${req.level} 解锁`;
}

export function createInitialProgression(): ShelterProgression {
  return { level: 1, xp: 0, totalXp: 0, campLevel: 1 };
}
