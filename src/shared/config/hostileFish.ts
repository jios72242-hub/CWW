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

export const HOSTILE_FISH: Record<HostileFishId, HostileFishDef> = {
  chainsaw_sawfish: {
    id: 'chainsaw_sawfish',
    name: '电锯鼻锯鳐',
    role: '拆家近战',
    hp: 120,
    speed: 3.15,
    damage: 10,
    attack: 'saw',
    range: 2.1,
    cooldownSec: 0,
    collisionRadius: 1.65,
    scale: 2.4,
    boss: false,
    minWave: 1,
    color: '#64748b'
  },
  mine_puffer: {
    id: 'mine_puffer',
    name: '水雷爆破河豚',
    role: '自爆突击',
    hp: 80,
    speed: 2.6,
    damage: 64,
    attack: 'explode',
    range: 2.0,
    cooldownSec: 3.6,
    collisionRadius: 1.0,
    scale: 2.0,
    boss: false,
    minWave: 2,
    color: '#ef4444'
  },
  acid_archerfish: {
    id: 'acid_archerfish',
    name: '锈蚀酸液射水鱼',
    role: '远程骚扰',
    hp: 90,
    speed: 2.2,
    damage: 11,
    attack: 'acid',
    range: 8,
    cooldownSec: 4.2,
    collisionRadius: 1.1,
    scale: 2.0,
    boss: false,
    minWave: 3,
    color: '#84cc16'
  },
  storm_manta: {
    id: 'storm_manta',
    name: '雷云风暴鳐',
    role: '气象精英',
    hp: 260,
    speed: 3.1,
    damage: 24,
    attack: 'lightning',
    range: 6,
    cooldownSec: 5.8,
    collisionRadius: 1.45,
    scale: 3.2,
    boss: false,
    minWave: 4,
    weather: 'STORM_ACTIVE',
    color: '#7c3aed'
  },
  vortex_swordfish: {
    id: 'vortex_swordfish',
    name: '涡流龙卷剑鱼',
    role: '气象精英',
    hp: 240,
    speed: 3.9,
    damage: 28,
    attack: 'waterspout',
    range: 5.2,
    cooldownSec: 6.8,
    collisionRadius: 1.2,
    scale: 2.8,
    boss: false,
    minWave: 5,
    weather: 'STORM_WARNING',
    color: '#22d3ee'
  },
  frost_hail_whale: {
    id: 'frost_hail_whale',
    name: '霜雾冰雹鲸',
    role: '气象 Boss',
    hp: 600,
    speed: 1.65,
    damage: 19,
    attack: 'frost',
    range: 7,
    cooldownSec: 4.8,
    collisionRadius: 2.1,
    scale: 4.2,
    boss: true,
    minWave: 7,
    weather: 'STORM_ACTIVE',
    color: '#bae6fd'
  }
};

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
  const hpScale = 1 + Math.max(0, wave - 1) * 0.04;
  const dmgScale = 1 + Math.max(0, wave - 1) * 0.03;
  const weatherBoost = def.weather && def.weather === weather ? 1.15 : 1;
  return {
    hp: Math.round(def.hp * hpScale),
    speed: def.speed,
    damage: def.damage * dmgScale * weatherBoost,
    cooldownSec: def.cooldownSec
  };
}
