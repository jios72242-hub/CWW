import { ITEMS } from '../shared/config/items.ts';
import type {
  HostileFishId,
  ItemId,
  PirateTier,
  ShelterFishKind,
  ShelterState,
  WeatherPhase
} from '../shared/types.ts';

export type ShelterBalanceStage = 0 | 1 | 2 | 3;

export interface HostileFishBalanceEntry {
  id: HostileFishId;
  name: string;
  role: string;
  hp: number;
  speed: number;
  /** Contact/attack damage per hit or per second depending on attack type. */
  damage: number;
  attack: 'saw' | 'explode' | 'acid' | 'lightning' | 'waterspout' | 'frost';
  range: number;
  cooldownSec: number;
  collisionRadius: number;
  scale: number;
  boss: boolean;
  minWave: number;
  minStage: ShelterBalanceStage;
  weather?: WeatherPhase;
  color: string;
  killLoot: Array<{ itemId: ItemId; qty: number }>;
}

export interface BasicFishBalanceEntry {
  kind: Exclude<ShelterFishKind, HostileFishId>;
  hpMult: number;
  speedAdd: number;
  scale: number;
  radius: number;
  damageMult: number;
  attack: 'bite' | 'ranged' | 'lunge' | 'ram';
  range: number;
  cooldown: number;
  minStage: ShelterBalanceStage;
  killLoot: Array<{ itemId: ItemId; qty: number }>;
}

export interface ShelterStageBalanceRule {
  stage: ShelterBalanceStage;
  label: string;
  maxConcurrentFish: number;
  spawnIntervalSec: [number, number];
  enemyHpMult: number;
  enemyDamageMult: number;
  allowedKinds: readonly ShelterFishKind[];
}

/**
 * Combat counter-play multipliers (Task 4):
 * - Wet + Electric: soaked targets take 2.0x damage from electric/overloaded attacks.
 * - Iron Deck vs Sawfish: Tier >= 2 reinforced decks take 50% reduced damage from chainsaw sawfish.
 * - Thermal vs Frost Whale: high-heat overloaded/Lv3 turret or thermal weapon deals 2.0x to frost_hail_whale.
 * - Megaphone Interrupt: stuns telegraphing vortex_swordfish for 4.0s.
 */
export const COUNTER_MULTIPLIERS = {
  wetElectricMult: 2.0,
  wetDurationSec: 8.0,
  ironDeckVsSawfishMult: 0.5,
  thermalVsFrostWhaleMult: 2.0,
  thermalThawSec: 2.5,
  megaphoneInterruptStunSec: 4.0,
  /** Link synergies from player-wired power/water pipes */
  powerLinkTurretRateBonus: 0.12,
  waterLinkProductionBonus: 0.15
} as const;

