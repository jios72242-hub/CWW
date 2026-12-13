import type { ItemId, PirateFaction, PirateTier } from '../types.ts';

export interface PirateFactionConfig {
  id: PirateFaction;
  name: string;
  shortName: string;
  color: number;
  accent: number;
  sail: number;
}

export const PIRATE_FACTIONS: Record<PirateFaction, PirateFactionConfig> = {
  salt_crew: {
    id: 'salt_crew',
    name: '盐帮·蓝帆船队',
    shortName: '盐帮',
    color: 0x0e7490,
    accent: 0xfbbf24,
    sail: 0x0e7490
  },
  rust_fleet: {
    id: 'rust_fleet',
    name: '赤锈团·铁皮船队',
    shortName: '赤锈团',
    color: 0xb45309,
    accent: 0xef4444,
    sail: 0xc2410c
  }
};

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
    attackDamage: 8,
    attackCooldownSec: 2.2,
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
    attackDamage: 13,
    attackCooldownSec: 1.9,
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
    attackDamage: 19,
    attackCooldownSec: 1.6,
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
  targetMaxPirates: 6,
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
  maxHp: 180,
  speed: 7.2,
  detectRadius: 72,
  biteRange: 5.4,
  biteCooldownSec: 5.0,
  biteDamage: 3,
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
  /** Shelter storm cycle in seconds (4 min total, reduced rain/storm duty cycle) */
  shelterClearDurationSec: 185,
  shelterWarningDurationSec: 25,
  shelterActiveDurationSec: 30,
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
