import type { ItemId, PirateTier } from '../types.ts';

export interface PirateTierConfig {
  tier: PirateTier;
  name: string;
  maxHp: number;
  speed: number;
  detectRadius: number;
  chaseMaxRadius: number;
  attackRadius: number;
  attackDamage: number;
  attackCooldownSec: number;
  projectileSpeed: number;
  minBeaconDist: number;
  drops: Array<{ itemId: ItemId; minQty: number; maxQty: number; weight: number }>;
}

export const PIRATE_TIERS: Record<PirateTier, PirateTierConfig> = {
  1: {
    tier: 1,
    name: '黑鳍斥候艇',
    maxHp: 60,
    speed: 7.4,
    detectRadius: 28,
    chaseMaxRadius: 56,
    attackRadius: 19,
    attackDamage: 12,
    attackCooldownSec: 1.8,
    projectileSpeed: 24,
    minBeaconDist: 60,
    drops: [
      { itemId: 'scrap_alloy', minQty: 1, maxQty: 2, weight: 40 },
      { itemId: 'polymer_scrap', minQty: 1, maxQty: 2, weight: 30 },
      { itemId: 'dried_fish', minQty: 1, maxQty: 1, weight: 30 }
    ]
  },
  2: {
    tier: 2,
    name: '铁锈劫掠艇',
    maxHp: 105,
    speed: 8.4,
    detectRadius: 34,
    chaseMaxRadius: 68,
    attackRadius: 23,
    attackDamage: 18,
    attackCooldownSec: 1.5,
    projectileSpeed: 28,
    minBeaconDist: 130,
    drops: [
      { itemId: 'copper_coil', minQty: 1, maxQty: 2, weight: 35 },
      { itemId: 'scrap_alloy', minQty: 2, maxQty: 3, weight: 30 },
      { itemId: 'med_gel', minQty: 1, maxQty: 1, weight: 20 },
      { itemId: 'titanium_frame', minQty: 1, maxQty: 1, weight: 15 }
    ]
  },
  3: {
    tier: 3,
    name: '裂浪重炮艇',
    maxHp: 170,
    speed: 9.2,
    detectRadius: 40,
    chaseMaxRadius: 80,
    attackRadius: 27,
    attackDamage: 25,
    attackCooldownSec: 1.25,
    projectileSpeed: 32,
    minBeaconDist: 205,
    drops: [
      { itemId: 'titanium_frame', minQty: 1, maxQty: 2, weight: 35 },
      { itemId: 'blueprint_chip', minQty: 1, maxQty: 1, weight: 30 },
      { itemId: 'treasure_cask', minQty: 1, maxQty: 1, weight: 20 },
      { itemId: 'oxygen_canister', minQty: 1, maxQty: 1, weight: 15 }
    ]
  }
};

export const PIRATE_SPAWN_CONFIG = {
  targetMaxPirates: 9,
  respawnIntervalSec: 14,
  patrolRadius: 24,
  minDistanceFromBeacon: 55
} as const;

/** Non-lethal pirate capture tuning ("抓壮丁" loop). */
export const PIRATE_CAPTURE_CONFIG = {
  /** Damage that leaves a pirate at or below this HP share stuns it instead of sinking it. */
  stunHpPct: 0.2,
  /** How long the stunned pirate splashes, hook-capturable, before it flees. */
  stunSec: 12,
  /** HP share restored when a stunned pirate escapes. */
  recoveryHpPct: 0.3,
  /** Hook catch radius (meters) around the claw landing point. */
  hookCatchRadius: 3.2
} as const;

/** Large sharks that patrol deep water and chase overloaded salvage boats (Module 3). */
export const SHARK_CONFIG = {
  /** Total sharks maintained per raid (non-teaching). */
  maxSharks: 2,
  speed: 7.2,
  detectRadius: 72,
  biteRange: 5.4,
  biteCooldownSec: 2.8,
  biteDamage: 13,
  feedSec: 5,
  feedingRadius: 4,
  minBeaconDist: 70,
  respawnIntervalSec: 40
} as const;

export const STORM_CONFIG = {
  /** At remaining <= 180s (after 5 min), storm warning begins */
  raidWarningTriggerRemainingSec: 180,
  /** Warning lasts 45s, then active storm spans final 135s */
  warningDurationSec: 45,
  /** Shelter storm cycle in seconds */
  shelterClearDurationSec: 150,
  shelterWarningDurationSec: 30,
  shelterActiveDurationSec: 45,
  /** Effects during active storm */
  moveSpeedMultiplier: 0.76,
  hookLatchMultiplier: 0.95,
  seaHullDamagePerSec: 1.25,
  shelterOuterTileDamagePerSec: 0.65,
  turretMitigationPerTurret: 0.25,
  fogBoost: 1.85
} as const;

export const MULTIPLAYER_CONFIG = {
  maxPlayersPerShelter: 4,
  maxPlayersPerRaid: 12,
  /** Area-of-interest culling radius (meters) sent by authoritative server */
  aoiRadiusMeters: 165,
  /** Snapshot broadcast interval in ms (20Hz = 50ms) */
  snapshotIntervalMs: 50,
  /** Server lag-compensation history window in ms */
  maxLagCompMs: 250,
  /** Max allowed speed margin before anti-cheat clamps */
  speedCheatTolerance: 1.15,
  /** Max interaction distance for loot pickup */
  pickupMaxDistanceMeters: 10.5
} as const;
