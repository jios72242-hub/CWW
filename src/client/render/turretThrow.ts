/**
 * Catapult release animation, shared by the turret model (rest pose) and the shelter renderer
 * (motion). The throwing arm is modelled along its local +Y axis and swings around X:
 * negative angles hold it cocked behind the turret, positive angles throw it over the
 * front crossbar.
 */

export const TURRET_ARM_COCKED = -1.8;
export const TURRET_ARM_RELEASE = 1.0;
/** Seconds from the release frame until the arm slams into the crossbar. */
export const TURRET_SWING_SEC = 0.1;
/** Bounce on the crossbar before the arm starts to wind back. */
export const TURRET_SETTLE_SEC = 0.12;
/** Wind-back to the cocked pose; a fresh stone is loaded once it is done. */
export const TURRET_RECOCK_SEC = 0.7;

/**
 * Arm angle (radians around local X) `fireAgeSec` seconds after a throw.
 *
 * A catapult accelerates into its stop, so the swing eases in and then stops dead; the arm
 * bounces once, winds back to the cocked pose and then only creaks while it waits.
 */
export function turretArmAngle(
  fireAgeSec: number,
  animTime = 0,
  cocked = TURRET_ARM_COCKED,
  release = TURRET_ARM_RELEASE
): number {
  if (fireAgeSec < TURRET_SWING_SEC) {
    const p = Math.max(0, fireAgeSec) / TURRET_SWING_SEC;
    return cocked + (release - cocked) * p * p;
  }
  const afterSwing = fireAgeSec - TURRET_SWING_SEC;
  if (afterSwing < TURRET_SETTLE_SEC) {
    const p = afterSwing / TURRET_SETTLE_SEC;
    return release - Math.sin(p * Math.PI) * 0.16;
  }
  const afterSettle = afterSwing - TURRET_SETTLE_SEC;
  if (afterSettle < TURRET_RECOCK_SEC) {
    const p = afterSettle / TURRET_RECOCK_SEC;
    const eased = p * p * (3 - 2 * p);
    return release + (cocked - release) * eased;
  }
  return cocked + Math.sin(animTime * 1.7) * 0.025;
}

/**
 * Scale of the stone sitting in the cup: 0 while the arm is throwing or winding back, then
 * it grows back in as the next stone is loaded.
 */
export function turretStoneScale(fireAgeSec: number): number {
  const loadedAt = TURRET_SWING_SEC + TURRET_SETTLE_SEC + TURRET_RECOCK_SEC;
  if (fireAgeSec < loadedAt) return 0;
  return Math.min(1, (fireAgeSec - loadedAt) / 0.2);
}

/** Attack module a turret level fires with, matching the level name. */
export type TurretAttackKind = 'catapult' | 'blower' | 'tesla';

export function turretAttackKind(level: number): TurretAttackKind {
  return level >= 3 ? 'tesla' : level === 2 ? 'blower' : 'catapult';
}

/** Lv2 彩虹暴风吹风炮: extra turbine spin (radians) piled on the idle spin after a gust. */
export const TURRET_BLOWER_BOOST_RAD = 26;
export const TURRET_BLOWER_BOOST_SEC = 0.9;

export function turretBlowerSpinBoost(fireAgeSec: number): number {
  if (fireAgeSec <= 0) return 0;
  return TURRET_BLOWER_BOOST_RAD * (1 - Math.exp(-fireAgeSec / TURRET_BLOWER_BOOST_SEC));
}

import { getTurretAttackKey, type AttackModelKey } from './attackModels.ts';

/** Lv3 电鳗特斯拉塔: discharge intensity, 1 on the release frame and gone in under half a second. */
export const TURRET_TESLA_DISCHARGE_SEC = 0.45;

export function turretTeslaDischarge(fireAgeSec: number): number {
  if (fireAgeSec < 0) return 0;
  return Math.max(0, 1 - fireAgeSec / TURRET_TESLA_DISCHARGE_SEC);
}

export interface TurretProjectileSpec {
  kind: TurretAttackKind;
  assetKey: AttackModelKey;
  scale: number;
  spinSpeed: number;
  tumbleSpeed: number;
  trailColorHex: number;
  impactColorHex: number;
}

export const TURRET_PROJECTILE_SPECS: Record<TurretAttackKind, TurretProjectileSpec> = {
  catapult: {
    kind: 'catapult',
    assetKey: getTurretAttackKey('catapult'),
    scale: 0.92,
    spinSpeed: 6.5,
    tumbleSpeed: 8.5,
    trailColorHex: 0xb45309,
    impactColorHex: 0x7dd3fc
  },
  blower: {
    kind: 'blower',
    assetKey: getTurretAttackKey('blower'),
    scale: 1.08,
    spinSpeed: 18.0,
    // The vortex points where it blows: it spins around its own axis but never tumbles.
    tumbleSpeed: 0,
    trailColorHex: 0x7dd3fc,
    impactColorHex: 0xe0f2fe
  },
  tesla: {
    kind: 'tesla',
    assetKey: getTurretAttackKey('tesla'),
    scale: 0.96,
    spinSpeed: 22.0,
    tumbleSpeed: 14.0,
    trailColorHex: 0x22d3ee,
    impactColorHex: 0xfde047
  }
};

export function getTurretProjectileSpec(
  kindOrLevel: TurretAttackKind | number
): TurretProjectileSpec {
  const kind: TurretAttackKind =
    typeof kindOrLevel === 'number' ? turretAttackKind(kindOrLevel) : kindOrLevel;
  return TURRET_PROJECTILE_SPECS[kind];
}
