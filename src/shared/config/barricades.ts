import type { BarricadeSide } from '../types.ts';

/** Edge barricades sit on the water-facing rim of a deck tile and never occupy the tile. */
export const BARRICADE_CONFIG = {
  name: '废铁防护墙',
  description: '钉在甲板临水边缘的废铁/原木墙，不占甲板格；受击时先扣墙体耐久，破损后伤害才落到甲板。',
  buildCosts: [
    { itemId: 'driftwood' as const, qty: 3 },
    { itemId: 'scrap_alloy' as const, qty: 2 }
  ],
  maxHp: 180,
  /** Multiplier on incoming damage absorbed by the wall (1 = all damage hits wall first). */
  absorbMultiplier: 1
} as const;

export const BARRICADE_SIDES: readonly BarricadeSide[] = ['N', 'E', 'S', 'W'];

export const BARRICADE_SIDE_VECTORS: Record<BarricadeSide, { dx: number; dz: number }> = {
  N: { dx: 0, dz: -1 },
  S: { dx: 0, dz: 1 },
  E: { dx: 1, dz: 0 },
  W: { dx: -1, dz: 0 }
};
