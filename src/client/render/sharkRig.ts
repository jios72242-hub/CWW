import * as THREE from 'three';
import { bindNotices, ease, ramp, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Shark patrol, levels 1-3 (gallery sample, not a building of the game yet). While `working`, each
 * shark takes a fish from the hook, swims one round outside and comes home; otherwise it finishes its
 * round and circles in the ring. The lane is a picture: whom a shark chases belongs to the game.
 */
export interface SharkState extends SampleState {
  /** Raw fish left in the box: how many are visible. */
  food: number;
}

/** Seconds under the hook, for one lap in the ring and for one round outside. */
export const SHARK_TIMES = { bite: 1.5, home: 6.2, round: 13.5 };
/** Share of the bite after which the bait is gone. */
const SWALLOW = 0.52;
const GATE_Z = 4.15;
const NODES = ['pen', 'gate', 'line', 'snack', 'crank', 'bell'] as const;

const lane = (points: number[][]) =>
  new THREE.CatmullRomCurve3(points.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
// Both start below the hook with the same heading, so that a shark changes over without a jump.
const HOME = lane([
  [-0.3, 2.22], [0.22, 2.26], [0.52, 2.72], [0.5, 3.28], [0.08, 3.62], [-0.42, 3.42], [-0.62, 2.86]
]);
const ROUND = lane([
  [-0.3, 2.22], [0.22, 2.26], [0.5, 2.7], [0.28, 3.45], [0.04, 4.25], [0.45, 5.25], [1.7, 5.55], [3.1, 5.05], [4.2, 5.55],
  [3.9, 6.8], [2.4, 7.35], [0.8, 7.05], [0.02, 6.05], [-0.04, 5.05], [-0.06, 4.25], [-0.46, 3.4], [-0.64, 2.78]
]);

const turnTo = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

export function bindSharkRig(mesh: THREE.Object3D) {
  const u = mesh.userData as { pen?: number[]; drop: number; hook: number[]; rest: number; sea: number };
  if (!u.pen) return undefined;
  const get = (name: string) => mesh.getObjectByName(name);
  const found = NODES.map(name => [name, get(name)] as const);
  const hookNode = get('hook');
  const list = (name: string, count: number) => Array.from({ length: count }, (_, i) => get(name + i));
  const sharks = Array.from({ length: get('shark1') ? 2 : 1 }, (_, i) => ({
    body: get(`shark${i}`)!, rear: get(`rear${i}`)!, fluke: get(`fluke${i}`)!, jaw: get(`jaw${i}`)!, wake: get(`wake${i}`)!,
    /** The second shark swims the mirrored lanes. */
    side: i ? -1 : 1,
    /** Place on the lane, 0..1. */
    u: i ? 0.45 : 0.8,
    out: false,
    /** Seconds left upright under the hook. */
    hold: 0,
    fed: false, beat: i * 1.3, yaw: 0, pitch: 0
  }));
  const foods = list('food', 4);
  const splashes = list('splash', 6);
  if (!hookNode || found.some(([, node]) => !node) || [...foods, ...splashes].some(o => !o)) return undefined;
  if (sharks.some(k => !k.body || !k.rear || !k.fluke || !k.jaw || !k.wake)) return undefined;
  const nodes = Object.fromEntries(found) as Record<(typeof NODES)[number], THREE.Object3D>;
  const spare = get('wake1');
  if (sharks.length < 2 && spare) spare.visible = false;
  for (const o of splashes) o!.visible = false;
  return {
    mesh, ...nodes, hookNode, sharks, beacon: get('beacon'),
    foods: foods as THREE.Object3D[], splashes: splashes as THREE.Object3D[],
    hook: u.hook, rest: u.rest, sea: u.sea, drop: u.drop,
    penY: nodes.pen.position.y, gateY: nodes.gate.position.y,
    notices: bindNotices(mesh), clock: 0, live: false,
    /** 0..1: how far the gate is open and the hook lowered. */
    open: 0, low: 0,
    /** A fish hangs on the hook. */
    baited: true,
    /** Seconds the bell still rings, seconds since the last splash. */
    ring: 0, splash: 99,
    at: new THREE.Vector3(), way: new THREE.Vector3()
  };
}
export type SharkRig = NonNullable<ReturnType<typeof bindSharkRig>>;
type Shark = SharkRig['sharks'][number];

export function syncSharkRig(r: SharkRig, s: SharkState, dt: number): void {
  const step = s.built ? Math.max(0, dt) : 0;
  const fishing = s.working && s.food > 0;
  r.clock += step;
  r.splash += step;
  r.ring = Math.max(0, r.ring - step);
  let atGate = 0;
  let hookLow = 0;
  let away = false;
  r.sharks.forEach((k, i) => {
    advance(r, k, r.sharks[1 - i], fishing, step);
    const bite = k.hold > 0 ? 1 - k.hold / SHARK_TIMES.bite : 0;
    if (k.hold > 0) hookLow = Math.max(hookLow, 1 - ramp(bite, 0.55, 0.9));
    else if (!k.out && fishing) hookLow = Math.max(hookLow, ramp(k.u, 0.8, 1));
    swim(r, k, i, bite, step);
    if (!k.out) return;
    away ||= r.at.z > 4.6;
    atGate = Math.max(atGate, ramp(Math.hypot(r.at.x, r.at.z - GATE_Z), 1.75, 1.05));
  });
  const settle = r.live ? step : 9;
  r.low = ease(r.low, hookLow, 7, settle);
  r.open = ease(r.open, atGate, 5.5, settle);
  if (s.food > 0 && r.low < 0.06) r.baited = true;
  r.snack.visible = r.baited && s.food > 0;
  r.foods.forEach((f, i) => { f.visible = i < s.food; });
  moveStation(r, away);
  syncNotices(r.notices, false, s, r.clock, step, !r.live);
  r.live = true;
}

/** Bite, round outside, next bite; laps in the ring while there is no fish or the other shark is at the hook. */
function advance(r: SharkRig, k: Shark, other: Shark | undefined, fishing: boolean, step: number): void {
  const T = SHARK_TIMES;
  if (k.hold > 0) {
    k.hold = Math.max(0, k.hold - step);
    if (!k.fed && 1 - k.hold / T.bite > SWALLOW) {
      k.fed = true;
      r.baited = false;
      r.splash = 0;
    }
    if (k.hold === 0) {
      k.out = true;
      k.u = 0;
    }
    return;
  }
  k.u += step / (k.out ? T.round : T.home);
  if (k.u < 1) return;
  k.u = 0;
  k.out = false;
  if (!fishing || (other && other.hold > 0)) return;
  k.hold = T.bite;
  k.fed = false;
  r.ring = 1.4;
}

/** Puts one shark on its lane and leaves that place in `r.at`. */
function swim(r: SharkRig, k: Shark, i: number, bite: number, step: number): void {
  const t = r.clock;
  const curve = k.out ? ROUND : HOME;
  curve.getPointAt(k.u, r.at);
  curve.getTangentAt(k.u, r.way);
  r.at.x *= k.side;
  const { x, z } = r.at;
  const wild = k.out && z > 4.6;
  const up = k.hold > 0 ? ramp(bite, 0.1, 0.5) * (1 - ramp(bite, 0.6, 1)) : 0;
  const yaw = Math.atan2(r.way.x * k.side, r.way.z);
  const lean = turnTo(k.yaw, yaw) / Math.max(step, 1 / 120);
  k.yaw = r.live ? k.yaw + turnTo(k.yaw, yaw) * Math.min(1, step * 9) : yaw;
  k.pitch = ease(k.pitch, up * 1.12, 12, r.live ? step : 9);
  k.beat += step * (up > 0.2 ? 11 : wild ? 8.2 : 4.6);
  // Out of the water the snout meets the bait: the tail stays below, the body turns around it.
  const reach = Math.sin(k.pitch);
  k.body.position.set(
    x + (r.hook[0] - x - Math.sin(k.yaw) * 0.4) * reach * 0.9,
    r.sea - 0.17 + 0.025 * Math.sin(t * 1.3 + i * 2) + 0.5 * reach,
    z + (r.hook[2] - z - Math.cos(k.yaw) * 0.4) * reach * 0.9
  );
  const amp = wild ? 0.17 : 0.13;
  const roll = THREE.MathUtils.clamp(-lean * 0.1, -0.22, 0.22) * (1 - reach);
  k.body.rotation.set(-k.pitch, k.yaw + 0.055 * Math.sin(k.beat), roll, 'YXZ');
  k.rear.rotation.y = -amp * Math.sin(k.beat - 0.9);
  k.fluke.rotation.y = -(amp + 0.16) * Math.sin(k.beat - 1.8);
  if (k.hold > 0) {
    const chew = bite > 0.56 ? 0.1 * Math.max(0, Math.sin(bite * 40)) : 0;
    k.jaw.rotation.x = 0.62 * ramp(bite, 0.18, 0.42) * (1 - ramp(bite, SWALLOW, 0.56)) + chew;
  } else k.jaw.rotation.x = 0.03 + 0.03 * Math.sin(t * 1.1 + i);
  // A flat ring runs out around the fin whenever it cuts the surface.
  const q = (t * (wild ? 1.5 : 0.8) + i * 0.5) % 1;
  k.wake.visible = up < 0.3;
  k.wake.position.set(k.body.position.x - Math.sin(k.yaw) * 0.1, r.sea + 0.02, k.body.position.z - Math.cos(k.yaw) * 0.1);
  k.wake.scale.set(0.1 + 0.3 * q, 0.8 * (1 - q) + 0.05, 0.1 + 0.3 * q);
}

function moveStation(r: SharkRig, away: boolean): void {
  const t = r.clock;
  const [hx, hy, hz] = r.hook;
  const hookY = hy - r.rest - 0.52 * r.low;
  const jerk = r.splash < 1.2 ? 0.35 * Math.exp(-r.splash * 3) * Math.sin(r.splash * 14) : 0;
  r.hookNode.position.y = hookY;
  r.hookNode.rotation.x = 0.06 * Math.sin(t * 1.4);
  r.hookNode.rotation.z = 0.05 * Math.sin(t * 1.1) + jerk;
  r.line.scale.y = hy - hookY;
  r.crank.rotation.z = r.low * 9;
  // Level 1 has a line of floats that lets go on one side and hangs down; later levels drop a gate.
  if (r.drop) r.gate.position.y = r.gateY + r.drop * r.open;
  else r.gate.rotation.z = -1.38 * r.open;
  r.pen.position.y = r.penY + 0.022 * Math.sin(t * 1.1);
  r.pen.rotation.x = 0.01 * Math.sin(t * 0.9);
  r.pen.rotation.z = 0.012 * Math.sin(t * 1.2 + 1);
  r.bell.rotation.z = r.ring > 0 ? 0.55 * Math.sin(t * 17) * Math.min(1, r.ring) : 0.03 * Math.sin(t * 1.2);
  r.beacon?.scale.setScalar(away ? 1 + 0.3 * Math.max(0, Math.sin(t * 7)) : 0.62);
  r.splashes.forEach((drop, i) => {
    const a = r.splash - i * 0.02;
    drop.visible = a > 0 && a < 0.75;
    if (!drop.visible) return;
    const angle = i * 1.05 + 0.3;
    const radius = 0.22 + a * 0.9;
    drop.position.set(hx + Math.cos(angle) * radius, r.sea + 2.5 * a - 4.4 * a * a, hz + Math.sin(angle) * radius);
    drop.scale.setScalar(1.25 - a);
  });
}
