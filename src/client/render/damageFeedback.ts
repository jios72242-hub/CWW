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

/** Thorn damage when the fish was just bitten back by a spiked wall next to it. */
export function classifyFishHit(params: {
  nearestWallHitAgeSec: number | null;
  nearestWallDistance: number;
}): DamageNumberKind {
  const recent = params.nearestWallHitAgeSec !== null && params.nearestWallHitAgeSec <= THORN_HIT_WINDOW_SEC;
  return recent && params.nearestWallDistance <= THORN_RANGE_METERS ? 'thorn' : 'hit';
}
