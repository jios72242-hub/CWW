import type { FishRarity, FishSpeciesConfig, FishSpeciesId, ItemId } from '../types.ts';

export const FISH_CATALOG: Record<FishSpeciesId, FishSpeciesConfig> = {
  striped_bream: {
    id: 'striped_bream',
    name: '条纹呆头鲷',
    rarity: 'common',
    basePrice: 10,
    meatYield: 2,
    extraDrops: [],
    weight: 50,
    description: '蓝白竖纹的呆头鱼，烤鱼主力原料；鱼肉厚实，俘虏也爱吃。',
    color: '#7dd3fc'
  },
  bottle_cap_puffer: {
    id: 'bottle_cap_puffer',
    name: '瓶盖气囊河豚',
    rarity: 'uncommon',
    basePrice: 25,
    meatYield: 1,
    extraDrops: [{ itemId: 'polymer_scrap', qty: 1 }],
    weight: 25,
    description: '头顶卡着彩色瓶盖的圆河豚，气囊可以给造氧机当增压囊。',
    color: '#fbbf24'
  },
  tin_can_tuna: {
    id: 'tin_can_tuna',
    name: '铁皮罐头吞拿',
    rarity: 'uncommon',
    basePrice: 35,
    meatYield: 3,
    extraDrops: [{ itemId: 'scrap_alloy', qty: 2 }],
    weight: 15,
    description: '腰间卡着锈铁罐头环的蓝鳍吞拿，拆解必出废铁。',
    color: '#2dd4bf'
  },
  kelp_oil_belly: {
    id: 'kelp_oil_belly',
    name: '海藻油肚鱼',
    rarity: 'rare',
    basePrice: 45,
    meatYield: 2,
    extraDrops: [{ itemId: 'sea_greens', qty: 2 }],
    weight: 10,
    description: '橄榄绿、肚皮油亮的胖鱼，海藻鳍里能刮出滑溜的鱼油。',
    color: '#84cc16'
  },
  volt_eel: {
    id: 'volt_eel',
    name: '高压荧光电鳗',
    rarity: 'rare',
    basePrice: 80,
    meatYield: 1,
    extraDrops: [{ itemId: 'copper_coil', qty: 1 }],
    weight: 0,
    description: '雷暴天才会咬钩的荧光电鳗，体内生物电可以给电网补一口。',
    color: '#fde047'
  },
  bulb_angler: {
    id: 'bulb_angler',
    name: '废灯泡霓虹灯笼鱼',
    rarity: 'epic',
    basePrice: 160,
    meatYield: 1,
    extraDrops: [
      { itemId: 'glow_fish', qty: 1 },
      { itemId: 'blueprint_chip', qty: 1 }
    ],
    weight: 0,
    description: '头顶挂旧灯泡的深紫灯笼鱼，只有富氧养鱼区才能养出这种霓虹变异。',
    color: '#c084fc'
  },
  scrap_shark: {
    id: 'scrap_shark',
    name: '缺鳍废钢鲨',
    rarity: 'threat',
    basePrice: 220,
    meatYield: 6,
    extraDrops: [{ itemId: 'scrap_alloy', qty: 5 }],
    weight: 0,
    description: '背鳍缺了一块的废钢鲨，只在外海巡游；钓上来能拆出顶级鱼肉和废铁。',
    color: '#64748b'
  },
  golden_koi_king: {
    id: 'golden_koi_king',
    name: '土豪金锦鲤王',
    rarity: 'legendary',
    basePrice: 500,
    meatYield: 0,
    extraDrops: [
      { itemId: 'industrial_core', qty: 1 },
      { itemId: 'blueprint_chip', qty: 1 }
    ],
    weight: 0,
    description: '黄金马桶旁才可能养出的传说锦鲤，不能拆肉，只能收藏或换工业核心。',
    color: '#f59e0b'
  }
};

export const FISH_SPECIES_ORDER: FishSpeciesId[] = [  'striped_bream',
  'bottle_cap_puffer',
  'tin_can_tuna',
  'kelp_oil_belly',
  'volt_eel',
  'bulb_angler',
  'scrap_shark',
  'golden_koi_king'
];

export interface FishFarmBuffs {
  /** Storm active -> 25% volt eel. */
  storm: boolean;
  /** Adjacent puffer oxygen -> 35% bulb angler. */
  oxygen: boolean;
  /** Adjacent golden toilet -> 5% golden koi. */
  golden: boolean;
}

export function createEmptyFishCaught(): Record<FishSpeciesId, number> {
  return {
    striped_bream: 0,
    bottle_cap_puffer: 0,
    tin_can_tuna: 0,
    kelp_oil_belly: 0,
    volt_eel: 0,
    bulb_angler: 0,
    scrap_shark: 0,
    golden_koi_king: 0
  };
}

export interface FishRollResult {
  species: FishSpeciesId;
  mutated: boolean;
  mutation: 'oxygen' | 'golden' | 'storm' | null;
}

/**
 * Roll a farmed fish. Adjacency mutations are checked before the storm bonus, and the
 * ordinary pool uses the documented 50/25/15/10 weights.
 */
export function rollFishSpecies(
  buffs: FishFarmBuffs,
  rng: () => number = Math.random
): FishRollResult {
  if (buffs.golden && rng() < 0.05) {
    return { species: 'golden_koi_king', mutated: true, mutation: 'golden' };
  }
  if (buffs.oxygen && rng() < 0.35) {
    return { species: 'bulb_angler', mutated: true, mutation: 'oxygen' };
  }
  if (buffs.storm && rng() < 0.25) {
    return { species: 'volt_eel', mutated: true, mutation: 'storm' };
  }
  const pool: Array<{ id: FishSpeciesId; weight: number }> = [
    { id: 'striped_bream', weight: FISH_CATALOG.striped_bream.weight },
    { id: 'bottle_cap_puffer', weight: FISH_CATALOG.bottle_cap_puffer.weight },
    { id: 'tin_can_tuna', weight: FISH_CATALOG.tin_can_tuna.weight },
    { id: 'kelp_oil_belly', weight: FISH_CATALOG.kelp_oil_belly.weight }
  ];
  const total = pool.reduce((n, e) => n + e.weight, 0);
  let roll = rng() * total;
  for (const entry of pool) {
    roll -= entry.weight;
    if (roll <= 0) return { species: entry.id, mutated: false, mutation: null };
  }
  return { species: 'striped_bream', mutated: false, mutation: null };
}

/** Fish farm preview species: the mutation species when the relevant buff is present. */
export function previewFarmFishSpecies(buffs: FishFarmBuffs): FishSpeciesId {
  if (buffs.golden) return 'golden_koi_king';
  if (buffs.oxygen) return 'bulb_angler';
  if (buffs.storm) return 'volt_eel';
  return 'striped_bream';
}

export function fishDropsFor(species: FishSpeciesId): Array<{ itemId: ItemId; qty: number }> {
  const fish = FISH_CATALOG[species];
  const drops: Array<{ itemId: ItemId; qty: number }> = [];
  if (fish.meatYield > 0) drops.push({ itemId: 'raw_fish', qty: fish.meatYield });
  for (const extra of fish.extraDrops) drops.push({ itemId: extra.itemId, qty: extra.qty });
  return drops;
}

export function fishRarityColor(rarity: FishRarity): string {
  switch (rarity) {
    case 'legendary':
      return '#f59e0b';
    case 'epic':
      return '#c084fc';
    case 'rare':
      return '#38bdf8';
    case 'threat':
      return '#ef4444';
    case 'uncommon':
      return '#22c55e';
    default:
      return '#cbd5e1';
  }
}
