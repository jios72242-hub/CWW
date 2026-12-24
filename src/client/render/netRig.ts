import * as THREE from 'three';
import { BUILDINGS } from '../../shared/config/buildings.ts';
import { DAMAGE_ALERT_RATIO } from '../../shared/sim/baseAlerts.ts';
import type { PlacedBuilding } from '../../shared/types.ts';

/**
 * Fishing net crane (levels 1-3). A finished catch in the snapshot sends the crane through one haul:
 * reel in, run the trolley home, tip the net over the box, go back out. Every move waits for the one
 * before it, so the haul can be interrupted at any moment. The box always follows the real stock and
 * nothing here adds a fish. Models without `netRevision` keep the older motion.
 */

/** Splashes and drips. Off in the smooth setting; the net itself keeps moving. */
export const netFx = { splash: true };

/** `readyQty` is clamped to this by the shared simulation (shelterSim.ts), one fish per place. */
export const NET_BOX_SLOTS = 10;

const REEL_SEC = 1.7;
const TRAVEL_SEC = 1.5;
const TIP_SEC = 0.65;
const FOLD_SEC = 0.9;
const DROP_SEC = 0.75;
/** Mouth angle when emptied over the box, and when the net is folded away. */
const TIP_ANGLE = -2.15;
const FOLD_ANGLE = -1.45;
const DRUM_RADIUS = 0.09;
const SHEAVE_RADIUS = 0.062;

export type NetGoal = 'fish' | 'haul' | 'park' | 'stow';

interface Slot {
  node: THREE.Object3D;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

function slots(mesh: THREE.Object3D, name: string): Slot[] {
  const out: Slot[] = [];
  for (let i = 0; ; i++) {
    const node = mesh.getObjectByName(`${name}${i}`);
    if (!node) return out;
    // Turned from its modelled pose around the vertical, whatever roll the model gave it.
    node.rotation.reorder('YXZ');
    out.push({ node, x: node.position.x, y: node.position.y, z: node.position.z, yaw: node.rotation.y });
  }
}

export function bindNetRig(mesh: THREE.Object3D) {
  const node = (name: string) => mesh.getObjectByName(name);
  const crane = node('crane');
  const trolley = node('trolley');
  const hoist = node('hoist');
  const mouth = node('mouth');
  const bag = node('bag');
  const ropeRun = node('ropeRun');
  const ropeDrop = node('ropeDrop');
  if (mesh.userData.netRevision !== 1 || !crane || !trolley || !hoist || !mouth || !bag || !ropeRun || !ropeDrop) {
    return undefined;
  }
  const data = mesh.userData;
  return {
    crane, trolley, hoist, mouth, bag, ropeRun, ropeDrop,
    winch: node('winch'),
    sheaves: [node('sheave0'), node('sheave1')],
    flag: node('flag'),
    sign: node('sign'),
    bait: node('bait'),
    floats: slots(mesh, 'float'),
    catches: slots(mesh, 'catch'),
    drops: slots(mesh, 'drop'),
    stock: slots(mesh, 'stock'),
    boomY: Number(data.boomY),
    boomSlope: Number(data.boomSlope),
    seaZ: Number(data.seaZ),
    dumpZ: Number(data.dumpZ),
    raisedY: Number(data.raisedY),
    seaY: Number(data.seaY),
    bail: Number(data.bail),
    boxTop: Number(data.boxTop),
    /** `live` is false until the first sync, which must not animate. */
    live: false,
    clock: 0,
    yaw: 0,
    /** 0 afloat .. 1 raised; 0 over the sea .. 1 over the box; 0 level .. 1 tipped; 0 open .. 1 folded. */
    reel: 0,
    travel: 0,
    tip: 0,
    fold: 0,
    hauling: false,
    emptied: false,
    /** Seconds since the net tipped; negative while no fish are falling. */
    drop: -1,
    dropping: 0,
    /** Fish in the box as drawn, never above the snapshot. */
    shown: 0,
    ready: 0,
    load: 0,
    raised: 0,
    dropped: 0,
    splashIn: 1.5,
    /** Set for one frame when water is disturbed; the scene turns it into a small burst. */
    splash: 0
  };
}
export type NetRig = NonNullable<ReturnType<typeof bindNetRig>>;

const approach = (from: number, to: number, step: number) =>
  from < to ? Math.min(to, from + step) : Math.max(to, from - step);
const soft = (x: number) => x * x * (3 - 2 * x);
const ease = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt));

