import * as THREE from 'three';
import { DAMAGE_ALERT_RATIO } from '../../shared/sim/baseAlerts.ts';

/**
 * Shared pieces of the three ecology samples (sponge filter, crab salvage station, oyster rack).
 * The game has no such buildings yet: only the model gallery imports these rigs, and every value
 * they are fed is a preview switch. They read a state and never produce one.
 */

export const approach = (from: number, to: number, step: number) =>
  from < to ? Math.min(to, from + step) : Math.max(to, from - step);
export const soft = (x: number) => x * x * (3 - 2 * x);
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** 0 before `a`, 1 after `b`, smooth in between. */
export const ramp = (x: number, a: number, b: number) => soft(clamp01((x - a) / (b - a)));
export const ease = (from: number, to: number, rate: number, dt: number) =>
  from + (to - from) * (1 - Math.exp(-rate * dt));

/** State every sample understands. `hp` is a share of the full health. */
export interface SampleState {
  built: boolean;
  /** The building has what it needs and may start another round. */
  working: boolean;
  hp: number;
}

/** Red flag for a full output, wrench sign for damage: the same two notices as the other buildings. */
export function bindNotices(mesh: THREE.Object3D) {
  return { flag: mesh.getObjectByName('flag'), sign: mesh.getObjectByName('sign'), raised: 0, dropped: 0 };
}

export function syncNotices(
  n: ReturnType<typeof bindNotices>,
  full: boolean,
  state: SampleState,
  clock: number,
  dt: number,
  first: boolean
): void {
  const worn = state.hp <= DAMAGE_ALERT_RATIO;
  n.raised = first ? Number(full) : ease(n.raised, Number(full), 5, dt);
  n.dropped = first ? Number(worn) : ease(n.dropped, Number(worn), 5, dt);
  if (n.flag) {
    n.flag.visible = n.raised > 0.02;
    n.flag.rotation.x = -1.75 * (1 - n.raised);
  }
  if (n.sign) {
    n.sign.visible = n.dropped > 0.02;
    n.sign.rotation.x = 1.5 * (1 - n.dropped);
    n.sign.rotation.z = n.dropped * Math.sin(clock * 1.4) * 0.05;
  }
}
