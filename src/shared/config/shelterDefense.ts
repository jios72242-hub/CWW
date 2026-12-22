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
  maxFishAlive: 14,

  fishBaseCount: 4,
  fishCountPerWave: 1.5,
  fishHpBase: 24,
  fishHpPerWave: 9,
  armorHpMult: 2.0,
  sharkHpMult: 4.2,
  fishSpeedBase: 2.55,
  fishSpeedPerWave: 0.055,
  maxFishSpeed: 4.9,
  fishBiteRange: 2.7,
  fishBiteIntervalSec: 1.75,
  fishBiteDamageBase: 3.6,
  fishBiteDamagePerWave: 0.65,

  turretRangeBase: 12,
  turretRangePerLevel: 3,
  turretDamageBase: 10,
  turretDamagePerLevel: 8,
  turretCooldownSec: 1.0,

  // Every turret level adds one trait on top of the damage its mark takes. The extra damage is a
  // share of that shot's own damage, so power, gunner and focus-fire bonuses carry over.
  /** Lv1 junk stone: the landing splash hurts everything else this close to the mark. */
  turretSplashRadius: 2.2,
  turretSplashMult: 0.4,
  /** Lv2 gust: blows on past its mark, hurting and shoving whatever is in the lane. */
  turretGustHalfWidth: 1.2,
  turretGustPierceMeters: 5,
  turretGustPierceMult: 0.5,
  /** Shove distance for a mutant-sized fish or smaller; bigger bodies move less. */
  turretGustPushMeters: 1.8,
  turretGustPushRefRadius: 0.62,
  turretGustPushSec: 0.3,
  /** A shoved fish shrugs off further shoves for this long, so gusts can never pin it at sea. */
  turretGustImmuneSec: 2.5,
  /** Lv3 bolt: jumps on to the nearest fish, losing strength with every jump. */
  turretChainJumps: 2,
  turretChainRange: 4.5,
  turretChainMult: 0.5,
  /** How long a jumping bolt stays in the shot list, so every client gets to draw it. */
  turretChainShowSec: 0.28,

  /** Player-marked focus target: turrets always prefer it in range and hit it harder. */
  focusDamageMult: 1.5,
  focusScoreBias: 1000,

  /** Rogue swells hit the base from this captain level onward, one after another. */
  surgeFromLevel: 6,
  surgeIntervalSec: 36,
  surgeWarnSec: 6.5,
  surgeDamage: 22,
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
  const meta: Record<
    Exclude<ShelterFishKind, 'chainsaw_sawfish' | 'mine_puffer' | 'acid_archerfish' | 'storm_manta' | 'vortex_swordfish' | 'frost_hail_whale'>,
    {
      hp: number;
      speedAdd: number;
      scale: number;
      radius: number;
      damage: number;
      attack: 'bite' | 'ranged' | 'lunge' | 'ram';
      range: number;
      cooldown: number;
    }
  > = {
    darter: { hp: 0.55, speedAdd: 0.65, scale: 1.1, radius: 0.48, damage: 0.55, attack: 'bite', range: 1.55, cooldown: 1.45 },
    mutant: { hp: 1, speedAdd: 0, scale: 1.5, radius: 0.62, damage: 0.9, attack: 'bite', range: 1.75, cooldown: 1.95 },
    puffer: { hp: 1.75, speedAdd: -0.55, scale: 1.85, radius: 0.82, damage: 1.1, attack: 'ram', range: 1.9, cooldown: 2.4 },
    armor: { hp: 2.0, speedAdd: -0.7, scale: 1.9, radius: 0.85, damage: 1.15, attack: 'ram', range: 2.0, cooldown: 2.2 },
    shark: { hp: 4.2, speedAdd: -0.5, scale: 2.45, radius: 1.15, damage: 1.75, attack: 'ram', range: 2.35, cooldown: 2.4 },
    // Weather elites: only spawn while the matching weather is running.
    storm_eel: { hp: 3.1, speedAdd: 0.1, scale: 2.05, radius: 0.85, damage: 2.1, attack: 'ranged', range: 7.2, cooldown: 4.2 },
    fog_angler: { hp: 3.4, speedAdd: 0.25, scale: 2.15, radius: 0.9, damage: 2.2, attack: 'lunge', range: 5.5, cooldown: 3.8 }
  };
  const m = meta[kind];
  return {
    hp: Math.max(1, Math.round(baseHp * m.hp * powerMult)),
    speed: Math.min(cfg.maxFishSpeed, cfg.fishSpeedBase + (wave - 1) * cfg.fishSpeedPerWave + m.speedAdd),
    scale: m.scale,
    collisionRadius: m.radius,
    damageMult: m.damage * powerMult,
    attackKind: m.attack,
    attackRange: m.range,
    attackCooldownSec: m.cooldown
  };
}
