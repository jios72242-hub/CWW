/**
 * Post-apocalyptic raft tower-defense tuning: fish waves + rogue-wave hits.
 * The shelter is a 1x1 grid raft; fishes circle in from the open sea and bite the outer deck,
 * defence turrets auto-fire, and every other wave a rogue swell smashes the perimeter.
 */
export const SHELTER_DEFENSE_CONFIG = {
  /** Grace period after the tutorial completes before the first wave countdown starts. */
  unlockDelaySec: 20,
  /** Prep time before wave 1. */
  firstPrepSec: 55,
  /** Prep time between waves. */
  nextPrepSec: 45,
  /** How long the "wave cleared" banner stays before the next prep starts. */
  clearHoldSec: 4.5,
  spawnRadiusPadding: 7,
  maxFishAlive: 26,

  fishBaseCount: 4,
  fishCountPerWave: 1.6,
  fishHpBase: 34,
  fishHpPerWave: 14,
  armorHpMult: 2.2,
  sharkHpMult: 5,
  fishSpeedBase: 2.6,
  fishSpeedPerWave: 0.07,
  maxFishSpeed: 5.6,
  fishBiteRange: 2.7,
  fishBiteIntervalSec: 1.15,
  fishBiteDamageBase: 4.5,
  fishBiteDamagePerWave: 1.05,

  turretRangeBase: 12,
  turretRangePerLevel: 3,
  turretDamageBase: 10,
  turretDamagePerLevel: 8,
  turretCooldownSec: 1.0,

  /** Rogue-wave events start from this wave onward. */
  surgeFromWave: 2,
  surgeEveryWaves: 2,
  surgeIntervalSec: 32,
  surgeWarnSec: 6,
  surgeDamage: 34,
  surgeTurretMitigationPerTurret: 0.12,
  /** Raft deck never drops below this HP from defense damage (keeps the base walkable). */
  tileFloorHp: 15,

  rewardFishBase: 1,
  rewardFishPerWave: 0.5,
  rewardPolymerBase: 1,
  rewardAlloyBase: 1,
  rewardBlueprintEveryWaves: 3
} as const;

/**
 * Fish stat scaling for a wave. Hostile fish use their design-table base stats; legacy
 * basic fish keep the lightweight wave-scaled curve.
 */
import { BASIC_FISH_BALANCE } from '../../data/balanceConfig.ts';
import type { ShelterFishKind, WeatherPhase } from '../types.ts';
import {
  HOSTILE_FISH,
  hostileFishStats,
  isHostileFishKind
} from './hostileFish.ts';

export function shelterFishStats(
  kind: ShelterFishKind,
  wave: number,
  weather: WeatherPhase = 'CLEAR',
  powerMult = 1
): {
  hp: number;
  speed: number;
  scale: number;
  collisionRadius: number;
  damageMult: number;
  attackKind:
    | 'bite'
    | 'ranged'
    | 'lunge'
    | 'ram'
    | 'saw'
    | 'explode'
    | 'acid'
    | 'lightning'
    | 'waterspout'
    | 'frost';
  attackRange: number;
  attackCooldownSec: number;
} {
  if (isHostileFishKind(kind)) {
    const def = HOSTILE_FISH[kind];
    const h = hostileFishStats(kind, wave, weather);
    return {
      hp: Math.round(h.hp * powerMult),
      speed: h.speed,
      scale: def.scale,
      collisionRadius: def.collisionRadius,
      damageMult: (h.damage / Math.max(1, SHELTER_DEFENSE_CONFIG.fishBiteDamageBase)) * powerMult,
      attackKind: def.attack,
      attackRange: def.range,
      attackCooldownSec: def.cooldownSec
    };
  }
  const cfg = SHELTER_DEFENSE_CONFIG;
  const baseHp = cfg.fishHpBase + (wave - 1) * cfg.fishHpPerWave;
  const m = BASIC_FISH_BALANCE[kind];
  return {
    hp: Math.max(1, Math.round(baseHp * m.hpMult * powerMult)),
    speed: Math.min(cfg.maxFishSpeed, cfg.fishSpeedBase + (wave - 1) * cfg.fishSpeedPerWave + m.speedAdd),
    scale: m.scale,
    collisionRadius: m.radius,
    damageMult: m.damageMult * powerMult,
    attackKind: m.attack,
    attackRange: m.range,
    attackCooldownSec: m.cooldown
  };
}