export const HOSTILE_FISH_BALANCE: Record<HostileFishId, HostileFishBalanceEntry> = {
  chainsaw_sawfish: {
    id: 'chainsaw_sawfish',
    name: '电锯鼻锯鳐',
    role: '拆家近战',
    hp: 120,
    speed: 3.1,
    damage: 14,
    attack: 'saw',
    range: 2.1,
    cooldownSec: 0,
    collisionRadius: 1.65,
    scale: 2.4,
    boss: false,
    minWave: 1,
    minStage: 0,
    color: '#64748b',
    killLoot: [
      { itemId: 'raw_fish', qty: 1 },
      { itemId: 'scrap_alloy', qty: 1 }
    ]
  },
  mine_puffer: {
    id: 'mine_puffer',
    name: '水雷爆破河豚',
    role: '自爆突击',
    hp: 80,
    speed: 2.55,
    damage: 88,
    attack: 'explode',
    range: 2.0,
    cooldownSec: 3,
    collisionRadius: 1.0,
    scale: 2.0,
    boss: false,
    minWave: 2,
    minStage: 2,
    color: '#ef4444',
    killLoot: [
      { itemId: 'polymer_scrap', qty: 2 },
      { itemId: 'sea_salt', qty: 1 },
      { itemId: 'raw_fish', qty: 1 }
    ]
  },
  acid_archerfish: {
    id: 'acid_archerfish',
    name: '锈蚀酸液射水鱼',
    role: '远程骚扰',
    hp: 90,
    speed: 2.4,
    damage: 18,
    attack: 'acid',
    range: 8,
    cooldownSec: 2.6,
    collisionRadius: 1.1,
    scale: 2.0,
    boss: false,
    minWave: 3,
    minStage: 2,
    color: '#84cc16',
    killLoot: [
      { itemId: 'polymer_scrap', qty: 1 },
      { itemId: 'scrap_alloy', qty: 1 },
      { itemId: 'raw_fish', qty: 1 }
    ]
  },
  storm_manta: {
    id: 'storm_manta',
    name: '雷云风暴鳐',
    role: '气象精英',
    hp: 260,
    speed: 3.4,
    damage: 36,
    attack: 'lightning',
    range: 6,
    cooldownSec: 4,
    collisionRadius: 1.45,
    scale: 3.2,
    boss: false,
    minWave: 4,
    minStage: 3,
    weather: 'STORM_ACTIVE',
    color: '#7c3aed',
    killLoot: [
      { itemId: 'copper_coil', qty: 2 },
      { itemId: 'glow_fish', qty: 1 }
    ]
  },
  vortex_swordfish: {
    id: 'vortex_swordfish',
    name: '涡流龙卷剑鱼',
    role: '气象精英',
    hp: 240,
    speed: 4.3,
    damage: 44,
    attack: 'waterspout',
    range: 5.2,
    cooldownSec: 5,
    collisionRadius: 1.2,
    scale: 2.8,
    boss: false,
    minWave: 5,
    minStage: 3,
    weather: 'STORM_WARNING',
    color: '#22d3ee',
    killLoot: [
      { itemId: 'copper_coil', qty: 1 },
      { itemId: 'titanium_frame', qty: 1 }
    ]
  },
  frost_hail_whale: {
    id: 'frost_hail_whale',
    name: '霜雾冰雹鲸',
    role: '气象 Boss',
    hp: 600,
    speed: 1.8,
    damage: 34,
    attack: 'frost',
    range: 7,
    cooldownSec: 3,
    collisionRadius: 2.1,
    scale: 4.2,
    boss: true,
    minWave: 7,
    minStage: 3,
    weather: 'STORM_ACTIVE',
    color: '#bae6fd',
    killLoot: [
      { itemId: 'titanium_frame', qty: 2 },
      { itemId: 'blueprint_chip', qty: 1 },
      { itemId: 'glow_fish', qty: 1 }
    ]
  }
};

