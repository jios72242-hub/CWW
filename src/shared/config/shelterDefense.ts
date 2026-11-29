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

/** Fish stat scaling for a wave. */
export function shelterFishStats(kind: 'mutant' | 'armor' | 'shark', wave: number): {
  hp: number;
  speed: number;
  scale: number;
} {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const baseHp = cfg.fishHpBase + (wave - 1) * cfg.fishHpPerWave;
  const mult = kind === 'shark' ? cfg.sharkHpMult : kind === 'armor' ? cfg.armorHpMult : 1;
  return {
    hp: Math.round(baseHp * mult),
    speed: Math.min(
      cfg.maxFishSpeed,
      cfg.fishSpeedBase + (wave - 1) * cfg.fishSpeedPerWave + (kind === 'shark' ? -0.5 : kind === 'armor' ? -0.7 : 0)
    ),
    scale: kind === 'shark' ? 3.1 : kind === 'armor' ? 2.15 : 1.75
  };
}
