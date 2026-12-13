import type { ItemId } from '../types.ts';

export const TICK_RATE = 20;
export const TICK_DT = 1 / TICK_RATE;

export const TIME_CONFIG = {
  /** Number of in-game seconds elapsed per 1 real-world second */
  gameSecondsPerRealSecond: 12,
  /** Full day-night cycle length in in-game seconds (36 minutes game-time -> 180s real-time, matching BGM) */
  dayLengthGameSeconds: 2160,
  /** Total duration of one sea raid in real seconds (8 minutes) */
  raidDurationSec: 480,
  /** Channel duration inside return beacon circle to extract cleanly (0 = instant single-tap). */
  extractionChannelSec: 0,
  /** Spawn protection time in seconds */
  spawnProtectionSec: 3.0
} as const;

export const SURVIVAL_CONFIG = {
  maxHp: 100,
  maxHunger: 100,
  maxThirst: 100,
  maxStamina: 100,
  /** Base decay per in-game minute (converted via gameSecondsPerRealSecond / 60) */
  hungerDecayPerGameMin: 0.72,
  thirstDecayPerGameMin: 0.95,
  /** Additional drain multiplier while swimming/diving at sea */
  seaActivityDrainMult: 1.2,
  /** Stamina drain & regen per real second */
  staminaSprintDrainPerSec: 11,
  staminaRegenPerSec: 1.2,
  seaStaminaDrainPerSec: 0.36,
  seaDiveStaminaDrainPerSec: 0.24,
  lowStaminaThreshold: 20,
  lowStaminaSpeedMult: 0.84,
  campSleepStaminaPerSec: 22,
  campSleepHpPerSec: 6,
  campSleepMetabolismMult: 0.25,
  lowVitalsThreshold: 30,
  lowVitalsSpeedMult: 0.72,
  lowVitalsStaminaRegenMult: 0.45,
  starvationHpLossPerSec: 2.8,
  dehydrationHpLossPerSec: 3.8,
  /** Respawn vitals on shelter recovery */
  respawnHp: 80,
  respawnHunger: 65,
  respawnThirst: 65
} as const;

export const DIVING_CONFIG = {
  surfaceY: 0,
  maxDepthMeters: 38,
  /** Below this negative Y, player is treated as submerged */
  submergedThresholdY: -0.6,
  oxygenRecoverPerSec: 36,
  baseOxygenDrainPerSec: 0.95,
  depthDrainPerMeterPerSec: 0.09,
  sprintOxygenMult: 1.35,
  suffocationHpLossPerSec: 10,
  oxygenMaxByLevel: {
    1: 100,
    2: 145,
    3: 200
  } as Record<1 | 2 | 3, number>,
  oxygenDrainReductionByLevel: {
    1: 1.0,
    2: 0.85,
    3: 0.7
  } as Record<1 | 2 | 3, number>
} as const;

export const GEAR_CONFIG = {
  baseBoatSpeed: 10.5,
  baseSwimSpeed: 7.4,
  sprintMultiplier: 1.42,
  backpackSlots: 16,
  backpackMaxWeightKg: 28,
  overloadStartRatio: 0.7,
  overloadMinSpeedMult: 0.65,
  /** Configurable Secure Pod defaults */
  defaultSecurePodSlots: 1 as 0 | 1 | 2 | 3,
  securePodSlotMaxWeightKg: 3.5,
  deathDurabilityLoss: 25,
  maxDurability: 100,
  hookByLevel: {
    1: { range: 28, flySpeed: 38, reelSpeed: 26, cooldownSec: 0.45, latchRadius: 2.2 },
    2: { range: 36, flySpeed: 45, reelSpeed: 32, cooldownSec: 0.38, latchRadius: 2.4 },
    3: { range: 45, flySpeed: 52, reelSpeed: 38, cooldownSec: 0.32, latchRadius: 2.6 }
  } as Record<
    1 | 2 | 3,
    { range: number; flySpeed: number; reelSpeed: number; cooldownSec: number; latchRadius: number }
  >,
  weaponByLevel: {
    1: { damage: 22, range: 34, speed: 36, cooldownSec: 0.65 },
    2: { damage: 30, range: 38, speed: 40, cooldownSec: 0.55 },
    3: { damage: 40, range: 44, speed: 45, cooldownSec: 0.45 }
  } as Record<1 | 2 | 3, { damage: number; range: number; speed: number; cooldownSec: number }>
} as const;