/** What the crane should be doing, read from the snapshot. */
export function netGoal(built: boolean, open: boolean, ready: number, hauling: boolean): NetGoal {
  if (!built || !open) return 'stow';
  if (hauling) return 'haul';
  return ready >= NET_BOX_SLOTS ? 'park' : 'fish';
}

/** Yaw of the crane once it has finished turning; the shadow cache keys on it. */
export function netShadowTurn(r: NetRig, sideYaw: number | null): number {
  return sideYaw !== null && Math.abs(r.yaw - sideYaw) < 1e-3 ? sideYaw : 0;
}

/**
 * @param sideYaw direction of the open water (`WALL_SIDE_YAW`), or null when there is none
 */
export function syncNetRig(r: NetRig, b: PlacedBuilding, sideYaw: number | null, dt: number): boolean {
  const built = b.hp > 0 && (b.constructionSec ?? 0) <= 0;
  const ready = built ? Math.min(NET_BOX_SLOTS, b.readyQty) : 0;
  const step = Math.max(0, dt);
  /** Better winches work faster, so a haul always ends before the next catch is due. */
  const pace = step * (0.85 + 0.15 * b.level);
  const period = BUILDINGS[b.kind].levels[b.level].productionIntervalSec ?? 1;
  const progress = built ? THREE.MathUtils.clamp(b.progressSec / period, 0, 1) : 0;
  const open = sideYaw !== null;
  const worn = b.maxHp > 0 && b.hp / b.maxHp <= DAMAGE_ALERT_RATIO;
  r.splash = 0;
  if (!r.live) {
    r.live = true;
    r.yaw = sideYaw ?? 0;
    r.shown = r.ready = ready;
    r.load = progress;
    const goal = netGoal(built, open, ready, false);
    r.reel = goal === 'fish' ? 0 : 1;
    r.travel = r.fold = goal === 'stow' ? 1 : 0;
    r.raised = built && ready >= NET_BOX_SLOTS ? 1 : 0;
    r.dropped = worn ? 1 : 0;
  }
  if (built) r.clock += step;

  // -- the snapshot decides: a bigger stock starts a haul, a smaller one empties the box at once ----
  if (ready > r.ready && open && built) {
    r.hauling = true;
    r.emptied = false;
  }
  r.ready = ready;
  if (r.shown > ready) r.shown = ready;
  // The net has to come home and fold before the crane may turn to another side.
  const turning = open && Math.abs(r.yaw - sideYaw) > 1e-3;
  if (!built || !open) r.hauling = false;
  const goal = turning ? 'stow' : netGoal(built, open, ready, r.hauling);
  if (goal !== 'haul') r.emptied = false;
  if (turning && r.fold > 0.98) {
    const gap = Math.atan2(Math.sin(sideYaw - r.yaw), Math.cos(sideYaw - r.yaw));
    r.yaw = Math.abs(gap) < step * 1.6 ? sideYaw : r.yaw + Math.sign(gap) * step * 1.6;
  }

  // -- interlocks: up before in, in before tip, level before out, out before down ---------------
  const home = goal === 'stow' || (goal === 'haul' && !r.emptied);
  const up = goal !== 'fish' && !(goal === 'haul' && r.emptied);
  r.fold = approach(r.fold, goal === 'stow' && r.travel > 0.98 && r.tip < 0.02 ? 1 : 0, pace / FOLD_SEC);
  r.tip = approach(r.tip, goal === 'haul' && !r.emptied && r.travel > 0.995 ? 1 : 0, pace / TIP_SEC);
  if (r.tip < 0.02 && r.fold < 0.02) {
    if (home) { if (r.reel > 0.995) r.travel = approach(r.travel, 1, pace / TRAVEL_SEC); }
    else r.travel = approach(r.travel, 0, pace / TRAVEL_SEC);
  }
  const wet = r.reel < 0.2;
  if (up || home) r.reel = approach(r.reel, 1, pace / REEL_SEC);
  else if (r.travel < 0.005 && r.fold < 0.02) r.reel = approach(r.reel, 0, pace / REEL_SEC);
  if (wet !== r.reel < 0.2) r.splash = 6;

  // -- fish fall while the net is tipped; the box fills with whatever the snapshot holds by then ----
  if (r.drop < 0 && r.tip > 0.62 && goal === 'haul' && !r.emptied) {
    r.drop = 0;
    r.dropping = Math.min(r.drops.length, Math.ceil(ready - r.shown));
  }
  if (r.drop >= 0) {
    r.drop += step;
    if (r.drop > DROP_SEC * 0.7) r.shown = Math.min(ready, r.shown + step * Math.max(6, (ready - r.shown) * 8));
    if (r.drop > DROP_SEC + 0.2) {
      r.drop = -1;
      r.shown = ready;
      r.emptied = true;
    }
  }
  if (r.hauling && r.emptied && r.travel < 0.005 && r.reel < 0.005) r.hauling = false;
  if (r.hauling && r.emptied && ready >= NET_BOX_SLOTS && r.travel < 0.005) r.hauling = false;
  // Nothing was seen being hauled in (no open side): the stock simply stands in the box.
  if (goal === 'stow' || (goal !== 'haul' && r.drop < 0)) r.shown = ready;

  // -- poses -----------------------------------------------------------------------------------------
  const afloat = 1 - r.reel;
  const carrying = r.hauling && !r.emptied && r.drop < 0;
  r.load = ease(r.load, carrying ? 1 : r.hauling || goal !== 'fish' ? 0 : progress, carrying ? 4 : 2.4, step);
  const swell = Math.sin(r.clock * 1.25) * 0.020 + Math.sin(r.clock * 0.83 + 1.1) * 0.013;
  const travel = soft(r.travel);
  const z = THREE.MathUtils.lerp(r.seaZ, r.dumpZ, travel);
  const trolleyY = r.boomY + r.boomSlope * z;
  const mouthY = THREE.MathUtils.lerp(r.seaY + (swell - r.load * 0.022) * afloat, r.raisedY, soft(r.reel));
  const drop = trolleyY - (mouthY + r.bail);
  const swing = Math.sin(r.clock * 2.1) * 0.035 * r.reel * (1 - r.fold) * (1 - r.tip);
  r.crane.rotation.y = r.yaw;
  r.trolley.position.set(0, trolleyY, z);
  r.hoist.position.y = -drop;
  r.ropeDrop.scale.y = Math.max(0.01, drop + r.ropeDrop.position.y);
  const slope = Math.atan(r.boomSlope);
  r.ropeRun.rotation.x = -slope;
  r.ropeRun.scale.z = Math.max(0.01, (z - r.ropeRun.position.z) / Math.cos(slope));
  const wound = drop + (r.seaZ - z);
  if (r.winch) r.winch.rotation.x = wound / DRUM_RADIUS;
  for (const s of r.sheaves) if (s) s.rotation.x = -(drop + z) / SHEAVE_RADIUS;
  r.mouth.rotation.set(
    soft(r.tip) * TIP_ANGLE + soft(r.fold) * FOLD_ANGLE + swing + Math.sin(r.clock * 1.05 + 0.6) * 0.045 * afloat,
    0,
    Math.sin(r.clock * 0.9) * 0.05 * afloat
  );
  // A catch pulls the bag down; tipped or folded, the slack net falls together.
  const slack = Math.max(soft(r.tip) * 0.42, soft(r.fold) * 0.72);
  const pull = 0.86 + 0.2 * r.load + 0.05 * r.reel;
  r.bag.scale.set(1 - soft(r.fold) * 0.35, pull * (1 - slack), 1 - soft(r.fold) * 0.45);
  const struggle = r.load * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(r.clock * 0.7)));
  r.bag.rotation.set(Math.sin(r.clock * 6.3) * 0.03 * struggle, 0, Math.sin(r.clock * 7.7 + 0.8) * 0.035 * struggle);
  for (let i = 0; i < r.floats.length; i++) {
    const f = r.floats[i];
    f.node.position.y = f.y + afloat * (Math.sin(r.clock * 1.9 + i * 1.83) * 0.016 - r.load * 0.010);
  }
  for (let i = 0; i < r.catches.length; i++) {
    const c = r.catches[i];
    const inside = r.drop >= 0 ? 0 : THREE.MathUtils.clamp(r.load * r.catches.length - i + 0.25, 0, 1);
    c.node.visible = built && inside > 0.02;
    if (!c.node.visible) continue;
    c.node.scale.setScalar(0.4 + 0.6 * inside);
    c.node.rotation.y = c.yaw + Math.sin(r.clock * (7 + i) + i * 2.1) * 0.34 + r.clock * 0.35 * afloat * (i % 2 ? 1 : -1);
    c.node.position.y = c.y + Math.sin(r.clock * 3.1 + i * 1.7) * 0.022;
  }
  for (let i = 0; i < r.drops.length; i++) {
    const d = r.drops[i];
    const t = (r.drop - i * 0.09) / (DROP_SEC * 0.72);
    d.node.visible = r.drop >= 0 && i < r.dropping && t > 0 && t < 1;
    if (!d.node.visible) continue;
    d.node.position.set(d.x, THREE.MathUtils.lerp(r.raisedY - 0.16, r.boxTop - 0.2, t * t), d.z - 0.12 * t);
    d.node.rotation.y = d.yaw + t * 3;
  }
  for (let i = 0; i < r.stock.length; i++) {
    const s = r.stock[i];
    const seat = THREE.MathUtils.clamp(r.shown - i, 0, 1);
    s.node.visible = seat > 0;
    s.node.position.y = s.y + 0.1 * (1 - seat);
    s.node.scale.setScalar(0.6 + 0.4 * seat);
  }
  if (r.bait) r.bait.rotation.x = Math.sin(r.clock * 1.6) * 0.08;

  // -- water, flag and sign ----------------------------------------------------------------------
  if (built && afloat > 0.95 && r.load > 0.3) {
    r.splashIn -= step * (0.5 + r.load);
    if (r.splashIn <= 0) {
      r.splashIn = 1.7 + (Math.sin(r.clock * 12.9) * 0.5 + 0.5) * 1.8;
      r.splash = 2;
    }
  }
  r.raised = ease(r.raised, built && ready >= NET_BOX_SLOTS && r.shown >= NET_BOX_SLOTS ? 1 : 0, 5, step);
  r.dropped = ease(r.dropped, worn ? 1 : 0, 5, step);
  if (r.flag) {
    r.flag.visible = r.raised > 0.02;
    r.flag.rotation.x = -1.75 * (1 - r.raised);
  }
  if (r.sign) {
    r.sign.visible = r.dropped > 0.02;
    r.sign.rotation.x = 1.5 * (1 - r.dropped);
    r.sign.rotation.z = r.dropped * Math.sin(r.clock * 1.4) * 0.05;
  }
  return built;
}

/** Where the net is right now, in the building's own frame; for splashes. */
export function netPoint(r: NetRig, out: THREE.Vector3): THREE.Vector3 {
  const z = r.trolley.position.z;
  return out.set(Math.sin(r.yaw) * z, r.seaY + 0.05, Math.cos(r.yaw) * z);
}
