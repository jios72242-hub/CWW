import { PIRATE_TIER_BALANCE, SHARK_BALANCE } from '../../data/balanceConfig.ts';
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

export const PIRATE_TIERS: Record<PirateTier, PirateTierConfig> = PIRATE_TIER_BALANCE;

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
export const SHARK_CONFIG = SHARK_BALANCE;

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
