import type { BuildingKind, ItemId, ItemStack } from '../types.ts';

export const RAFT_GRID_CONFIG = {
  minCoord: -7,
  maxCoord: 6,
  tileSizeMeters: 3.0,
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
  /** Finished pieces that can wait for pickup; 10 when left out. */
  stockCap?: number;
  storageBonusSlots?: number;
  maxHp: number;
  /** Pedal generator: passive power per second with no captive on the bike. */
  powerPerSec?: number;
  /** Pedal generator: extra power per second supplied by an assigned captive. */
  captivePowerBonus?: number;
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
  /** Shown on the build card so players can plan the 1x1 adjacency puzzle. */
  comboHint?: string;
  /** Highest level this facility can reach; 3 when left out. */
  maxLevel?: 1 | 2 | 3;
  /**
   * Pure decoration: never aimed at by enemies or lightning and no cover for the deck below, so
   * cheap ornaments neither draw danger nor soak it up for the real facilities.
   */
  decor?: boolean;
  levels: Record<1 | 2 | 3, BuildingLevelSpec>;
}

export const BUILDINGS: Record<BuildingKind, BuildingDef> = {
  camp_core: {
    kind: 'camp_core',
    name: '大本营',
    description: '蓝顶双层求生总部，具有完整碰撞体积与耐久。建成后才能升级大本营与扩建基地。',
    color: '#22d3ee',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 6 },
      { itemId: 'polymer_scrap', qty: 2 }
    ],
    comboHint: '新档开局资源刚好够建大本营，先放它再发展。',
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 320 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 5 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        maxHp: 420
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        maxHp: 540
      }
    }
  },
  dormitory: {
    kind: 'dormitory',
    name: '俘虏宿舍',
    description: '俘虏居住的木屋。宿舍等级越高可容纳越多俘虏；体力不足的俘虏会自动回宿舍休息。',
    color: '#facc15',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 6 },
      { itemId: 'polymer_scrap', qty: 3 }
    ],
    comboHint: '宿舍等级决定俘虏容量，并让低体力俘虏自动休整。',
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 220 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'driftwood', qty: 4 }
        ],
        maxHp: 300
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 1 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        maxHp: 400
      }
    }
  },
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
  sea_purifier: {
    kind: 'sea_purifier',
    name: '海水净化器',
    description:
      '双柱反渗透海水淡化机组，高效产水并可接水管灌溉菜圃、鱼塘或大本营；接通电线产速额外 +45%。',
    color: '#0ea5e9',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'polymer_scrap', qty: 4 },
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'copper_coil', qty: 2 }
    ],
    producesItemId: 'water_pouch',
    daylightBoost: false,
    comboHint: '水电双端口核心设施：接通发电机电线产水 +45%，接水管可给菜圃与鱼塘供水。',
    levels: {
      1: { level: 1, upgradeCosts: [], productionIntervalSec: 28, outputQty: 2, maxHp: 175 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        productionIntervalSec: 22,
        outputQty: 3,
        maxHp: 245
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        productionIntervalSec: 16,
        outputQty: 4,
        maxHp: 330
      }
    }
  },
  eel_generator: {
    kind: 'eel_generator',
    name: '电鳗发电机',
    description:
      '玻璃蓄电舱饲养发光电鳗，无需俘虏即可稳定发电；通过电线连接炮台、海水净化器等设备可大幅提速。',
    color: '#22d3ee',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'polymer_scrap', qty: 4 },
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'copper_coil', qty: 3 },
      { itemId: 'raw_fish', qty: 2 }
    ],
    comboHint: '生物稳定供电站：接电线可为炮台(+15%攻速伤害)、净化器/农渔设施(+45%产速)供能。',
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 170, powerPerSec: 3.4 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'copper_coil', qty: 3 }
        ],
        maxHp: 235,
        powerPerSec: 5.4
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        maxHp: 320,
        powerPerSec: 8.0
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
  },
  golden_toilet: {
    kind: 'golden_toilet',
    name: '黄金马桶',
    description:
      '荒诞的镀金马桶，接上废旧管路就是全岛最贵的肥料源。与浮箱菜圃相邻时触发【有机肥力】，菜圃生长速度 +100%。',
    color: '#eab308',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 5 },
      { itemId: 'scrap_alloy', qty: 2 },
      { itemId: 'polymer_scrap', qty: 2 }
    ],
    comboHint: '相邻菜圃：有机肥力 +100% 生长',
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 150 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'driftwood', qty: 3 },
          { itemId: 'scrap_alloy', qty: 2 }
        ],
        maxHp: 210
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 3 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        maxHp: 280
      }
    }
  },
  puffer_oxygen: {
    kind: 'puffer_oxygen',
    name: '河豚造氧机',
    description:
      '把海藻和河豚气囊接进旧压缩机，产出应急氧气罐。与养鱼区相邻时触发【变异富氧】，收取鱼获有 35% 概率变异成发光变异鱼。',
    color: '#22d3ee',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'polymer_scrap', qty: 4 },
      { itemId: 'scrap_alloy', qty: 2 },
      { itemId: 'copper_coil', qty: 1 }
    ],
    producesItemId: 'oxygen_canister',
    comboHint: '相邻养鱼区：鱼获 35% 变异为发光鱼',
    levels: {
      1: {
        level: 1,
        upgradeCosts: [],
        productionIntervalSec: 46,
        outputQty: 1,
        maxHp: 130
      },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'polymer_scrap', qty: 3 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        productionIntervalSec: 38,
        outputQty: 1,
        maxHp: 180
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 1 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        productionIntervalSec: 30,
        outputQty: 1,
        maxHp: 240
      }
    }
  },
  fish_farm: {
    kind: 'fish_farm',
    name: '浮筏养鱼区',
    description:
      '围起一小片海水养鱼，稳定产出鲜海鱼。与河豚造氧机相邻时触发【变异富氧】，收鱼时 35% 变异为高价值发光变异鱼。',
    color: '#38bdf8',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 4 },
      { itemId: 'polymer_scrap', qty: 4 },
      { itemId: 'scrap_alloy', qty: 2 }
    ],
    producesItemId: 'raw_fish',
    comboHint: '相邻造氧机：变异富氧 35%',
    levels: {
      1: {
        level: 1,
        upgradeCosts: [],
        productionIntervalSec: 28,
        outputQty: 1,
        maxHp: 140
      },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'driftwood', qty: 3 },
          { itemId: 'polymer_scrap', qty: 3 }
        ],
        productionIntervalSec: 22,
        outputQty: 1,
        maxHp: 190
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 3 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        productionIntervalSec: 17,
        outputQty: 2,
        maxHp: 250
      }
    }
  },
  megaphone: {
    kind: 'megaphone',
    name: '广场舞声波大喇叭',
    description:
      '废铁喇叭接上老电视，循环播放广场舞神曲。与脚踏发电机相邻时触发【动感单车】，发电效率 +30%；同时让全岛俘虏士气缓慢回升。',
    color: '#f472b6',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'polymer_scrap', qty: 2 },
      { itemId: 'copper_coil', qty: 1 }
    ],
    comboHint: '相邻脚踏发电机：发电 +30% · 俘虏士气光环',
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 160 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 3 },
          { itemId: 'polymer_scrap', qty: 2 }
        ],
        maxHp: 220
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        maxHp: 300
      }
    }
  },
  pedal_generator: {
    kind: 'pedal_generator',
    name: '脚踏发电机',
    description:
      '锈自行车改装的发电机组，空转也能发出微弱电流；塞进一名海盗俘虏后发电量暴涨。与广场舞大喇叭相邻时触发【动感单车】，发电效率 +30%。',
    color: '#facc15',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'scrap_alloy', qty: 4 },
      { itemId: 'copper_coil', qty: 2 },
      { itemId: 'driftwood', qty: 2 }
    ],
    comboHint: '相邻大喇叭：动感单车 +30% 发电',
    levels: {
      1: {
        level: 1,
        upgradeCosts: [],
        maxHp: 160,
        powerPerSec: 2.5,
        captivePowerBonus: 5
      },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        maxHp: 220,
        powerPerSec: 3.5,
        captivePowerBonus: 6.5
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 1 },
          { itemId: 'copper_coil', qty: 3 }
        ],
        maxHp: 300,
        powerPerSec: 5,
        captivePowerBonus: 8
      }
    }
  },
  lightning_rod: {
    kind: 'lightning_rod',
    name: '铜丝避雷针',
    description:
      '用铜丝、绝缘瓷瓶和旧天线焊成的高塔。暴风雨中每 8 秒接引一次闪电，直接把电池充满；没有它，闪电会随机劈坏一座设施。',
    color: '#22d3ee',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'copper_coil', qty: 3 },
      { itemId: 'titanium_frame', qty: 1 }
    ],
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 170 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'scrap_alloy', qty: 2 }
        ],
        maxHp: 230
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        maxHp: 310
      }
    }
  },
  wok_radar: {
    kind: 'wok_radar',
    name: '旧锅盖雷达',
    description:
      '把捡来的卫星锅扣在竹竿上，接上收音机线圈。海雾/暴风雨中可在罗盘上显示海盗船的方向与距离，避免一头撞进包围圈。',
    color: '#38bdf8',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'copper_coil', qty: 2 },
      { itemId: 'polymer_scrap', qty: 2 }
    ],
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 130 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'polymer_scrap', qty: 2 }
        ],
        maxHp: 190
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 1 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        maxHp: 250
      }
    }
  },
  jellyfish_lamp: {
    kind: 'jellyfish_lamp',
    name: '发光水母灯',
    description: '浮球里养着一只发光水母，入夜把脚下的甲板照亮。纯装饰，有四种花色，建好后随时免费更换。',
    color: '#dce9ff',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 3 },
      { itemId: 'polymer_scrap', qty: 2 },
      { itemId: 'copper_coil', qty: 1 }
    ],
    maxLevel: 1,
    decor: true,
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 90 },
      2: { level: 2, upgradeCosts: [], maxHp: 90 },
      3: { level: 3, upgradeCosts: [], maxHp: 90 }
    }
  },
  sponge_filter: {
    kind: 'sponge_filter',
    name: '海绵生物过滤器',
    description:
      '海绵吸饱泥水，压板再把它挤干，替旁边的净水设施先滤掉泥沙和塑料屑。紧挨集露净水器或海水净化器才工作；淤泥箱攒满就停，收走聚酯后继续。',
    color: '#f2b84b',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 3 },
      { itemId: 'polymer_scrap', qty: 3 },
      { itemId: 'scrap_alloy', qty: 1 }
    ],
    producesItemId: 'polymer_scrap',
    comboHint: '相邻净水设施：产水 +25%，升级后 +35% / +50%',
    levels: {
      1: { level: 1, upgradeCosts: [], productionIntervalSec: 90, outputQty: 1, maxHp: 120 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 3 },
          { itemId: 'polymer_scrap', qty: 3 }
        ],
        productionIntervalSec: 75,
        outputQty: 1,
        maxHp: 170
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        productionIntervalSec: 60,
        outputQty: 1,
        maxHp: 240
      }
    }
  },
  crab_salvage: {
    kind: 'crab_salvage',
    name: '螃蟹海底拾荒站',
    description:
      '大螃蟹坐着吊笼下到海底翻找，带回浮木和聚酯，升级后还能捞到铜芯与合金。建在临海边缘，会自己转向开阔水面。',
    color: '#f0603a',
    requiresEdgeWater: true,
    buildCosts: [
      { itemId: 'driftwood', qty: 5 },
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'polymer_scrap', qty: 2 }
    ],
    // What a trip brings is rolled from CRAB_FINDS; this is only its most common find.
    producesItemId: 'driftwood',
    comboHint: '每座木筏最多 2 座 · 停船那一侧不能用',
    levels: {
      1: { level: 1, upgradeCosts: [], productionIntervalSec: 40, outputQty: 1, maxHp: 140 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        productionIntervalSec: 36,
        outputQty: 2,
        maxHp: 200
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        productionIntervalSec: 32,
        outputQty: 3,
        maxHp: 280
      }
    }
  },
  oyster_farm: {
    kind: 'oyster_farm',
    name: '牡蛎珍珠养殖架',
    description:
      '把牡蛎吊在海里慢慢养，每长成一颗珍珠，就有一只壳张开。珍珠可以跟陶婶、岑姐换物资，也能在工坊做急救胶。',
    color: '#e8dccb',
    requiresEdgeWater: true,
    buildCosts: [
      { itemId: 'driftwood', qty: 5 },
      { itemId: 'polymer_scrap', qty: 3 },
      { itemId: 'sea_salt', qty: 2 }
    ],
    producesItemId: 'pearl',
    comboHint: '珍珠可换铜芯、合金和芯片 · 停船那一侧不能用',
    levels: {
      1: { level: 1, upgradeCosts: [], productionIntervalSec: 70, outputQty: 1, stockCap: 3, maxHp: 110 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'driftwood', qty: 4 },
          { itemId: 'polymer_scrap', qty: 3 },
          { itemId: 'scrap_alloy', qty: 2 }
        ],
        productionIntervalSec: 50,
        outputQty: 1,
        stockCap: 6,
        maxHp: 160
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        productionIntervalSec: 38,
        outputQty: 1,
        stockCap: 8,
        maxHp: 220
      }
    }
  },
  otter_repair: {
    kind: 'otter_repair',
    name: '海獭维修站',
    description:
      '海獭叼着浮木板满船找活干：哪里坏得最重就先补哪里，甲板、设施和围墙都修，你出海时也不停。仓库浮木只剩 10 块就先停手。',
    color: '#8a5a3c',
    requiresEdgeWater: false,
    buildCosts: [
      { itemId: 'driftwood', qty: 8 },
      { itemId: 'scrap_alloy', qty: 2 },
      { itemId: 'polymer_scrap', qty: 2 }
    ],
    comboHint: '每座木筏 1 座 · 每次用 1 块浮木板，修 60 点耐久',
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 130 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'copper_coil', qty: 1 }
        ],
        maxHp: 180
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 1 },
          { itemId: 'copper_coil', qty: 2 },
          { itemId: 'polymer_scrap', qty: 4 }
        ],
        maxHp: 250
      }
    }
  },
  snap_cannon: {
    kind: 'snap_cannon',
    name: '枪虾冲击炮',
    description:
      '枪虾的大螯一合，冲击波把靠近的鱼群整片推开，点着引信的水雷河豚最先挨打。大浪拍来时，它还会替正前方的甲板打散一部分。',
    color: '#e8663a',
    requiresEdgeWater: true,
    buildCosts: [
      { itemId: 'driftwood', qty: 4 },
      { itemId: 'scrap_alloy', qty: 2 },
      { itemId: 'copper_coil', qty: 1 }
    ],
    comboHint: '每座木筏最多 2 座 · 停船那一侧不能用',
    levels: {
      1: { level: 1, upgradeCosts: [], maxHp: 140 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 3 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        maxHp: 200
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        maxHp: 280
      }
    }
  }
};

