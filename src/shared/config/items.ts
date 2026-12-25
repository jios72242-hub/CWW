import type { GearKind, ItemDef, ItemId, ItemStack } from '../types.ts';

/** 未鉴定密封箱的开箱权重与产出（模块三）。 */
export const SEALED_CRATE_CONFIG = {
  rareChance: 0.6,
  surpriseChance: 0.25,
  prankChance: 0.15,
  rareMaterials: ['copper_coil', 'scrap_alloy', 'titanium_frame', 'blueprint_chip'] as ItemId[],
  surpriseBonus: ['blueprint_chip', 'titanium_frame', 'copper_coil'] as ItemId[],
  /** 红螃蟹夹人 / 漏电麻痹造成的伤害。 */
  prankDamage: 9,
  prankStunSec: 1.4
} as const;

export const ITEMS: Record<ItemId, ItemDef> = {
  driftwood: {
    id: 'driftwood',
    name: '浮木板',
    category: 'material',
    rarity: 'common',
    weightKg: 0.8,
    maxStack: 20,
    value: 6,
    color: '#d97706',
    securePodAllowed: true,
    description: '海流冲来的实心木板，扩建木筏与搭建基础木作的核心材料。'
  },
  polymer_scrap: {
    id: 'polymer_scrap',
    name: '聚酯瓶捆',
    category: 'material',
    rarity: 'common',
    weightKg: 0.6,
    maxStack: 20,
    value: 7,
    color: '#38bdf8',
    securePodAllowed: true,
    description: '高浮力回收塑料捆，可制作储水容器、浮筒与防晒雨棚。'
  },
  scrap_alloy: {
    id: 'scrap_alloy',
    name: '锈蚀合金',
    category: 'material',
    rarity: 'common',
    weightKg: 1.4,
    maxStack: 15,
    value: 14,
    color: '#94a3b8',
    securePodAllowed: true,
    description: '沉船结构撕下的金属件，用于强化建筑、整备台和船体防具。'
  },
  copper_coil: {
    id: 'copper_coil',
    name: '海缆铜芯',
    category: 'material',
    rarity: 'uncommon',
    weightKg: 1.3,
    maxStack: 12,
    value: 24,
    color: '#ea580c',
    securePodAllowed: true,
    description: '绝缘尚佳的导电铜芯，用于升级脉冲鱼叉、绞盘电机与自动弩塔。'
  },
  sea_salt: {
    id: 'sea_salt',
    name: '粗晶海盐',
    category: 'material',
    rarity: 'common',
    weightKg: 0.4,
    maxStack: 20,
    value: 11,
    color: '#f8fafc',
    securePodAllowed: true,
    description: '晒盐架结晶收得的纯正海盐，可腌制耐放熏鱼或合成急救胶。'
  },
  seed_pack: {
    id: 'seed_pack',
    name: '耐盐菜种',
    category: 'material',
    rarity: 'uncommon',
    weightKg: 0.25,
    maxStack: 15,
    value: 18,
    color: '#4ade80',
    securePodAllowed: true,
    description: '适应高湿海风的耐盐蔬果种子，放入菜圃可稳定收获鲜蔬。'
  },
  titanium_frame: {
    id: 'titanium_frame',
    name: '钛合构件',
    category: 'material',
    rarity: 'rare',
    weightKg: 2.2,
    maxStack: 8,
    value: 52,
    color: '#cbd5e1',
    securePodAllowed: true,
    description: '深水暗礁打捞出的耐压骨架，是打造三阶气瓶与防卫弩塔的必备主材。'
  },
  blueprint_chip: {
    id: 'blueprint_chip',
    name: '潮汐芯片',
    category: 'relic',
    rarity: 'rare',
    weightKg: 0.5,
    maxStack: 6,
    value: 75,
    color: '#a855f7',
    securePodAllowed: true,
    description: '密封良好的旧时代精密控制模组，可塞入安全箱并换取高阶设施升级。'
  },
  sealed_crate: {
    id: 'sealed_crate',
    name: '未鉴定密封箱',
    category: 'relic',
    rarity: 'rare',
    weightKg: 3.2,
    maxStack: 3,
    value: 55,
    color: '#f59e0b',
    securePodAllowed: true,
    description:
      '从沉没商街捞上来的黄色防水密封箱，回港后可在整备工坊拆开：60% 稀有材料、25% 意外惊喜、15% 荒诞整蛊。'
  },
  treasure_cask: {
    id: 'treasure_cask',
    name: '沉船秘匣',
    category: 'relic',
    rarity: 'rare',
    weightKg: 5.0,
    maxStack: 2,
    value: 120,
    color: '#facc15',
    securePodAllowed: false,
    description: '沉重但价值极高的加密海事箱（超过安全箱限重，必须带回回归点撤离）。'
  },
  abyssal_core: {
    id: 'abyssal_core',
    name: '深海反应核',
    category: 'relic',
    rarity: 'epic',
    weightKg: 6.0,
    maxStack: 1,
    value: 210,
    color: '#f43f5e',
    securePodAllowed: false,
    description: '沉睡在远海深水区的超高能核心，极其沉重且无法放入安全箱，是所有队伍争夺的焦距目标。'
  },
  water_pouch: {
    id: 'water_pouch',
    name: '净水袋',
    category: 'drink',
    rarity: 'common',
    weightKg: 0.45,
    maxStack: 10,
    value: 10,
    color: '#0ea5e9',
    securePodAllowed: true,
    description: '可直接饮用的过滤淡水，恢复大量口渴值与少量体力。',
    restoreThirst: 42,
    restoreStamina: 14
  },
  raw_fish: {
    id: 'raw_fish',
    name: '鲜海鱼',
    category: 'food',
    rarity: 'common',
    weightKg: 0.5,
    maxStack: 10,
    value: 9,
    color: '#fb7185',
    securePodAllowed: true,
    description: '生鲜海鱼，应急生吃能充饥但会略微口渴；制成熏鱼效果更佳。',
    restoreHunger: 18,
    restoreThirst: -4
  },
  dried_fish: {
    id: 'dried_fish',
    name: '风干鱼柳',
    category: 'food',
    rarity: 'common',
    weightKg: 0.35,
    maxStack: 12,
    value: 16,
    color: '#f59e0b',
    securePodAllowed: true,
    description: '便携耐放的鱼干，出海探索必备基础口粮。',
    restoreHunger: 32,
    restoreStamina: 10
  },
  salted_fish: {
    id: 'salted_fish',
    name: '海盐熏鱼',
    category: 'food',
    rarity: 'uncommon',
    weightKg: 0.4,
    maxStack: 10,
    value: 28,
    color: '#fb923c',
    securePodAllowed: true,
    description: '用海盐腌制熏干的高能量口粮，兼顾饱腹与生命恢复。',
    restoreHunger: 52,
    restoreHp: 14,
    restoreStamina: 25
  },
  sea_greens: {
    id: 'sea_greens',
    name: '脆嫩海蔬',
    category: 'food',
    rarity: 'common',
    weightKg: 0.3,
    maxStack: 12,
    value: 15,
    color: '#22c55e',
    securePodAllowed: true,
    description: '浮箱菜圃种植出的多汁蔬菜，同时补充饱食度与水分。',
    restoreHunger: 24,
    restoreThirst: 18,
    restoreHp: 6
  },
  glow_fish: {
    id: 'glow_fish',
    name: '发光变异鱼',
    category: 'food',
    rarity: 'rare',
    weightKg: 0.45,
    maxStack: 8,
    value: 88,
    color: '#22d3ee',
    securePodAllowed: true,
    description:
      '河豚造氧机与养鱼区相邻后养出的荧光变异鱼：肉质发光、价值极高，也能当作俘虏的高级饲料。',
    restoreHunger: 30,
    restoreThirst: 10,
    restoreHp: 18,
    restoreStamina: 22
  },
  med_gel: {
    id: 'med_gel',
    name: '海藻急救胶',
    category: 'medical',
    rarity: 'uncommon',
    weightKg: 0.35,
    maxStack: 6,
    value: 34,
    color: '#10b981',
    securePodAllowed: true,
    description: '海盐与藻类精炼的外敷内服药胶，快速回复生命与体力。',
    restoreHp: 45,
    restoreStamina: 30
  },
  oxygen_canister: {
    id: 'oxygen_canister',
    name: '应急氧气罐',
    category: 'oxygen',
    rarity: 'uncommon',
    weightKg: 0.65,
    maxStack: 4,
    value: 38,
    color: '#22d3ee',
    securePodAllowed: true,
    description: '水下高压压缩气瓶，深潜紧急时刻瞬间补满大部分氧气。',
    restoreOxygen: 75
  },
  filter_core: {
    id: 'filter_core',
    name: '净水滤芯',
    category: 'relic',
    rarity: 'rare',
    weightKg: 2.2,
    maxStack: 3,
    value: 95,
    color: '#38bdf8',
    securePodAllowed: true,
    description: '沉船净水器里拆出的高压滤芯，表面还挂着海藻；带回工坊冲洗后可以换出大量净水。'
  },
  industrial_core: {
    id: 'industrial_core',
    name: '工业核心',
    category: 'relic',
    rarity: 'epic',
    weightKg: 4.5,
    maxStack: 1,
    value: 260,
    color: '#f59e0b',
    securePodAllowed: false,
    description: '土豪金锦鲤王腹中的旧时代工业核心，黑市与陶婶都会为它开出高价。'
  },
  pearl: {
    id: 'pearl',
    name: '珍珠',
    category: 'material',
    rarity: 'uncommon',
    weightKg: 0.1,
    maxStack: 20,
    value: 22,
    color: '#f3e9dc',
    securePodAllowed: true,
    description: '牡蛎架上养出来的圆珠。陶婶和岑姐都肯拿好东西换，磨成粉还能做急救胶。'
  }
};

