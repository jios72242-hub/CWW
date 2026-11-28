import type { BuildingKind, ItemId, ItemStack } from '../types.ts';

export const RAFT_GRID_CONFIG = {
  minCoord: -7,
  maxCoord: 6,
  tileSizeMeters: 2.2,
  initialMin: -2,
  initialMax: 1,
  tileMaxHpLv1: 100,
  tileMaxHpLv2: 200,
  tileMaxHpLv3: 320,
  expandCost: [
    { itemId: 'driftwood', qty: 2 },
    { itemId: 'polymer_scrap', qty: 1 }
  ] as ItemStack[],
  reinforceCost: [
    { itemId: 'scrap_alloy', qty: 2 },
    { itemId: 'driftwood', qty: 1 }
  ] as ItemStack[],
  reinforceCostLv3: [
    { itemId: 'scrap_alloy', qty: 4 },
    { itemId: 'polymer_scrap', qty: 2 },
    { itemId: 'copper_coil', qty: 1 }
  ] as ItemStack[],
  repairCost: [{ itemId: 'driftwood', qty: 1 }] as ItemStack[]
} as const;

export interface BuildingLevelSpec {
  level: 1 | 2 | 3;
  upgradeCosts: ItemStack[];
  productionIntervalSec?: number;
  outputQty?: number;
  storageBonusSlots?: number;
  maxHp: number;
}

export interface BuildingDef {
  kind: BuildingKind;
  name: string;
  description: string;
  color: string;
  requiresEdgeWater: boolean;
  buildCosts: ItemStack[];
  producesItemId?: ItemId;
  consumesInput?: ItemStack;
  daylightBoost?: boolean;
  baseStorageSlots?: number;
  levels: Record<1 | 2 | 3, BuildingLevelSpec>;
}

export const BUILDINGS: Record<BuildingKind, BuildingDef> = {
  water_purifier: {
    kind: 'water_purifier',
    name: '集露净水器',
    description: '利用海风冷凝与多层滤膜周期产水，保障出海口渴补给。',
    color: '#0ea5e9',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 2 },
      { itemId: 'polymer_scrap', qty: 3 }
    ],
    producesItemId: 'water_pouch',
    daylightBoost: false,
    levels: {
      1: { level: 1, upgradeCosts: [], productionIntervalSec: 26, outputQty: 1, maxHp: 120 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 3 },
          { itemId: 'polymer_scrap', qty: 3 }
        ],
        productionIntervalSec: 18,
        outputQty: 1,
        maxHp: 170
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        productionIntervalSec: 12,
        outputQty: 2,
        maxHp: 240
      }
    }
  },
  fishing_net: {
    kind: 'fishing_net',
    name: '拦流渔网',
    description: '只能架设在木筏临海边缘，自动拦截游经木筏的海鱼。',
    color: '#fb7185',
    requiresEdgeWater: true,
    buildCosts: [
      { itemId: 'driftwood', qty: 3 },
      { itemId: 'polymer_scrap', qty: 2 }
    ],
    producesItemId: 'raw_fish',
    levels: {
      1: { level: 1, upgradeCosts: [], productionIntervalSec: 24, outputQty: 1, maxHp: 100 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'polymer_scrap', qty: 4 },
          { itemId: 'scrap_alloy', qty: 2 }
        ],
        productionIntervalSec: 16,
        outputQty: 2,
        maxHp: 150
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        productionIntervalSec: 11,
        outputQty: 2,
        maxHp: 210
      }
    }
  },
  crop_planter: {
    kind: 'crop_planter',
    name: '浮箱菜圃',
    description: '栽培耐盐海蔬，白昼日照越强生长越快，能同时补水充饥。',
    color: '#22c55e',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 4 },
      { itemId: 'polymer_scrap', qty: 2 },
      { itemId: 'seed_pack', qty: 1 }
    ],
    producesItemId: 'sea_greens',
    daylightBoost: true,
    levels: {
      1: { level: 1, upgradeCosts: [], productionIntervalSec: 32, outputQty: 1, maxHp: 110 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'driftwood', qty: 4 },
          { itemId: 'seed_pack', qty: 2 }
        ],
        productionIntervalSec: 22,
        outputQty: 2,
        maxHp: 160
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 3 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        productionIntervalSec: 15,
        outputQty: 3,
        maxHp: 220
      }
    }
  },
  salt_rack: {
    kind: 'salt_rack',
    name: '日光晒盐架',
    description: '蒸发海水凝结粗晶海盐，是腌制熏鱼和制作急救胶的关键原料。',
    color: '#f8fafc',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 3 },
      { itemId: 'scrap_alloy', qty: 1 }
    ],
    producesItemId: 'sea_salt',
    daylightBoost: true,
    levels: {
      1: { level: 1, upgradeCosts: [], productionIntervalSec: 28, outputQty: 1, maxHp: 100 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'polymer_scrap', qty: 3 },
          { itemId: 'scrap_alloy', qty: 2 }
        ],
        productionIntervalSec: 20,
        outputQty: 2,
        maxHp: 150
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        productionIntervalSec: 14,
        outputQty: 3,
        maxHp: 200
      }
    }
  },
  storage_chest: {
    kind: 'storage_chest',
    name: '密封储物舱',
    description: '扩充队伍共享仓库容积并防潮保护带回来的战利品。',
    color: '#f59e0b',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 4 },
      { itemId: 'scrap_alloy', qty: 2 }
    ],
    baseStorageSlots: 12,
    levels: {
      1: { level: 1, upgradeCosts: [], storageBonusSlots: 12, maxHp: 140 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'polymer_scrap', qty: 3 }
        ],
        storageBonusSlots: 24,
        maxHp: 210
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        storageBonusSlots: 40,
        maxHp: 300
      }
    }
  },
  gear_bench: {
    kind: 'gear_bench',
    name: '河豚整备工坊',
    description: '机械河豚增压整备台：修理及升级盐水炮/电击桨/声波炮、钩爪、气瓶与安全箱。',
    color: '#a855f7',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 3 },
      { itemId: 'scrap_alloy', qty: 3 }
    ],
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 160 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 3 },
          { itemId: 'scrap_alloy', qty: 4 }
        ],
        maxHp: 230
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 3 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        maxHp: 320
      }
    }
  },
  respawn_beacon: {
    kind: 'respawn_beacon',
    name: '电鳗归航信标',
    description: '三联青光电鳗能量水缸，绑定小队海上回归点并提升撤离读条速度。',
    color: '#22d3ee',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'copper_coil', qty: 2 },
      { itemId: 'scrap_alloy', qty: 3 }
    ],
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 180 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 3 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        maxHp: 260
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        maxHp: 350
      }
    }
  },
  defense_turret: {
    kind: 'defense_turret',
    name: 'DIY防卫炮台',
    description: 'Lv1垃圾投石机→Lv2彩虹暴风吹风炮→Lv3电鳗特斯拉塔，抵御暴风雨损耗。',
    color: '#ef4444',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'scrap_alloy', qty: 4 },
      { itemId: 'copper_coil', qty: 2 }
    ],
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 180 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        maxHp: 260
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 3 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        maxHp: 360
      }
    }
  }
};

export const BUILDING_ORDER: BuildingKind[] = [
  'water_purifier',
  'fishing_net',
  'crop_planter',
  'salt_rack',
  'storage_chest',
  'gear_bench',
  'respawn_beacon',
  'defense_turret'
];