export const BASIC_FISH_BALANCE: Record<Exclude<ShelterFishKind, HostileFishId>, BasicFishBalanceEntry> = {
  darter: {
    kind: 'darter',
    hpMult: 0.55,
    speedAdd: 0.75,
    scale: 1.1,
    radius: 0.48,
    damageMult: 0.55,
    attack: 'bite',
    range: 1.55,
    cooldown: 0.85,
    minStage: 0,
    killLoot: [{ itemId: 'raw_fish', qty: 1 }]
  },
  mutant: {
    kind: 'mutant',
    hpMult: 1.0,
    speedAdd: 0,
    scale: 1.5,
    radius: 0.62,
    damageMult: 0.95,
    attack: 'bite',
    range: 1.75,
    cooldown: 1.15,
    minStage: 0,
    killLoot: [
      { itemId: 'raw_fish', qty: 1 },
      { itemId: 'driftwood', qty: 1 }
    ]
  },
  puffer: {
    kind: 'puffer',
    hpMult: 1.8,
    speedAdd: -0.55,
    scale: 1.85,
    radius: 0.82,
    damageMult: 1.15,
    attack: 'ram',
    range: 1.9,
    cooldown: 1.55,
    minStage: 1,
    killLoot: [
      { itemId: 'raw_fish', qty: 1 },
      { itemId: 'polymer_scrap', qty: 1 }
    ]
  },
  armor: {
    kind: 'armor',
    hpMult: 2.15,
    speedAdd: -0.7,
    scale: 1.9,
    radius: 0.85,
    damageMult: 1.25,
    attack: 'ram',
    range: 2.0,
    cooldown: 1.35,
    minStage: 1,
    killLoot: [
      { itemId: 'scrap_alloy', qty: 1 },
      { itemId: 'raw_fish', qty: 1 }
    ]
  },
  shark: {
    kind: 'shark',
    hpMult: 4.5,
    speedAdd: -0.5,
    scale: 2.45,
    radius: 1.15,
    damageMult: 1.95,
    attack: 'ram',
    range: 2.35,
    cooldown: 1.5,
    minStage: 2,
    killLoot: [
      { itemId: 'scrap_alloy', qty: 2 },
      { itemId: 'raw_fish', qty: 2 }
    ]
  },
  storm_eel: {
    kind: 'storm_eel',
    hpMult: 3.4,
    speedAdd: 0.15,
    scale: 2.05,
    radius: 0.85,
    damageMult: 2.4,
    attack: 'ranged',
    range: 7.2,
    cooldown: 3.1,
    minStage: 2,
    killLoot: [
      { itemId: 'copper_coil', qty: 1 },
      { itemId: 'glow_fish', qty: 1 }
    ]
  },
  fog_angler: {
    kind: 'fog_angler',
    hpMult: 3.8,
    speedAdd: 0.35,
    scale: 2.15,
    radius: 0.9,
    damageMult: 2.6,
    attack: 'lunge',
    range: 5.5,
    cooldown: 2.7,
    minStage: 2,
    killLoot: [
      { itemId: 'glow_fish', qty: 1 },
      { itemId: 'polymer_scrap', qty: 2 }
    ]
  }
};

export const SHELTER_STAGE_BALANCE: Record<ShelterBalanceStage, ShelterStageBalanceRule> = {
  0: {
    stage: 0,
    label: '破烂单木筏期',
    maxConcurrentFish: 4,
    spawnIntervalSec: [28, 38],
    enemyHpMult: 0.82,
    enemyDamageMult: 0.72,
    allowedKinds: ['darter', 'mutant', 'chainsaw_sawfish']
  },
  1: {
    stage: 1,
    label: '拼贴避风港期',
    maxConcurrentFish: 8,
    spawnIntervalSec: [22, 32],
    enemyHpMult: 1.0,
    enemyDamageMult: 0.9,
    allowedKinds: ['darter', 'mutant', 'puffer', 'armor', 'chainsaw_sawfish']
  },
  2: {
    stage: 2,
    label: '电气化浮岛期',
    maxConcurrentFish: 14,
    spawnIntervalSec: [18, 26],
    enemyHpMult: 1.16,
    enemyDamageMult: 1.05,
    allowedKinds: [
      'darter',
      'mutant',
      'puffer',
      'armor',
      'shark',
      'chainsaw_sawfish',
      'mine_puffer',
      'acid_archerfish',
      'storm_eel',
      'fog_angler'
    ]
  },
  3: {
    stage: 3,
    label: '海上钢铁要塞期',
    maxConcurrentFish: 22,
    spawnIntervalSec: [14, 22],
    enemyHpMult: 1.35,
    enemyDamageMult: 1.2,
    allowedKinds: [
      'mutant',
      'puffer',
      'armor',
      'shark',
      'chainsaw_sawfish',
      'mine_puffer',
      'acid_archerfish',
      'storm_eel',
      'fog_angler',
      'storm_manta',
      'vortex_swordfish',
      'frost_hail_whale'
    ]
  }
};

