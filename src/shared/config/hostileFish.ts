import { HOSTILE_FISH_BALANCE } from '../../data/balanceConfig.ts';
import type { HostileFishId, WeatherPhase } from '../types.ts';

export interface HostileFishDef {
  id: HostileFishId;
  name: string;
  role: string;
  hp: number;
  speed: number;
  /** Contact/attack damage per hit or per second depending on the attack. */
  damage: number;
  attack: 'saw' | 'explode' | 'acid' | 'lightning' | 'waterspout' | 'frost';
  range: number;
  cooldownSec: number;
  collisionRadius: number;
  scale: number;
  boss: boolean;
  /** Minimum wave before it can spawn. */
  minWave: number;
  weather?: WeatherPhase;
  color: string;
}

export const HOSTILE_FISH: Record<HostileFishId, HostileFishDef> = HOSTILE_FISH_BALANCE;

export const HOSTILE_FISH_ORDER: HostileFishId[] = [
  'chainsaw_sawfish',
  'mine_puffer',
  'acid_archerfish',
  'storm_manta',
  'vortex_swordfish',
  'frost_hail_whale'
];

export function isHostileFishKind(kind: string): kind is HostileFishId {
  return (HOSTILE_FISH_ORDER as string[]).includes(kind);
}

/** Wave HP/damage scaling; base values match the design table at wave 1. */
export function hostileFishStats(
  id: HostileFishId,
  wave: number,
  weather: WeatherPhase
): { hp: number; speed: number; damage: number; cooldownSec: number } {
  const def = HOSTILE_FISH[id];
  const hpScale = 1 + Math.max(0, wave - 1) * 0.07;
  const dmgScale = 1 + Math.max(0, wave - 1) * 0.05;
  const weatherBoost = def.weather && def.weather === weather ? 1.15 : 1;
  return {
    hp: Math.round(def.hp * hpScale),
    speed: def.speed,
    damage: def.damage * dmgScale * weatherBoost,
    cooldownSec: def.cooldownSec
  };
}