/** Finished pieces this facility can hold until somebody collects them. */
export function buildingStockCap(kind: BuildingKind, level: 1 | 2 | 3): number {
  return BUILDINGS[kind]?.levels[level].stockCap ?? 10;
}

/** Next level this facility can be upgraded to, or null when it is finished. */
export function nextBuildingLevel(kind: BuildingKind, level: 1 | 2 | 3): 2 | 3 | null {
  return level < (BUILDINGS[kind]?.maxLevel ?? 3) ? ((level + 1) as 2 | 3) : null;
}

export function isDecorBuilding(kind: BuildingKind): boolean {
  return BUILDINGS[kind]?.decor === true;
}

export type BuildingCategory = 'attack' | 'defense' | 'development';

export const BUILDING_CATEGORY: Record<BuildingKind, BuildingCategory> = {
  camp_core: 'development',
  dormitory: 'development',
  water_purifier: 'development',
  sea_purifier: 'development',
  fishing_net: 'development',
  crop_planter: 'development',
  salt_rack: 'development',
  storage_chest: 'development',
  gear_bench: 'development',
  respawn_beacon: 'development',
  defense_turret: 'attack',
  lightning_rod: 'defense',
  megaphone: 'defense',
  golden_toilet: 'development',
  puffer_oxygen: 'development',
  fish_farm: 'development',
  pedal_generator: 'development',
  eel_generator: 'development',
  wok_radar: 'development',
  jellyfish_lamp: 'development',
  sponge_filter: 'development',
  crab_salvage: 'development',
  oyster_farm: 'development',
  otter_repair: 'defense',
  snap_cannon: 'attack'
};