/** 红色澡盆船的负重吃水与甩货博弈（设计文档模块三）。 */
export const BOAT_LOAD_CONFIG = {
  /** Load ratio where the hull starts sitting deeper. */
  draftStartRatio: 0.5,
  /** Speed multiplier at 100% load (the doc asks for -40%). */
  minSpeedMult: 0.6,
  /** Visual hull sink at 100% load, metres. */
  maxDraftMeters: 0.22,
  jettisonBoostSec: 2,
  jettisonBoostMult: 1.25,
  /** Cheap cargo that can be thrown overboard to distract a shark. */
  dropCandidates: ['driftwood', 'polymer_scrap', 'raw_fish'] as ItemId[],
  /** TTL of the floating chum/loot bag, seconds. */
  chumBagTtlSec: 25
} as const;

/** Point-targeted salvage hook: select the hook, then left-click the sea to cast. */
export const SALVAGE_CONFIG = {
  /** Radius of the grab circle centered on the clicked sea point (small and precise). */
  castRadiusMeters: 0.8,
  /**
   * Vertical tolerance from the player's current depth. The grab is a vertical cylinder under
   * the clicked point, so deep-sea loot still requires diving close to it.
   */
  verticalToleranceMeters: 4.0,
  /** Visual feedback pulse duration after a successful grab. */
  flashSec: 0.35
} as const;

/** Salvage boat hull durability. Part of incoming damage while aboard is soaked by the hull. */
export const BOAT_CONFIG = {
  maxHullHp: 140,
  hullDamageShare: 0.55,
  /** Below this hull ratio the boat bar switches to the danger skin. */
  dangerRatio: 0.35
} as const;

export interface BoatTierSpec {
  level: 1 | 2 | 3 | 4;
  name: string;
  subtitle: string;
  perkSummary: string;
  maxHullHp: number;
  hullDamageShare: number;
  speedMult: number;
  loadBonusKg: number;
  loadPenaltyReduction: number;
  ramDamage: number;
  sonarRepairPerSec: number;
  boostCooldownSec: number;
  boostDurationSec: number;
  boostSpeedMult: number;
  boostStaminaCost: number;
  sonarRadius: number;
  sonarCooldownSec: number;
  sonarDurationSec: number;
}

