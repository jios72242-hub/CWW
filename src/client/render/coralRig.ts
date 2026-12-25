import * as THREE from 'three';
import { clamp01, ease, soft, type SampleState } from './ecologyRig.ts';

/**
 * Coral breakwater. Its health decides how much of the three colonies stands: a hard hit snaps them
 * off at once, then they grow back slowly. In the game the walls are drawn as instances
 * (`syncWalls`), so the pose is plain numbers; the model gallery puts the same pose on a real tree.
 */

export const CORAL_GROUPS = 3;
/** Order in which the colonies break: the middle one first, then the left, then the right. */
const BREAK_ORDER = [1, 0, 2];
/** What is left of a colony that was eaten to the frame. */
const STUB = 0.16;
/** A drop in size of this much within one frame is a break, anything less is a nibble. */
const SNAP = 0.22;
export const CORAL_CHIP_COLORS = [0xf0618c, 0xf58a34, 0x9a5cd0];

/** Share of a colony that stands at a given health, 0..1. */
export function colonyShare(hp: number, group: number): number {
  const place = CORAL_GROUPS - 1 - BREAK_ORDER.indexOf(group);
  return clamp01((hp - place / CORAL_GROUPS) * CORAL_GROUPS);
}

export interface CoralPose {
  size: number[];
  pop: number[];
  clock: number;
  live: boolean;
  /** Colonies that snapped off in this frame. */
  broke: number[];
}

export const createCoralPose = (): CoralPose => ({ size: [1, 1, 1], pop: [0, 0, 0], clock: 0, live: false, broke: [] });

export function stepCoralPose(pose: CoralPose, hp: number, dt: number): void {
  const step = Math.max(0, dt);
  pose.clock += step;
  pose.broke.length = 0;
  for (let i = 0; i < CORAL_GROUPS; i++) {
    const want = STUB + (1 - STUB) * soft(colonyShare(clamp01(hp), i));
    if (!pose.live) pose.size[i] = want;
    else if (want < pose.size[i] - SNAP) {
      pose.size[i] = want;
      pose.pop[i] = 1;
      pose.broke.push(i);
    } else {
      pose.size[i] = want < pose.size[i] ? ease(pose.size[i], want, 9, step) : Math.min(want, pose.size[i] + step * 0.3);
    }
    pose.pop[i] = Math.max(0, pose.pop[i] - step * 3);
  }
  pose.live = true;
}

const euler = new THREE.Euler();

/** Turn and size of one colony about its foot. `swell` is 0 calm .. 1 a wave leaning on the wall. */
export function coralTurn(
  pose: CoralPose,
  i: number,
  hp: number,
  swell: number,
  turn: THREE.Quaternion,
  scale: THREE.Vector3
): void {
  const { clock } = pose;
  const share = colonyShare(clamp01(hp), i);
  // A colony that is still growing breathes a little.
  const pulse = share > 0.01 && share < 0.99 ? 0.018 * Math.sin(clock * 5 + i) : 0;
  const wide = pose.size[i] * (1 + pulse) + pose.pop[i] * 0.1;
  scale.set(wide, pose.size[i] * (1 + pulse * 1.6) - pose.pop[i] * 0.05, wide);
  turn.setFromEuler(euler.set(
    -0.16 * swell * (1 + 0.3 * Math.sin(clock * 9 + i)) + 0.012 * Math.sin(clock * 1.3 + i * 1.7),
    0,
    0.014 * Math.sin(clock * 1.1 + i * 2.3)
  ));
}

export interface CoralState extends SampleState {
  swell: number;
}

/** Binds the pose to a real model tree, for the gallery. */
export function bindCoralRig(mesh: THREE.Object3D) {
  const groups = Array.from({ length: CORAL_GROUPS }, (_, i) => mesh.getObjectByName(`grow${i}`));
  if (groups.some(g => !g)) return undefined;
  return { mesh, groups: groups as THREE.Object3D[], pose: createCoralPose() };
}
export type CoralRig = NonNullable<ReturnType<typeof bindCoralRig>>;

export function syncCoralRig(r: CoralRig, s: CoralState, dt: number): void {
  stepCoralPose(r.pose, s.hp, s.built ? dt : 0);
  r.groups.forEach((g, i) => coralTurn(r.pose, i, s.hp, s.swell, g.quaternion, g.scale));
}