/** Grid footprint of a facility. The camp is the only 2x2 structure. */
export function buildingFootprint(kind: BuildingKind): 1 | 2 {
  return kind === 'camp_core' ? 2 : 1;
}

export function buildingCells(gx: number, gz: number, kind: BuildingKind): Array<{ gx: number; gz: number }> {
  const n = buildingFootprint(kind);
  const cells: Array<{ gx: number; gz: number }> = [];
  for (let dx = 0; dx < n; dx++) {
    for (let dz = 0; dz < n; dz++) cells.push({ gx: gx + dx, gz: gz + dz });
  }
  return cells;
}

/** World-space centre of a building anchor (camp anchor is its top-left cell). */
export function buildingCenter(
  gx: number,
  gz: number,
  kind: BuildingKind,
  tileSize: number
): { x: number; z: number } {
  const n = buildingFootprint(kind);
  return {
    x: (gx + (n - 1) * 0.5) * tileSize,
    z: (gz + (n - 1) * 0.5) * tileSize
  };
}

/** One-line player-facing purpose shown in the right-click inspector. */
export const BUILDING_SUMMARY: Record<BuildingKind, string> = {
  camp_core: '基地核心：升级后全建筑增产，并提高俘虏人口上限。',
  dormitory: '俘虏宿舍：提高居住上限，让低体力俘虏自动休息回体。',
  water_purifier: '周期产出饮用水，是出海补给的核心设施。',
  sea_purifier: '抽取海水净化，稳定供应饮用淡水。',
  eel_generator: '持续发电，为炮台和净水设施供电。',
  fishing_net: '架在临海边缘，自动拦截游过的海鱼。',
  crop_planter: '栽培海蔬，白天生长更快，可补水充饥。',
  salt_rack: '蒸发海水产盐，用于腌鱼和制作医疗凝胶。',
  storage_chest: '扩充共享仓库容量，保存战利品。',
  gear_bench: '修理并升级武器、钩爪、气瓶和安全箱。',
  respawn_beacon: '绑定海上回归点，并加快撤离读条。',
  defense_turret: '自动锁定并攻击靠近木筏的鱼群。',
  golden_toilet: '给相邻菜圃提供有机肥，生长速度 +100%。',
  puffer_oxygen: '生产应急氧气罐；相邻鱼场可产变异鱼。',
  fish_farm: '养殖鲜海鱼；邻接河豚造氧机可产变异鱼。',
  megaphone: '提升相邻发电机效率，并缓慢安抚俘虏士气。',
  pedal_generator: '人力发电，最多连接 3 台用电设施。',
  lightning_rod: '暴风雨中接引闪电充电，保护其他设施。',
  wok_radar: '雾天和暴风雨中显示海盗方向与距离。',
  jellyfish_lamp: '纯装饰灯：入夜发光，不增产也不招引鱼群。',
  sponge_filter: '给相邻净水设施预过滤，加快产水，附带攒下聚酯。',
  crab_salvage: '螃蟹下海底翻找，定时带回浮木、聚酯等废料。',
  oyster_farm: '临海养牡蛎，定时产出可以交易和入药的珍珠。',
  otter_repair: '海獭用浮木自动修补受损最重的甲板、设施和围墙。',
  snap_cannon: '冲击波推开靠近的鱼群，并替前方甲板减弱大浪。'
};

export const BUILDING_ORDER: BuildingKind[] = [  'camp_core',
  'dormitory',
  'water_purifier',
  'sea_purifier',
  'fishing_net',
  'crop_planter',
  'salt_rack',
  'storage_chest',
  'gear_bench',
  'respawn_beacon',
  'defense_turret',
  'golden_toilet',
  'puffer_oxygen',
  'fish_farm',
  'megaphone',
  'pedal_generator',
  'eel_generator',
  'lightning_rod',
  'wok_radar',
  'jellyfish_lamp',
  'sponge_filter',
  'crab_salvage',
  'oyster_farm',
  'otter_repair',
  'snap_cannon'
];
