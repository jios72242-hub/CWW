import type { BarricadeSide, ItemStack, WallFootprint, WallKind } from '../types.ts';

/**
 * Modular 1x1 defensive walls, modelled on the four assets of the fence-design sheet:
 *  1. Scrap Driftwood Seawall        —— 整格木托板防波墙（占 1 个甲板格）
 *  2. Reinforced Metal & Barrel Wall —— 竖立废铁墙，只占甲板格外侧的一半（半个甲板格）
 *  3. Heavy Armor & Spike Fortress   —— 重装尖刺堡垒，同样只占半个甲板格
 *  4. Spiked Water Obstacle          —— 直接漂在海面上的拒马浮障（占 1 个水格）
 *
 * The coral breakwater stands in the water as well. It takes rogue waves and bites for the plate
 * behind it, neither slows nor hurts anything, and grows back by itself instead of being repaired.
 *
 * Every wall carries hit points, a solid collision volume and a spike/barbed-wire reflect ratio
 * (`reflectRatio`) so biting fish are hurt back while they chew on it.
 */

export interface WallLevelSpec {
  level: 1 | 2 | 3;
  upgradeCosts: ItemStack[];
  maxHp: number;
  /** Share of the damage absorbed by the wall that is reflected onto the attacker. */
  reflectRatio: number;
  /** Flat extra damage per absorbed hit (spikes bite back even against tiny nibbles). */
  reflectFlat: number;
  /** Water obstacles only: movement multiplier for enemies inside the obstacle field. */
  slowMult?: number;
  /** Water obstacles only: damage per second dealt to enemies touching the spikes. */
  contactDps?: number;
  /** Living walls only: share of a rogue wave they take off the plate behind them. */
  waveShare?: number;
  /** Living walls only: health that grows back per minute. */
  regrowPerMin?: number;
}

/** Axis-aligned solid volume, expressed relative to the anchor cell centre. */
export interface WallCollisionProfile {
  halfX: number;
  halfZ: number;
  /** Offset from the cell centre along the wall's outward facing direction, meters. */
  offset: number;
}

export interface WallDef {
  kind: WallKind;
  name: string;
  shortName: string;
  description: string;
  footprint: WallFootprint;
  buildCosts: ItemStack[];
  repairCost: ItemStack[];
  /** Accent color for HUD cards / damage FX. */
  color: string;
  /** Vertical offset of the floating durability bar above the deck. */
  barHeight: number;
  /** Grows back by itself: nobody repairs it, and eaten away it leaves its frame standing. */
  living?: boolean;
  levels: Record<1 | 2 | 3, WallLevelSpec>;
}

const zero: ItemStack[] = [];