export interface PirateBalanceEntry {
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

export const PIRATE_TIER_BALANCE: Record<PirateTier, PirateBalanceEntry> = {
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

export const SHARK_BALANCE = {
  maxSharks: 2,
  maxHp: 180,
  speed: 7.2,
  detectRadius: 72,
  biteRange: 5.4,
  biteCooldownSec: 4.0,
  biteDamage: 5,
  feedSec: 5,
  feedingRadius: 4,
  minBeaconDist: 70,
  respawnIntervalSec: 40,
  killLoot: [
    { itemId: 'scrap_alloy' as ItemId, qty: 2 },
    { itemId: 'raw_fish' as ItemId, qty: 2 }
  ]
} as const;

export const REPAIR_ECONOMY_REF = {
  /** 1 driftwood (value=6) repairs ~45 HP on a raft deck tile -> ~0.133 value/HP. */
  deckRepairValuePerHp: ITEMS.driftwood.value / 45,
  /** Turrets fire scrap/electric bolts at negligible direct item cost (power is renewable). */
  ammoValuePerSecond: 0.35
} as const;

/** Maps current shelter state to visual & balance stage 0..3. */
export function getShelterStage(shelter: Pick<ShelterState, 'buildings' | 'progression'>): ShelterBalanceStage {
  const campCore = shelter.buildings.find((b) => b.kind === 'camp_core' && b.hp > 0);
  if (!campCore) return 0;
  const campLv = shelter.progression?.campLevel ?? 1;
  return Math.min(3, Math.max(1, campLv, campCore.level)) as ShelterBalanceStage;
}

export function getFishKillLoot(kind: ShelterFishKind): Array<{ itemId: ItemId; qty: number }> {
  if (kind in HOSTILE_FISH_BALANCE) {
    return HOSTILE_FISH_BALANCE[kind as HostileFishId].killLoot;
  }
  return BASIC_FISH_BALANCE[kind as Exclude<ShelterFishKind, HostileFishId>]?.killLoot ?? [
    { itemId: 'raw_fish', qty: 1 }
  ];
}

export function calcExpectedKillLootValue(kind: ShelterFishKind): number {
  return getFishKillLoot(kind).reduce(
    (sum, stack) => sum + (ITEMS[stack.itemId]?.value ?? 0) * stack.qty,
    0
  );
}

export function calcExpectedDefenseCost(kind: ShelterFishKind, combatDurationSec = 6): number {
  const isHostile = kind in HOSTILE_FISH_BALANCE;
  const rawDps = isHostile
    ? (() => {
        const h = HOSTILE_FISH_BALANCE[kind as HostileFishId];
        return h.cooldownSec > 0 ? h.damage / Math.max(1, h.cooldownSec) : h.damage * 0.5;
      })()
    : BASIC_FISH_BALANCE[kind as Exclude<ShelterFishKind, HostileFishId>].damageMult * 4.5 /
      Math.max(1, BASIC_FISH_BALANCE[kind as Exclude<ShelterFishKind, HostileFishId>].cooldown);
  // Assuming basic wooden wall / turret mitigation reduces sustained hull damage to ~35% during the engagement
  const expectedHpLoss = rawDps * combatDurationSec * 0.35;
  return (
    expectedHpLoss * REPAIR_ECONOMY_REF.deckRepairValuePerHp +
    combatDurationSec * REPAIR_ECONOMY_REF.ammoValuePerSecond
  );
}

export function calcExpectedPirateLootValue(tier: PirateTier): number {
  const def = PIRATE_TIER_BALANCE[tier];
  const totalWeight = def.drops.reduce((s, d) => s + d.weight, 0);
  if (totalWeight <= 0) return 0;
  return def.drops.reduce((sum, d) => {
    const avgQty = (d.minQty + d.maxQty) * 0.5;
    const itemVal = ITEMS[d.itemId]?.value ?? 0;
    return sum + (d.weight / totalWeight) * avgQty * itemVal;
  }, 0);
}