export const BOAT_TIER_CONFIG: Record<1 | 2 | 3 | 4, BoatTierSpec> = {
  1: {
    level: 1,
    name: '红澡盆打捞船',
    subtitle: '起步陶盆船',
    perkSummary: '基础打捞船 · 支持涡轮加速与声呐探测',
    maxHullHp: 140,
    hullDamageShare: 0.55,
    speedMult: 1.0,
    loadBonusKg: 0,
    loadPenaltyReduction: 0,
    ramDamage: 0,
    sonarRepairPerSec: 0,
    boostCooldownSec: 14,
    boostDurationSec: 2.2,
    boostSpeedMult: 1.32,
    boostStaminaCost: 6,
    sonarRadius: 65,
    sonarCooldownSec: 16,
    sonarDurationSec: 5.0
  },
  2: {
    level: 2,
    name: '双浮筒摩托打捞艇',
    subtitle: '双浮筒快艇',
    perkSummary: '双浮筒稳航：重货满载减速减轻 25%',
    maxHullHp: 220,
    hullDamageShare: 0.6,
    speedMult: 1.14,
    loadBonusKg: 10,
    loadPenaltyReduction: 0.25,
    ramDamage: 0,
    sonarRepairPerSec: 0,
    boostCooldownSec: 11,
    boostDurationSec: 2.6,
    boostSpeedMult: 1.42,
    boostStaminaCost: 6,
    sonarRadius: 95,
    sonarCooldownSec: 13,
    sonarDurationSec: 6.0
  },
  3: {
    level: 3,
    name: '铁甲废土打捞拖船',
    subtitle: '重甲破浪拖船',
    perkSummary: '装甲撞角：涡轮冲刺撞击近身鲨鱼/海盗造成 38 伤并击退',
    maxHullHp: 320,
    hullDamageShare: 0.66,
    speedMult: 1.26,
    loadBonusKg: 20,
    loadPenaltyReduction: 0.4,
    ramDamage: 38,
    sonarRepairPerSec: 0,
    boostCooldownSec: 8.5,
    boostDurationSec: 3.0,
    boostSpeedMult: 1.5,
    boostStaminaCost: 5,
    sonarRadius: 140,
    sonarCooldownSec: 10,
    sonarDurationSec: 7.0
  },
  4: {
    level: 4,
    name: '海皇级电鳗旗舰艇',
    subtitle: '电鳗旗舰战艇',
    perkSummary: '双刃撞角 62 伤 + 声呐脉冲每秒自动修复 8 船体耐久',
    maxHullHp: 440,
    hullDamageShare: 0.74,
    speedMult: 1.38,
    loadBonusKg: 34,
    loadPenaltyReduction: 0.55,
    ramDamage: 62,
    sonarRepairPerSec: 8,
    boostCooldownSec: 6.5,
    boostDurationSec: 3.6,
    boostSpeedMult: 1.62,
    boostStaminaCost: 4,
    sonarRadius: 190,
    sonarCooldownSec: 8,
    sonarDurationSec: 8.5
  }
};

export function boatTierConfig(level?: number): BoatTierSpec {
  if (level === 4) return BOAT_TIER_CONFIG[4];
  if (level === 3) return BOAT_TIER_CONFIG[3];
  if (level === 2) return BOAT_TIER_CONFIG[2];
  return BOAT_TIER_CONFIG[1];
}

/** First-run / teaching-raid tuning (see the first-run optimization brief). */
export const FIRST_RUN_CONFIG = {
  /** Every raid spawn is this far from the team beacon (outside the 10m interaction radius). */
  spawnDistanceMeters: 18,
  /** First teaching raid: hunger/thirst drain multiplier for the first N real seconds. */
  teachingDrainMult: 0.65,
  teachingDrainDurationSec: 180,
  /** First teaching raid: pirates will not aggro within this radius for this long. */
  teachingPirateSafeSec: 90,
  teachingPirateSafeRadiusMeters: 100,
  /** Teaching death grants no gear durability loss; backpack loss still applies. */
  teachingDeathDurabilityLoss: 0,
  /** Guaranteed starter loot for the first teaching raids (placed along the spawn heading). */
  starterLoot: [
    { itemId: 'polymer_scrap' as const, qty: 2, distanceMeters: 32, depthMeters: 0 },
    { itemId: 'driftwood' as const, qty: 2, distanceMeters: 40, depthMeters: 0 },
    { itemId: 'scrap_alloy' as const, qty: 2, distanceMeters: 48, depthMeters: 0 }
  ],
  /** Water purifier must be held for this long to start (client-side hold, server validates state). */
  purifierStartHoldSec: 0.8,
  /** Water purifier stores at most this many output units before OUTPUT_FULL. */
  purifierMaxStored: 10
} as const;

/** Computes normalized daylight 0..1 where 0.5 is peak noon and 0/1 is midnight. */
export function evaluateDaylight(worldTimeSec: number): number {
  const phase = (worldTimeSec % TIME_CONFIG.dayLengthGameSeconds) / TIME_CONFIG.dayLengthGameSeconds;
  const sunWave = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
  return Math.max(0.15, Math.min(1, sunWave));
}