export const WALL_DEFS: Record<WallKind, WallDef> = {
  scrap_seawall: {
    kind: 'scrap_seawall',
    name: '废木防波围墙',
    shortName: '废木墙',
    description:
      '整格木托板 + 绑扎浮木 + 削尖木刺 + 废轮胎缓冲垫。前期基础防线，占满 1 个甲板格，轮胎吸收冲撞、木刺反伤啃咬的鱼群。',
    footprint: 'deck_full',
    buildCosts: [
      { itemId: 'driftwood', qty: 6 },
      { itemId: 'polymer_scrap', qty: 2 }
    ],
    repairCost: [{ itemId: 'driftwood', qty: 2 }],
    color: '#b9803c',
    barHeight: 2.05,
    levels: {
      1: {
        level: 1,
        upgradeCosts: zero,
        maxHp: 320,
        reflectRatio: 0.25,
        reflectFlat: 1
      },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'driftwood', qty: 4 },
          { itemId: 'scrap_alloy', qty: 2 }
        ],
        maxHp: 460,
        reflectRatio: 0.3,
        reflectFlat: 1.5
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        maxHp: 650,
        reflectRatio: 0.36,
        reflectFlat: 2
      }
    }
  },
  barrel_wall: {
    kind: 'barrel_wall',
    name: '废铁油桶加固墙',
    shortName: '油桶墙',
    description:
      '锈蚀波纹铁皮 + 拼贴铁板 + 黄黑警戒条 + 顶部铁丝网 + 绑扎蓝油桶。竖立在甲板外缘，只占半个甲板格，铁丝网蹭伤翻咬的鱼群。',
    footprint: 'deck_half',
    buildCosts: [
      { itemId: 'scrap_alloy', qty: 5 },
      { itemId: 'driftwood', qty: 3 }
    ],
    repairCost: [{ itemId: 'scrap_alloy', qty: 2 }],
    color: '#6f8ba8',
    barHeight: 2.5,
    levels: {
      1: {
        level: 1,
        upgradeCosts: zero,
        maxHp: 520,
        reflectRatio: 0.18,
        reflectFlat: 1
      },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'polymer_scrap', qty: 3 }
        ],
        maxHp: 760,
        reflectRatio: 0.22,
        reflectFlat: 1.5
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 2 },
          { itemId: 'copper_coil', qty: 2 }
        ],
        maxHp: 1080,
        reflectRatio: 0.28,
        reflectFlat: 2,
        // Lv3 welds a live electric grid onto the barbed wire (see the design sheet).
        contactDps: 3
      }
    }
  },
  spike_fortress: {
    kind: 'spike_fortress',
    name: '重装尖刺堡垒墙',
    shortName: '堡垒墙',
    description:
      '充气浮筒底座 + 铆钉重型钢板 + 工业格栅与管道 + 密集金属尖刺。后期钢铁要塞外墙，极高耐久，密集尖刺对啃咬的鱼群造成高额反伤。',
    footprint: 'deck_half',
    buildCosts: [
      { itemId: 'scrap_alloy', qty: 8 },
      { itemId: 'titanium_frame', qty: 2 }
    ],
    repairCost: [{ itemId: 'scrap_alloy', qty: 3 }],
    color: '#5c6b7a',
    barHeight: 2.85,
    levels: {
      1: {
        level: 1,
        upgradeCosts: zero,
        maxHp: 900,
        reflectRatio: 0.6,
        reflectFlat: 3
      },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 6 },
          { itemId: 'titanium_frame', qty: 2 }
        ],
        maxHp: 1300,
        reflectRatio: 0.7,
        reflectFlat: 4
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 4 },
          { itemId: 'blueprint_chip', qty: 1 }
        ],
        maxHp: 1800,
        reflectRatio: 0.85,
        reflectFlat: 6
      }
    }
  },
  water_boom: {
    kind: 'water_boom',
    name: '水面尖刺拒马',
    shortName: '水面拒马',
    description:
      '交叉削尖木桩 + 锈铁丝网 + 橙色浮漂 + 垂挂铁链抓钩。直接漂在庇护所外海面，占 1 个水格：勾住并减速靠近的鱼群，被啃咬时反伤。',
    footprint: 'water_cell',
    buildCosts: [
      { itemId: 'driftwood', qty: 5 },
      { itemId: 'scrap_alloy', qty: 3 }
    ],
    repairCost: [{ itemId: 'driftwood', qty: 2 }],
    color: '#f97316',
    barHeight: 1.35,
    levels: {
      1: {
        level: 1,
        upgradeCosts: zero,
        maxHp: 300,
        reflectRatio: 0.35,
        reflectFlat: 2,
        slowMult: 0.55,
        contactDps: 6
      },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'driftwood', qty: 4 },
          { itemId: 'polymer_scrap', qty: 3 }
        ],
        maxHp: 450,
        reflectRatio: 0.42,
        reflectFlat: 3,
        slowMult: 0.45,
        contactDps: 9
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'scrap_alloy', qty: 4 },
          { itemId: 'titanium_frame', qty: 1 }
        ],
        maxHp: 620,
        reflectRatio: 0.5,
        reflectFlat: 4,
        slowMult: 0.38,
        contactDps: 13
      }
    }
  },
  coral_wall: {
    kind: 'coral_wall',
    name: '珊瑚防波堤',
    shortName: '珊瑚堤',
    description:
      '旧船骨架上养出来的珊瑚礁。立在甲板外侧的水里，占 1 个水格：替身后那格甲板挡大浪，鱼从这边咬过来也先咬珊瑚。受伤后自己长回来，不用修。',
    footprint: 'water_cell',
    buildCosts: [
      { itemId: 'driftwood', qty: 3 },
      { itemId: 'scrap_alloy', qty: 3 },
      { itemId: 'sea_salt', qty: 2 }
    ],
    repairCost: zero,
    color: '#f0618c',
    barHeight: 1.55,
    living: true,
    levels: {
      1: { level: 1, upgradeCosts: zero, maxHp: 220, reflectRatio: 0, reflectFlat: 0, waveShare: 0.6, regrowPerMin: 30 },
      2: {
        level: 2,
        upgradeCosts: [
          { itemId: 'sea_salt', qty: 3 },
          { itemId: 'polymer_scrap', qty: 2 }
        ],
        maxHp: 320,
        reflectRatio: 0,
        reflectFlat: 0,
        waveShare: 0.8,
        regrowPerMin: 60
      },
      3: {
        level: 3,
        upgradeCosts: [
          { itemId: 'titanium_frame', qty: 1 },
          { itemId: 'sea_salt', qty: 4 }
        ],
        maxHp: 440,
        reflectRatio: 0,
        reflectFlat: 0,
        waveShare: 1,
        regrowPerMin: 100
      }
    }
  }
};

