import * as THREE from 'three';
import { bindNotices, clamp01, ease, ramp, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Cuttlefish smoke station, levels 1-3 (gallery sample, not a building of the game yet).
 * It shows the flask that is being filled and the flasks that are ready; it makes none itself.
 */
export interface InkState extends SampleState {
  /** The flask under the tap, 0..1. */
  progress: number;
  /** Corked flasks on the rack. */
  ready: number;
}

/** Shares of one round: back with an empty flask, filling, corking, carrying to the rack. */
export const INK_BEATS = { back: 0.07, fill: 0.1, full: 0.7, cork: 0.77, lift: 0.8, down: 0.95 };
/** Seconds one puff of the test shot lives. */
const PUFF_SEC = 2.1;
const PUFFS = 9;
const NODES = ['turret', 'head', 'lids', 'mantle', 'tentacle', 'flask', 'fill', 'cork', 'needle'] as const;
const { lerp } = THREE.MathUtils;

export function bindInkRig(mesh: THREE.Object3D) {
  const u = mesh.userData as { slots?: number[]; stand: number; aim: number; fan: number };
  if (!u.slots) return undefined;
  const found = NODES.map(name => [name, mesh.getObjectByName(name)] as const);
  const list = (name: string, count: number) => Array.from({ length: count }, (_, i) => mesh.getObjectByName(name + i));
  const nozzles = list('nozzle', u.fan);
  const bombs = list('bomb', u.slots.length);
  const arms = list('arm', 4);
  const fins = [list('finL', 3), list('finR', 3)];
  const puffs = list('puff', PUFFS);
  if (found.some(([, node]) => !node) || [nozzles, bombs, arms, ...fins, puffs].flat().some(o => !o)) return undefined;
  const nodes = Object.fromEntries(found) as Record<(typeof NODES)[number], THREE.Object3D>;
  const { x, y, z } = nodes.flask.position;
  for (const p of puffs) p!.visible = false;
  return {
    mesh, ...nodes,
    nozzles: nozzles as THREE.Object3D[], bombs: bombs as THREE.Object3D[], arms: arms as THREE.Object3D[],
    fins: fins as THREE.Object3D[][], puffs: puffs as THREE.Object3D[],
    slots: u.slots, stand: u.stand, aim: u.aim, flaskY: y, corkY: nodes.cork.position.y, ring: Math.hypot(x, z),
    notices: bindNotices(mesh), clock: 0, live: false, busy: 0,
    /** Seconds since the last flask was finished. */
    age: 99,
    seen: 0,
    at: new THREE.Vector3()
  };
}
export type InkRig = NonNullable<ReturnType<typeof bindInkRig>>;

export function syncInkRig(r: InkRig, s: InkState, dt: number): void {
  const step = s.built ? Math.max(0, dt) : 0;
  const cap = r.slots.length;
  const ready = Math.min(cap, s.ready);
  const full = ready >= cap;
  const on = s.working && !full;
  r.clock += step * (on ? 1 : 0.55);
  r.age = s.built && r.live && s.ready > r.seen ? 0 : r.age + step;
  r.seen = s.ready;
  r.busy = r.live ? ease(r.busy, on ? 1 : 0, 3, step) : Number(on);
  const p = full ? 0 : clamp01(s.progress);
  const carry = ramp(p, INK_BEATS.lift, INK_BEATS.down);
  const fill = ramp(p, INK_BEATS.fill, INK_BEATS.full);
  moveFlask(r, p, ready, full, carry, fill);
  moveBody(r, on, on && p > INK_BEATS.fill && p < INK_BEATS.full, carry, step);
  r.needle.rotation.z = ease(r.needle.rotation.z, 1.25 - 2.5 * (full ? 1 : fill * 0.92), 6, r.live ? step : 9);
  testShot(r);
  syncNotices(r.notices, false, s, r.clock, step, !r.live);
  r.live = true;
}

/** The long tentacle goes from the tap to the rack and back. Its club never leaves the circle around the pot. */
function moveFlask(r: InkRig, p: number, ready: number, full: boolean, carry: number, fill: number): void {
  const B = INK_BEATS;
  const cap = r.slots.length;
  const back = full ? 0 : ready > 0 || p > 0 ? 1 - ramp(p, 0, B.back) : 0;
  let angle = r.stand;
  if (carry > 0) angle = lerp(r.stand, r.slots[Math.min(ready, cap - 1)], carry);
  else if (ready > 0) angle = lerp(r.stand, r.slots[ready - 1], back);
  const lift = 0.13 * Math.sin(Math.PI * Math.max(carry, ready > 0 ? back : 0));
  r.tentacle.rotation.y = angle - r.stand;
  r.tentacle.position.y = lift + 0.006 * Math.sin(r.clock * 2);
  const hung = p >= B.down;
  const emptyHanded = p < B.back && ready > 0;
  const x = Math.sin(angle) * r.ring;
  const z = Math.cos(angle) * r.ring;
  r.flask.visible = !hung && !emptyHanded && !full;
  r.flask.position.set(x, r.flaskY + lift, z);
  r.flask.rotation.y = angle - r.stand;
  r.fill.visible = fill > 0.01;
  r.fill.scale.set(0.86 + 0.14 * fill, Math.max(0.02, fill), 0.86 + 0.14 * fill);
  const cork = ramp(p, B.full, B.cork);
  r.cork.visible = cork > 0 && !hung;
  r.cork.position.set(x, r.corkY + lift + 0.22 * (1 - cork), z);
  r.bombs.forEach((bomb, i) => {
    bomb.visible = i < ready || (hung && i === ready);
    bomb.scale.y = i === ready - 1 ? 1 + 0.1 * Math.exp(-r.age * 5) * Math.sin(r.age * 24) : 1;
  });
}

/** The mantle pumps while ink runs, breathes when idle and squeezes hard for the test shot. */
function moveBody(r: InkRig, on: boolean, filling: boolean, carry: number, step: number): void {
  const t = r.clock;
  const squeeze = r.age < 1.2 ? Math.exp(-((r.age - 0.38) ** 2) * 26) : 0;
  const beat = filling ? 0.045 * Math.sin(t * 5.2) : 0.018 * Math.sin(t * 1.5);
  r.mantle.scale.set(1 - beat - 0.1 * squeeze, 1 + beat * 0.7 - 0.05 * squeeze, 1 - beat - 0.1 * squeeze);
  r.mantle.rotation.z = 0.035 * Math.sin(t * 0.8);
  r.mantle.rotation.x = 0.02 * Math.sin(t * 1.1) + 0.1 * squeeze;
  r.fins.forEach((side, k) => side.forEach((fin, i) => {
    fin.rotation.y = (k ? -1 : 1) * 0.34 * Math.sin(t * (2.2 + 1.6 * r.busy) - i * 1.25);
  }));
  r.arms.forEach((arm, i) => {
    arm.rotation.y = 0.045 * Math.sin(t * 1.3 + i * 1.9);
    arm.rotation.z = 0.03 * Math.sin(t * 1.7 + i * 2.4);
    arm.position.y = 1.17 - 0.02 * squeeze;
  });
  const look = on ? lerp(-0.22, 0.02, carry) : 0.16 * Math.sin(t * 0.45);
  r.head.rotation.y = ease(r.head.rotation.y, look, 5, step);
  r.head.position.y = 1.27 + 0.01 * Math.sin(t * 1.5);
  const blink = Math.max(0, 1 - Math.abs((t % 3.7) - 0.12) / 0.12);
  r.lids.rotation.x = Math.max(blink * 1.15, on ? 0 : 0.38 + 0.06 * Math.sin(t * 0.6)) + 0.3 * squeeze;
}

/** The turret looks around. A finished flask is followed by one short puff from every nozzle. */
function testShot(r: InkRig): void {
  const steady = ramp(r.age, 0, 0.3) * (1 - ramp(r.age, 1.1, 2));
  const count = r.nozzles.length;
  r.turret.rotation.y = r.aim + 0.16 * Math.sin(r.clock * 0.55) * (1 - steady);
  r.nozzles.forEach((nozzle, i) => {
    const fire = 0.36 + i * 0.13;
    const kick = r.age > fire ? Math.exp(-(r.age - fire) * 5) : ramp(r.age, 0, fire) * 0.35;
    nozzle.position.copy(r.at.set(0, 0, -0.1 * kick).applyQuaternion(nozzle.quaternion));
  });
  if (r.age < 4) r.mesh.updateMatrixWorld(true);
  const rows = count === 1 ? 4 : Math.max(1, Math.floor(PUFFS / count));
  r.puffs.forEach((puff, i) => {
    const row = Math.floor(i / count);
    const u = (r.age - 0.38 - (i % count) * 0.13 - row * 0.3) / PUFF_SEC;
    puff.visible = row < rows && u > 0 && u < 1;
    if (!puff.visible) return;
    const far = 1.02 + (1.25 - 0.22 * row) * (1 - (1 - u) ** 2);
    r.nozzles[i % count].localToWorld(r.at.set(0.2 * Math.sin(i * 2.4) * u, 0.12 * u, far));
    puff.position.copy(r.mesh.worldToLocal(r.at));
    puff.position.y += (0.62 + 0.16 * row) * u * u + 0.12 * Math.cos(i * 1.7) * u;
    const size = (0.4 + 1.1 * ramp(u, 0, 0.5)) * (1 - ramp(u, 0.58, 1));
    puff.scale.setScalar(Math.max(0.01, size * (0.85 + 0.1 * (i % 3))));
    puff.rotation.set(i, u * 1.4 + i, 0);
  });
}