export interface CraftRecipe {
  id: string;
  name: string;
  description: string;
  inputs: ItemStack[];
  output: ItemStack;
}

export const CRAFT_RECIPES: CraftRecipe[] = [
  {
    id: 'craft_dried_fish',
    name: '风干鱼柳 ×2',
    description: '将鲜海鱼加工为轻量风干口粮',
    inputs: [
      { itemId: 'raw_fish', qty: 2 },
      { itemId: 'driftwood', qty: 1 }
    ],
    output: { itemId: 'dried_fish', qty: 2 }
  },
  {
    id: 'craft_salted_fish',
    name: '海盐熏鱼 ×2',
    description: '加盐腌制并熏干，高饱食兼回血',
    inputs: [
      { itemId: 'raw_fish', qty: 2 },
      { itemId: 'sea_salt', qty: 1 }
    ],
    output: { itemId: 'salted_fish', qty: 2 }
  },
  {
    id: 'craft_med_gel',
    name: '海藻急救胶 ×1',
    description: '战斗后快速修复 45 点生命值',
    inputs: [
      { itemId: 'sea_greens', qty: 1 },
      { itemId: 'sea_salt', qty: 1 },
      { itemId: 'water_pouch', qty: 1 }
    ],
    output: { itemId: 'med_gel', qty: 1 }
  },
  {
    id: 'craft_oxygen_canister',
    name: '应急氧气罐 ×1',
    description: '深海下潜保命补氧装备',
    inputs: [
      { itemId: 'polymer_scrap', qty: 2 },
      { itemId: 'scrap_alloy', qty: 1 },
      { itemId: 'copper_coil', qty: 1 }
    ],
    output: { itemId: 'oxygen_canister', qty: 1 }
  },
  {
    id: 'craft_filter_water',
    name: '滤芯净水 ×3',
    description: '冲洗沉船滤芯，快速换出三袋净水',
    inputs: [
      { itemId: 'filter_core', qty: 1 },
      { itemId: 'sea_salt', qty: 1 }
    ],
    output: { itemId: 'water_pouch', qty: 3 }
  },
  {
    id: 'craft_pearl_gel',
    name: '珍珠急救胶 ×1',
    description: '珍珠磨粉拌进海蔬，省下盐和净水',
    inputs: [
      { itemId: 'pearl', qty: 1 },
      { itemId: 'sea_greens', qty: 1 }
    ],
    output: { itemId: 'med_gel', qty: 1 }
  }
];

