export const TICK_RATE = 20;
export const TICK_DT = 1 / TICK_RATE;

export const TIME_CONFIG = {
  /** Number of in-game seconds elapsed per 1 real-world second */
  gameSecondsPerRealSecond: 12,
  /** Full day-night cycle length in in-game seconds (24 minutes game-time -> 120s real-time) */
  dayLengthGameSeconds: 1440,
  /** Total duration of one sea raid in real seconds (8 minutes) */
  raidDurationSec: 480,
  /** Channel duration inside return beacon circle to extract cleanly */
  extractionChannelSec: 5.0,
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
  staminaSprintDrainPerSec: 18,
  staminaRegenPerSec: 14,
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
    1: { range: 28, flySpeed: 38, reelSpeed: 26, cooldownSec: 0.35, latchRadius: 3.8 },
    2: { range: 36, flySpeed: 45, reelSpeed: 32, cooldownSec: 0.28, latchRadius: 4.4 },
    3: { range: 45, flySpeed: 52, reelSpeed: 38, cooldownSec: 0.22, latchRadius: 5.2 }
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

/** Computes normalized daylight 0..1 where 0.5 is peak noon and 0/1 is midnight. */
export function evaluateDaylight(worldTimeSec: number): number {
  const phase = (worldTimeSec % TIME_CONFIG.dayLengthGameSeconds) / TIME_CONFIG.dayLengthGameSeconds;
  const sunWave = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
  return Math.max(0.15, Math.min(1, sunWave));
}
