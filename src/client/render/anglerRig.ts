import * as THREE from 'three';
import { bindNotices, clamp01, ease, ramp, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Anglerfish lure, levels 1-3 (gallery sample, not a building of the game yet). `working` means it is
 * night and there is room: then the lamps burn and rounds run. The fish that jump picture a round,
 * they are no catch by themselves.
 */
export interface AnglerState extends SampleState {
  /** One round of the first lamp, 0..1. The second lamp runs half a round later. */
  progress: number;
  /** How full the hold is, 0..1: the light in the porthole. */
  stock: number;
}

/** Shares of one round: the rod whips up, the fish leaps after the lamp, the mouth shuts, it swallows. */
export const ANGLER_BEATS = { rise: 0.46, home: 0.6, bite: 0.72, gulp: 0.86 };
const JAW_SHUT = -0.92;
const JAW_WIDE = 0.02;
const NODES = ['jaw', 'lids', 'hold'] as const;
const { lerp } = THREE.MathUtils;

interface Joint { o: THREE.Object3D; q: THREE.Quaternion; p: THREE.Vector3 }
const joint = (o: THREE.Object3D): Joint => ({ o, q: o.quaternion.clone(), p: o.position.clone() });

export function bindAnglerRig(mesh: THREE.Object3D) {
  const u = mesh.userData as { lures?: number[][]; mouth: number[]; sea: number; hook?: number[]; arm?: number };
  if (!u.lures) return undefined;
  const get = (name: string) => mesh.getObjectByName(name);
  const found = NODES.map(name => [name, get(name)] as const);
  const joints = ['fish', 'tail', 'finL', 'finR'].map(get);
  const rods = u.lures.map((_, i) => [get(`rod${i}`), get(`lamp${i}`), get(`glow${i}`)]);
  const prey = [0, 1, 2, 3].map(i => get(`prey${i}`));
  const hoist = [get('cage'), get('line'), get('crank')];
  if (found.some(([, node]) => !node) || [joints, ...rods, prey].flat().some(o => !o)) return undefined;
  if (u.hook && hoist.some(o => !o)) return undefined;
  const nodes = Object.fromEntries(found) as Record<(typeof NODES)[number], THREE.Object3D>;
  const [fish, tail, finL, finR] = joints.map(o => joint(o!));
  for (const f of prey) f!.visible = false;
  return {
    mesh, ...nodes, fish, tail, fins: [finL, finR],
    rods: rods.map(([rod, lamp, glow]) => ({ rod: joint(rod!), lamp: joint(lamp!), glow: glow! })),
    prey: prey as THREE.Object3D[],
    lures: u.lures.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    mouth: new THREE.Vector3().fromArray(u.mouth),
    sea: u.sea,
    /** Levels 2 and 3 lower a cage as well. */
    hoist: u.hook && { cage: hoist[0]!, line: hoist[1]!, crank: hoist[2]!, hook: u.hook, armY: u.arm ?? 0, y: 0 },
    notices: bindNotices(mesh), clock: 0, lit: 0, live: false,
    e: new THREE.Euler(), q: new THREE.Quaternion(), v: new THREE.Vector3()
  };
}
export type AnglerRig = NonNullable<ReturnType<typeof bindAnglerRig>>;

const wrap = (x: number) => x - Math.floor(x);
const turn = (r: AnglerRig, j: Joint, x: number, y = 0, z = 0) =>
  j.o.quaternion.copy(j.q).multiply(r.q.setFromEuler(r.e.set(x, y, z)));

export function syncAnglerRig(r: AnglerRig, s: AnglerState, dt: number): void {
  const step = s.built ? Math.max(0, dt) : 0;
  const B = ANGLER_BEATS;
  r.clock += step;
  r.lit = r.live ? ease(r.lit, s.working ? 1 : 0, 2.2, step) : Number(s.working);
  const awake = r.lit > 0.4 && s.working;
  const p = wrap(s.progress);
  const mouth = { wide: 0, shut: 0, lunge: 0, gulp: false };
  r.rods.forEach((_, i) => {
    const u = wrap(p + i * 0.5);
    swingLamp(r, i, u);
    chase(r, i, u, awake);
    if (!awake) return;
    mouth.wide = Math.max(mouth.wide, ramp(u, B.rise, B.home) * (1 - ramp(u, B.bite - 0.015, B.bite)));
    mouth.shut = Math.max(mouth.shut, ramp(u, B.bite - 0.015, B.bite) * (1 - ramp(u, B.gulp, 0.97)));
    mouth.lunge = Math.max(mouth.lunge, ramp(u, B.home, B.bite) * (1 - ramp(u, B.bite, B.gulp)));
    mouth.gulp ||= u > B.bite && u < 0.97;
  });
  moveBody(r, mouth);
  r.hold.scale.setScalar(Math.max(0.12, 0.25 + 0.75 * clamp01(s.stock)) * (1 + 0.05 * Math.sin(r.clock * 2.6)));
  lowerCage(r, p, awake);
  syncNotices(r.notices, false, s, r.clock, step, !r.live);
  r.live = true;
}

/** Over the sea the rod nods slowly. Then it whips up and the lamp swings in front of the mouth. */
function swingLamp(r: AnglerRig, i: number, u: number): void {
  const B = ANGLER_BEATS;
  const t = r.clock;
  const { rod, lamp, glow } = r.rods[i];
  const side = i ? 1 : -1;
  const home = ramp(u, B.rise, B.home) * (1 - ramp(u, B.bite, 0.97)) * r.lit;
  const nod = (0.035 * Math.sin(t * 1.5 + i * 2) + 0.05 * Math.sin(t * 0.7)) * (0.4 + 0.6 * r.lit);
  turn(r, rod, nod - 0.34 * home + 0.1 * (1 - r.lit),
    side * (0.05 * Math.sin(t * 0.9 + i) + 0.2 * home), side * -0.06 * home);
  turn(r, lamp, 0.16 * Math.sin(t * 2 + i) + 0.45 * home, 0, 0.14 * Math.sin(t * 1.6 + i * 1.7));
  const lure = 0.22 * ramp(u, 0.1, 0.45) * (1 - ramp(u, B.bite, 0.8));
  glow.scale.setScalar(Math.max(0.02, r.lit * (0.98 + 0.13 * Math.sin(t * 3.1 + i) + lure)));
}

/** The glowing fish comes up from the deep, circles below the lamp and jumps after it. */
function chase(r: AnglerRig, i: number, u: number, awake: boolean): void {
  const B = ANGLER_BEATS;
  const fish = r.prey[i];
  fish.visible = awake && u > 0.06 && u < B.bite;
  if (!fish.visible) return;
  const lure = r.lures[i];
  const a = r.clock * 2.4 + i * 3;
  const radius = 0.5 - 0.18 * ramp(u, 0.1, 0.5);
  const x = lure.x + Math.cos(a) * radius;
  const y = r.sea + lerp(-0.85, -0.02, ramp(u, 0.06, 0.34));
  const z = lure.z + 0.15 + Math.sin(a) * radius;
  const jump = clamp01((u - B.home) / (B.bite - B.home));
  let yaw = -a - Math.PI / 2;
  let pitch = 0;
  fish.position.set(x, y, z);
  if (jump > 0) {
    fish.position.lerp(r.mouth, jump);
    fish.position.y += 1.15 * Math.sin(Math.PI * jump);
    yaw = Math.PI / 2 - Math.atan2(r.mouth.x - x, z - r.mouth.z);
    pitch = 1.15 * (1 - 2 * jump);
  }
  fish.rotation.set(0, yaw + 0.25 * Math.sin(r.clock * 16), pitch, 'YZX');
}

function moveBody(r: AnglerRig, m: { wide: number; shut: number; lunge: number; gulp: boolean }): void {
  const t = r.clock;
  const { lit, fish } = r;
  const day = 1 - lit;
  const rest = lerp(-0.2 + 0.05 * Math.sin(t * 1.2), JAW_SHUT + 0.14 + 0.05 * Math.sin(t), day);
  const chew = m.gulp ? 0.07 * Math.sin(t * 15) : 0;
  r.jaw.rotation.x = lerp(lerp(rest, JAW_WIDE, m.wide), JAW_SHUT + chew, m.shut);
  const breath = 0.012 * Math.sin(t * (lit > 0.5 ? 1.8 : 1));
  const cheeks = m.gulp ? 0.035 * Math.sin(t * 7) : 0;
  fish.o.scale.set(1 + breath + cheeks, 1 - breath * 0.6, 1 + breath);
  fish.o.position.set(fish.p.x, fish.p.y + 0.05 * m.wide, fish.p.z + 0.1 * m.lunge);
  turn(r, fish, -0.17 * m.wide + 0.08 * m.shut + 0.03 * day, 0.03 * Math.sin(t * 0.6));
  const blink = Math.max(0, 1 - Math.abs((t % 4.3) - 0.12) / 0.12);
  r.lids.rotation.x = Math.max(blink * 1.9, day * 1.9, m.shut * 0.8);
  r.fins.forEach((fin, i) =>
    turn(r, fin, (0.1 + 0.3 * lit) * Math.sin(t * (2 + 2.5 * lit) + i * 0.4) - 0.5 * m.lunge));
  turn(r, r.tail, 0);
  r.tail.o.rotation.y += (0.1 + 0.22 * lit) * Math.sin(t * (1.4 + 2.4 * lit));
}

/** Down at the start of a round, up again with two fish before it ends. */
function lowerCage(r: AnglerRig, p: number, awake: boolean): void {
  const h = r.hoist;
  if (!h) return;
  const t = r.clock;
  const [hx, hy, hz] = h.hook;
  const down = r.lit > 0.4 ? ramp(p, 0.1, 0.28) * (1 - ramp(p, 0.74, 0.92)) : 0;
  const y = hy - 1.05 * down;
  h.cage.position.y = y;
  h.cage.rotation.z = 0.05 * Math.sin(t * 1.7) * (1 - down);
  h.cage.rotation.x = 0.04 * Math.sin(t * 1.3) * (1 - down);
  h.line.scale.y = Math.max(0.05, h.armY - y - 0.02);
  if (r.live) h.crank.rotation.x += (y - h.y) * 7;
  h.y = y;
  for (const k of [0, 1]) {
    const fish = r.prey[2 + k];
    const start = 0.4 + k * 0.1;
    fish.visible = awake && (p > start || p < 0.1);
    if (!fish.visible) continue;
    const held = p < 0.1 ? 1 : ramp(p, start, start + 0.16);
    const a = t * 1.7 + k * Math.PI;
    const radius = lerp(1, 0.11, held);
    fish.position.set(hx + Math.cos(a) * radius, y - 0.5 + 0.1 * k - 0.25 * (1 - held), hz + Math.sin(a) * radius);
    fish.rotation.set(0, -a - Math.PI / 2, (1 - down) * held * 0.5 * Math.sin(t * 13 + k * 2));
    fish.scale.setScalar(0.82);
  }
}