export interface GearUpgradeRecipe {
  kind: GearKind;
  targetLevel: 2 | 3 | 4;
  title: string;
  costs: ItemStack[];
}

export const GEAR_UPGRADE_RECIPES: GearUpgradeRecipe[] = [
  {
    kind: 'hook',
    targetLevel: 2,
    title: '双功能弹弓钩爪 Lv2',
    costs: [
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'copper_coil', qty: 2 }
    ]
  },
  {
    kind: 'hook',
    targetLevel: 3,
    title: '磁轨重型绞盘钩 Lv3',
    costs: [
      { itemId: 'titanium_frame', qty: 2 },
      { itemId: 'copper_coil', qty: 3 },
      { itemId: 'blueprint_chip', qty: 1 }
    ]
  },
  {
    kind: 'oxygen',
    targetLevel: 2,
    title: '复式潜航气瓶 Lv2',
    costs: [
      { itemId: 'polymer_scrap', qty: 4 },
      { itemId: 'scrap_alloy', qty: 2 }
    ]
  },
  {
    kind: 'oxygen',
    targetLevel: 3,
    title: '深渊循环肺 Lv3',
    costs: [
      { itemId: 'titanium_frame', qty: 2 },
      { itemId: 'blueprint_chip', qty: 1 }
    ]
  },
  {
    kind: 'weapon',
    targetLevel: 2,
    title: '高压电击船桨 Lv2',
    costs: [
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'copper_coil', qty: 3 }
    ]
  },
  {
    kind: 'weapon',
    targetLevel: 3,
    title: '广场舞声波大喇叭 Lv3',
    costs: [
      { itemId: 'titanium_frame', qty: 3 },
      { itemId: 'blueprint_chip', qty: 1 }
    ]
  },
  {
    kind: 'securePod',
    targetLevel: 2,
    title: '安全箱扩容至 2 格',
    costs: [
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'titanium_frame', qty: 1 }
    ]
  },
  {
    kind: 'securePod',
    targetLevel: 3,
    title: '安全箱扩容至 3 格',
    costs: [
      { itemId: 'titanium_frame', qty: 2 },
      { itemId: 'blueprint_chip', qty: 2 }
    ]
  },
  {
    kind: 'boat',
    targetLevel: 2,
    title: '双浮筒摩托打捞艇 Lv2（+80耐久/+10kg/+14%航速/稳航减负）',
    costs: [
      { itemId: 'driftwood', qty: 4 },
      { itemId: 'polymer_scrap', qty: 4 },
      { itemId: 'scrap_alloy', qty: 3 }
    ]
  },
  {
    kind: 'boat',
    targetLevel: 3,
    title: '铁甲废土打捞拖船 Lv3（+100耐久/+20kg/+26%航速/撞角38伤）',
    costs: [
      { itemId: 'titanium_frame', qty: 2 },
      { itemId: 'copper_coil', qty: 3 },
      { itemId: 'blueprint_chip', qty: 1 }
    ]
  },
  {
    kind: 'boat',
    targetLevel: 4,
    title: '海皇级电鳗旗舰艇 Lv4（+120耐久/+34kg/+38%航速/撞角62伤+声呐修船）',
    costs: [
      { itemId: 'titanium_frame', qty: 4 },
      { itemId: 'copper_coil', qty: 5 },
      { itemId: 'blueprint_chip', qty: 3 }
    ]
  }
];

export const GEAR_REPAIR_COST: ItemStack[] = [
  { itemId: 'driftwood', qty: 1 },
  { itemId: 'scrap_alloy', qty: 1 }
];

export const INITIAL_SHELTER_STORAGE: ItemStack[] = [
  { itemId: 'driftwood', qty: 8 },
  // Intentionally short of the 3 needed for the first water purifier, so the first
  // teaching voyage must supply at least one polymer bundle (P1-3).
  { itemId: 'polymer_scrap', qty: 2 },
  { itemId: 'scrap_alloy', qty: 3 },
  { itemId: 'water_pouch', qty: 3 },
  { itemId: 'dried_fish', qty: 3 },
  { itemId: 'seed_pack', qty: 2 }
];
