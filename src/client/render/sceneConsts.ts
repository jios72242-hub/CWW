import type { BarricadeSide, NpcId } from '../../shared/types.ts';

export const BOAT_DANGER_PCT = 35;

/** Unity-style critically damped spring used to absorb frame hitches in the camera follow. */
export function hashNoise(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export const NPC_POS: Record<NpcId, { x: number; z: number }> = {
  lao_sui: { x: -4.2, z: -1.05 },
  tao_shen: { x: 1.75, z: -1.05 },
  cen_jie: { x: -4.2, z: 1.05 },
  a_wei: { x: 1.75, z: 1.05 }
};

/** Y rotation that turns the model's +Z front toward the wall's facing side. */
export const WALL_SIDE_YAW: Record<BarricadeSide, number> = {
  S: 0,
  N: Math.PI,
  E: Math.PI / 2,
  W: -Math.PI / 2
};
