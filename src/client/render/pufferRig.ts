import * as THREE from 'three';
import type { PlacedBuilding } from '../../shared/types.ts';

/**
 * Walking-beam oxygen machine (levels 1-3). The fish inflates, the bellows on its tank rises, the
 * beam tips over and the piston on the other side goes down. Everything here reads the snapshot:
 * no production rule lives in this file. Models without a `beam` node keep the older motion.
 */

/** `readyQty` is clamped to this by the shared simulation (shelterSim.ts), one bottle per slot. */
export const OXYGEN_RACK_SLOTS = 10;

const BEAM_SWING = 0.27;
/** Parked: bellows down, piston up. A held pose the working stroke only passes through. */
const BEAM_PARKED = -0.24;
const NEEDLE_START = 2.18;
const NEEDLE_SWEEP = 4.36;
const FLAG_FOLDED = -Math.PI / 2;

export function bindPufferRig(mesh: THREE.Object3D) {
  const beam = mesh.getObjectByName('beam');
  const bellows = mesh.getObjectByName('bellows');
  const linkL = mesh.getObjectByName('linkL');
  const piston = mesh.getObjectByName('piston');
  if (!beam || !bellows || !linkL || !piston) return undefined;
  const bottles: { node: THREE.Object3D; y: number }[] = [];
  for (let i = 0; i < OXYGEN_RACK_SLOTS; i++) {
    const node = mesh.getObjectByName(`bottle${i}`);
    if (node) bottles.push({ node, y: node.position.y });
  }
  return {
    beam,
    bellows,
    linkL,
    piston,
    flag: mesh.getObjectByName('flag'),
    needle: mesh.getObjectByName('needle'),
    bottles,
    linkY: linkL.position.y,
    pistonY: piston.position.y,
    armL: beam.position.x - linkL.position.x,
    armR: piston.position.x - beam.position.x,
    bellowsH: linkL.position.y - bellows.position.y,
    /** Eased display state. `live` is false until the first sync, which must not animate. */
    live: false,
    drive: 1,
    wheel: 0,
    gauge: 0,
    racked: 0,
    raised: 0
  };
}
export type PufferRig = NonNullable<ReturnType<typeof bindPufferRig>>;

/** Keeps the pose when the far and close-up models are swapped. */
export function carryPufferRig(from: PufferRig | undefined, to: PufferRig | undefined): void {
  if (!from || !to) return;
  to.live = from.live;
  to.drive = from.drive;
  to.wheel = from.wheel;
  to.gauge = from.gauge;
  to.racked = from.racked;
  to.raised = from.raised;
}

export function isOxygenRackFull(b: Pick<PlacedBuilding, 'readyQty'>): boolean {
  return b.readyQty >= OXYGEN_RACK_SLOTS;
}

const ease = (from: number, to: number, rate: number, dt: number) =>
  from + (to - from) * (1 - Math.exp(-rate * dt));

/** @returns how far the fish is inflated right now, -1..1, for the body to follow */
export function syncPufferRig(
  r: PufferRig,
  b: PlacedBuilding,
  built: boolean,
  phase: number,
  progress: number,
  dt: number
): number {
  const full = built && isOxygenRackFull(b);
  const racked = built ? b.readyQty : 0;
  const step = built ? Math.max(0, dt) : 0;
  if (!r.live) {
    r.live = true;
    r.drive = full ? 0 : 1;
    r.raised = full ? 1 : 0;
    r.gauge = full ? 1 : progress;
    r.racked = racked;
  }
  r.drive = ease(r.drive, full ? 0 : 1, 3.2, step);
  r.raised = ease(r.raised, full ? 1 : 0, 5, step);
  // The gauge rises with the real progress and drops back when a bottle is finished.
  r.gauge = ease(r.gauge, full ? 1 : progress, 7, step);
  // New bottles drop in one after another; collected ones leave at once.
  r.racked = racked < r.racked ? racked : Math.min(racked, r.racked + step * Math.max(2.6, (racked - r.racked) * 2));
  r.wheel += step * 4.6 * r.drive;

  const breath = Math.sin(phase * Math.PI - 0.85);
  const angle = BEAM_SWING * r.drive * breath + BEAM_PARKED * (1 - r.drive);
  const lift = Math.sin(angle);
  r.beam.rotation.z = -angle;
  r.linkL.position.y = r.linkY + r.armL * lift;
  r.piston.position.y = r.pistonY - r.armR * lift;
  r.bellows.scale.y = Math.max(0.1, 1 + (r.armL * lift) / r.bellowsH);
  if (r.needle) r.needle.rotation.z = NEEDLE_START - NEEDLE_SWEEP * r.gauge;
  if (r.flag) r.flag.rotation.z = FLAG_FOLDED * (1 - r.raised);
  for (let i = 0; i < r.bottles.length; i++) {
    const slot = r.bottles[i];
    const seat = THREE.MathUtils.clamp(r.racked - i, 0, 1);
    slot.node.visible = seat > 0;
    slot.node.position.y = slot.y + 0.22 * (1 - seat) * (1 - seat);
    slot.node.scale.setScalar(0.55 + 0.45 * seat);
  }
  // A resting fish keeps breathing, but it no longer puffs itself up.
  return breath * (0.28 + 0.72 * r.drive);
}
