/** Colour classes of the pooled damage numbers. */
export type DamageNumberKind = 'hit' | 'crit' | 'thorn' | 'crab';

/** A boat ram resets the rammer's cooldown to 0.6s; anything above this is a strike from the last ticks. */
export const RAM_FRESH_COOLDOWN_SEC = 0.45;
export const RAM_RANGE_METERS = 3.8;
export const THORN_HIT_WINDOW_SEC = 0.35;
export const THORN_RANGE_METERS = 3.4;

/** Crit (eel ram) when a fresh boat ram is in range of the victim, otherwise a normal hit. */
export function classifyEnemyHit(params: {
  ramCooldownSec?: number;
  distanceToRammer: number;
}): DamageNumberKind {
  const fresh = (params.ramCooldownSec ?? 0) > RAM_FRESH_COOLDOWN_SEC;
  return fresh && params.distanceToRammer <= RAM_RANGE_METERS ? 'crit' : 'hit';
}

import type { EnemyAttackKind } from './attackModels.ts';

/** Thorn damage when the fish was just bitten back by a spiked wall next to it. */
export function classifyFishHit(params: {
  nearestWallHitAgeSec: number | null;
  nearestWallDistance: number;
}): DamageNumberKind {
  const recent = params.nearestWallHitAgeSec !== null && params.nearestWallHitAgeSec <= THORN_HIT_WINDOW_SEC;
  return recent && params.nearestWallDistance <= THORN_RANGE_METERS ? 'thorn' : 'hit';
}

export type AttackImpactKey =
  | EnemyAttackKind
  | 'weapon_lv1'
  | 'weapon_lv2'
  | 'weapon_lv3'
  | 'turret_catapult'
  | 'turret_blower'
  | 'turret_tesla'
  | 'pirate_shot';

export interface AttackImpactStyle {
  burstColorHex: number;
  ringColorHex: number;
  ringRadius: number;
  ringLifeSec: number;
  burstCount: number;
}

export const ATTACK_IMPACT_STYLES: Record<AttackImpactKey, AttackImpactStyle> = {
  bite: { burstColorHex: 0xf87171, ringColorHex: 0xef4444, ringRadius: 1.5, ringLifeSec: 0.34, burstCount: 8 },
  ranged: { burstColorHex: 0xfde047, ringColorHex: 0x22d3ee, ringRadius: 1.7, ringLifeSec: 0.36, burstCount: 9 },
  lunge: { burstColorHex: 0xc084fc, ringColorHex: 0x38bdf8, ringRadius: 1.9, ringLifeSec: 0.38, burstCount: 10 },
  ram: { burstColorHex: 0xfb923c, ringColorHex: 0xe0f2fe, ringRadius: 2.3, ringLifeSec: 0.42, burstCount: 12 },
  saw: { burstColorHex: 0xf97316, ringColorHex: 0xfacc15, ringRadius: 1.8, ringLifeSec: 0.34, burstCount: 10 },
  explode: { burstColorHex: 0xff7a45, ringColorHex: 0xfef08a, ringRadius: 4.2, ringLifeSec: 0.55, burstCount: 20 },
  acid: { burstColorHex: 0xa3e635, ringColorHex: 0x65a30d, ringRadius: 2.2, ringLifeSec: 0.46, burstCount: 11 },
  lightning: { burstColorHex: 0xfde047, ringColorHex: 0x67e8f9, ringRadius: 2.8, ringLifeSec: 0.48, burstCount: 14 },
  waterspout: { burstColorHex: 0x67e8f9, ringColorHex: 0x3ecfe8, ringRadius: 2.9, ringLifeSec: 0.52, burstCount: 12 },
  frost: { burstColorHex: 0xbae6fd, ringColorHex: 0xe0f2fe, ringRadius: 2.6, ringLifeSec: 0.52, burstCount: 12 },
  weapon_lv1: { burstColorHex: 0x7fe7ff, ringColorHex: 0x3ecfe8, ringRadius: 2.1, ringLifeSec: 0.42, burstCount: 10 },
  weapon_lv2: { burstColorHex: 0xffe95a, ringColorHex: 0x22d3ee, ringRadius: 2.4, ringLifeSec: 0.44, burstCount: 12 },
  weapon_lv3: { burstColorHex: 0xc084fc, ringColorHex: 0xf472b6, ringRadius: 3.4, ringLifeSec: 0.5, burstCount: 14 },
  turret_catapult: { burstColorHex: 0xe0f2fe, ringColorHex: 0x7dd3fc, ringRadius: 2.4, ringLifeSec: 0.42, burstCount: 9 },
  turret_blower: { burstColorHex: 0xffffff, ringColorHex: 0xe0f2fe, ringRadius: 3.0, ringLifeSec: 0.5, burstCount: 10 },
  turret_tesla: { burstColorHex: 0xfde047, ringColorHex: 0x22d3ee, ringRadius: 2.6, ringLifeSec: 0.45, burstCount: 14 },
  pirate_shot: { burstColorHex: 0xff6a3c, ringColorHex: 0xfb923c, ringRadius: 2.4, ringLifeSec: 0.44, burstCount: 11 }
};

export function getAttackImpactStyle(kind: AttackImpactKey): AttackImpactStyle {
  return ATTACK_IMPACT_STYLES[kind];
}