/** Walls on offer in the build drawer. One that is taken off it still loads, works and can be pulled down. */
export const WALL_ORDER: WallKind[] = ['scrap_seawall', 'barrel_wall', 'spike_fortress', 'water_boom', 'coral_wall'];

/** Solid volume for each wall type (meters from the anchor cell centre). */
export const WALL_COLLISION: Record<WallKind, WallCollisionProfile> = {
  // All deck-standing walls are solid only on the outer half of their anchor cell. The
  // inner half stays walkable, matching the visual "outer bulwark" silhouette.
  scrap_seawall: { halfX: 1.16, halfZ: 0.63, offset: 0.66 },
  barrel_wall: { halfX: 1.16, halfZ: 0.63, offset: 0.66 },
  spike_fortress: { halfX: 1.16, halfZ: 0.63, offset: 0.66 },
  // Floating boom: only solid against fish/boats, never walkable deck space.
  water_boom: { halfX: 1.15, halfZ: 1.15, offset: 0 },
  coral_wall: { halfX: 1.15, halfZ: 0.8, offset: 0 }
};

/** Radius of the obstacle field that slows fish for floating booms. */
export const WATER_BOOM_FIELD_RADIUS = 1.85;

export const WALL_SIDE_VECTORS: Record<BarricadeSide, { dx: number; dz: number }> = {
  N: { dx: 0, dz: -1 },
  S: { dx: 0, dz: 1 },
  E: { dx: 1, dz: 0 },
  W: { dx: -1, dz: 0 }
};

export const OPPOSITE_WALL_SIDE: Record<BarricadeSide, BarricadeSide> = {
  N: 'S',
  S: 'N',
  E: 'W',
  W: 'E'
};

export function getWallSpec(kind: WallKind, level: 1 | 2 | 3): WallLevelSpec {
  return WALL_DEFS[kind].levels[level];
}

/** A living wall mends itself: repairs of every kind leave it alone. */
export function isLivingWall(kind: WallKind): boolean {
  return WALL_DEFS[kind]?.living === true;
}

/** Whether a wall is in the way of a blow. Coral that was eaten away is only a frame until it has grown. */
export function wallStands(wall: { hp: number; broken?: boolean }): boolean {
  return wall.hp > 0 && !wall.broken;
}

export function isWallKind(value: unknown): value is WallKind {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(WALL_DEFS, value);
}

/** World-space centre of a wall's solid collision volume. */
export function wallCollisionCenter(
  kind: WallKind,
  side: BarricadeSide,
  gx: number,
  gz: number,
  step: number
): { x: number; z: number; halfX: number; halfZ: number } {
  const profile = WALL_COLLISION[kind];
  const v = WALL_SIDE_VECTORS[side];
  const horizontal = side === 'E' || side === 'W';
  return {
    x: gx * step + v.dx * profile.offset,
    z: gz * step + v.dz * profile.offset,
    halfX: horizontal ? profile.halfZ : profile.halfX,
    halfZ: horizontal ? profile.halfX : profile.halfZ
  };
}
