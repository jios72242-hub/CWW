import * as THREE from 'three';
import { bindNotices, clamp01, ease, ramp, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Snapping shrimp cannon, levels 1-3. One shot: the claw swings level, cocks, snaps; a bolt of
 * bubbles dives to the mark and rings run out over the water there, as wide as the push reaches.
 * Where and when that happens comes from the simulation (`SHRIMP_FLIGHT_SEC` = snap + dive).
 */

export interface ShrimpShot {
  /** Seen for the first time; later frames only move the mark. */
  fresh: boolean;
  /** Mark on the water, relative to the building and in its own frame. */
  x: number;
  z: number;
  /** How far the push reaches around the mark, metres. */
  ring: number;
  /** How old the shot already was when it was first seen. */
  ageSec: number;
}

export interface ShrimpState extends SampleState {
  /** The shot on its way; null otherwise. */
  shot: ShrimpShot | null;
  /** Pressure for the next shot, 0..1. */
  charge: number;
  /** Where it looks between two shots, radians; 0 is straight out to sea. */
  aim: number;
}

/** Seconds after the shot was ordered. */
export const SHRIMP_BEATS = { level: 0.5, cocked: 0.74, snap: 0.8, hold: 1.15, home: 2 };
/** The bolt needs this long from the claw to the mark. */
export const SHRIMP_DIVE_SEC = 0.26;
const WAVE_SEC = 1.25;
/** Sea level below the building's origin. */
const SEA_Y = -0.235;
const CLOSED = 0.6;
const OPEN = -0.2;
const NODES = ['turret', 'arm', 'claw', 'dactyl', 'core', 'eyes', 'feelers', 'pincer', 'tail', 'jet'] as const;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function bindShrimpRig(mesh: THREE.Object3D) {
  const found = NODES.map(name => [name, mesh.getObjectByName(name)] as const);
  const waves = [0, 1, 2].map(i => mesh.getObjectByName(`wave${i}`));
  const muzzle = mesh.userData.muzzle as number[] | undefined;
  if (found.some(([, node]) => !node) || waves.some(w => !w) || !muzzle) return undefined;
  const nodes = Object.fromEntries(found) as Record<(typeof NODES)[number], THREE.Object3D>;
  for (const node of [nodes.jet, ...waves]) node!.visible = false;
  return {
    mesh, ...nodes, waves: waves as THREE.Object3D[], muzzle: muzzle[1], notices: bindNotices(mesh),
    clock: 0, age: 99, live: false, yaw: 0, shotYaw: 0, ring: 1,
    from: new THREE.Vector3(), mark: new THREE.Vector3(),
    /** The claw shut in this frame. */
    snapped: false
  };
}
export type ShrimpRig = NonNullable<ReturnType<typeof bindShrimpRig>>;

export function syncShrimpRig(r: ShrimpRig, s: ShrimpState, dt: number): void {
  const step = s.built ? Math.max(0, dt) : 0;
  const B = SHRIMP_BEATS;
  let was = r.age;
  r.clock += step;
  r.age += step;
  r.snapped = false;
  if (s.built && s.shot) {
    if (s.shot.fresh) was = r.age = s.shot.ageSec;
    r.mark.set(s.shot.x, SEA_Y, s.shot.z);
    r.shotYaw = Math.atan2(s.shot.x, s.shot.z);
    r.ring = s.shot.ring;
  }
  const a = r.age;
  const t = r.clock;
  const level = ramp(a, 0, B.level) * (1 - ramp(a, B.hold, B.home));
  const kick = a >= B.snap ? Math.exp(-(a - B.snap) * 7) : 0;
  const charge = clamp01(s.charge);

  const want = a < B.home ? r.shotYaw : s.working ? s.aim : 0;
  // The short way round, also across the stern.
  r.yaw = wrap(r.yaw + wrap(want - r.yaw) * (1 - Math.exp(-(a < B.level ? 14 : 3) * step)));
  r.turret.rotation.y = r.yaw;
  r.turret.position.set(-Math.sin(r.yaw) * kick * 0.1, 0, -Math.cos(r.yaw) * kick * 0.1);
  r.arm.rotation.x = 0.3 * level + 0.02 * Math.sin(t * 1.4);
  r.arm.rotation.y = 0.22 * level;
  r.claw.rotation.x = 1.22 * level - 0.1 * kick + 0.03 * Math.sin(t * 1.1) * (1 - level);
  r.claw.rotation.z = 0.05 * Math.sin(t * 0.8) * (1 - level) - 0.06 * level;

  // Jaws: wider while pressure builds, shut in a sixteenth of a second, slowly open again.
  const idle = -0.05 + 0.05 * Math.sin(t * 0.9) + OPEN * 0.5 * charge;
  r.dactyl.rotation.z = a < B.snap
    ? THREE.MathUtils.lerp(idle, OPEN, ramp(a, 0.1, B.cocked))
    : a < B.snap + 0.06
      ? THREE.MathUtils.lerp(OPEN, CLOSED, (a - B.snap) / 0.06)
      : THREE.MathUtils.lerp(CLOSED, idle, ramp(a, B.hold, B.home));
  r.core.scale.setScalar(a < B.snap
    ? 1 + 0.9 * ramp(a, 0.2, B.cocked)
    : a < B.hold ? 0.25 : 0.45 + 0.55 * charge * (1 + 0.1 * Math.sin(t * 6)));
  if (was < B.snap && a >= B.snap && s.built) {
    r.snapped = true;
    r.mesh.updateMatrixWorld(true);
    r.mesh.worldToLocal(r.claw.localToWorld(r.from.set(0, r.muzzle, 0)));
  }

  // The bolt dives to the mark, then three rings run out over the surface.
  const f = a - B.snap;
  r.jet.visible = f >= 0 && f < SHRIMP_DIVE_SEC;
  if (r.jet.visible) {
    const u = f / SHRIMP_DIVE_SEC;
    r.jet.position.lerpVectors(r.from, r.mark, u);
    r.jet.position.y = THREE.MathUtils.lerp(r.from.y, SEA_Y, u * u);
    r.jet.rotation.set(0.3 + u * 0.5, r.shotYaw, 0, 'YXZ');
    r.jet.scale.setScalar(1.25 - 0.4 * u);
  }
  r.waves.forEach((w, i) => {
    const u = (f - SHRIMP_DIVE_SEC - i * 0.17) / WAVE_SEC;
    w.visible = u > 0 && u < 1;
    if (!w.visible) return;
    const radius = 0.25 + (r.ring - 0.25) * (1 - (1 - u) ** 2) * (1 - i * 0.22);
    w.position.set(r.mark.x, SEA_Y + 0.02, r.mark.z);
    w.scale.set(radius, (1.6 - 0.4 * i) * Math.max(0.02, 1 - u), radius);
  });

  r.eyes.rotation.y = 0.28 * Math.sin(t * 0.7) * (1 - level);
  r.eyes.rotation.x = 0.16 * level;
  r.feelers.rotation.x = 0.1 * Math.sin(t * 1.9) - 0.3 * level + 0.5 * kick;
  r.feelers.rotation.y = 0.1 * Math.sin(t * 1.3);
  r.pincer.rotation.y = 0.16 * Math.sin(t * 2.1);
  r.pincer.rotation.x = 0.1 * Math.sin(t * 2.7);
  r.tail.rotation.x = 0.1 * Math.sin(t * 1.5) + 0.45 * kick;
  syncNotices(r.notices, false, s, r.clock, step, !r.live);
  r.live = true;
}
