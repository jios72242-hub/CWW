import * as THREE from 'three';
import { approach, bindNotices, clamp01, ease, ramp, soft, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Crab salvage station, levels 1-3. The frame leans out, the cage dives with the crab,
 * comes home and the crab puts the finds into their bins. A trip home with goods starts only when the
 * state holds more scrap than before; the bins never show more than the state. Souvenirs (slipper, cup)
 * go to the shelf and are decoration.
 */

export interface CrabState extends SampleState {
  /** Share of the current trip, 0..1. The crab rests on deck for the first part of it. */
  progress: number;
  /** Scrap per bin, in the order of the model's labels: timber, bottles, coils, plates. */
  bins: readonly number[];
  /** Pieces at which a bin looks heaped. */
  binCap: number;
  /** Pieces the whole station holds; every bin heaped when left out. */
  capacity?: number;
  /** Souvenirs on the shelf, 0..2. */
  souvenirs: number;
}

/** The crab stays on deck for this share of a trip, so that players get to see it. */
export const CRAB_REST = 0.35;
const LIFT_SPEED = 1.15;
const SWING_SEC = 1.9;
const HAND_SEC = 1.2;
const TOSS_SEC = 1.5;
/** Share of a hand-over at which the claw lets go. */
const RELEASE = 0.56;
const DIVE = 0.12;
const REACH = 0.34;
const MAX_LOAD = 4;

interface Load {
  node: THREE.Object3D;
  /** Bin index, or -1 - n for souvenir n. */
  to: number;
}

export function bindCrabRig(mesh: THREE.Object3D) {
  const data = mesh.userData;
  const node = (name: string) => mesh.getObjectByName(name);
  const need = ['frame', 'cage', 'crab', 'ropeRun', 'ropeDrop', 'winch', 'weight', 'armL', 'armR', 'clawL', 'clawR'];
  if (data.ecologyRevision !== 1 || need.some(name => !node(name))) return undefined;
  const bins = data.bins as number[][];
  const [footY, footZ] = data.foot as number[];
  const [winchY, winchZ] = data.winch as number[];
  const arm = (side: 'L' | 'R', sign: number) => ({
    sign, arm: node(`arm${side}`)!, claw: node(`claw${side}`)!, pinch: node(`pinch${side}`)
  });
  return {
    mesh, frame: node('frame')!, cage: node('cage')!, crab: node('crab')!, ropeRun: node('ropeRun')!, ropeDrop: node('ropeDrop')!,
    winch: node('winch')!, weight: node('weight')!, weightRope: node('weightRope'), sorter: node('sorter'), eyes: node('eyes'),
    sheaves: [node('sheave0'), node('sheave1')], legs: [node('legs0'), node('legs1')],
    arms: [arm('L', -1), arm('R', 1)],
    items: [0, 1, 2, 3].map(i => node(`item${i}`)!), keepsakes: [node('slipper')!, node('mug')!],
    shelf: [node('shelfSlipper'), node('shelfMug')],
    bins: bins.map((at, i) => {
      const fill = node(`fill${i}`)!;
      return { at: new THREE.Vector3().fromArray(at), fill, y: fill.position.y, shown: 0, stock: 0 };
    }),
    shelfAt: new THREE.Vector3().fromArray(data.shelf as number[]),
    notices: bindNotices(mesh),
    footY, footZ, winchY, winchZ, arm: Number(data.arm), bail: Number(data.bail), padY: Number(data.padY), seaY: Number(data.seaY),
    tiltIn: Number(data.tiltIn), tiltOut: Number(data.tiltOut), drum: Number(data.drum), fillRise: Number(data.fillRise),
    /** Lowest cage floor that still clears bins and rim while the frame swings. */
    clear: Number(data.clearY) + Number(data.magnet) + 0.04,
    weightTop: Number(data.weightTop), weightLow: Number(data.weightLow), weightHang: Number(data.weightHang),
    crabY: node('crab')!.position.y, crabZ: node('crab')!.position.z,
    live: false, clock: 0,
    /** 0 over the deck .. 1 over the sea; 0 down (pad or sea) .. 1 lifted. */
    tilt: 0, lift: 0,
    returning: false,
    load: [] as Load[],
    /** Seconds into the current hand-over. */
    hand: 0,
    landed: false,
    total: 0, souvenirs: 0, shelfShown: 0,
    sway: 0, lastZ: 0, turn: 0, lean: 0,
    from: new THREE.Vector3(), held: new THREE.Vector3(),
    /** Set for one frame when the cage breaks the surface. */
    splash: 0
  };
}
export type CrabRig = NonNullable<ReturnType<typeof bindCrabRig>>;

const head = (r: CrabRig, tilt: number) => {
  const a = THREE.MathUtils.lerp(r.tiltIn, r.tiltOut, tilt);
  return { a, y: r.footY + r.arm * Math.cos(a), z: r.footZ + r.arm * Math.sin(a) };
};
const run = (r: CrabRig, h: { y: number; z: number }) => Math.hypot(h.y - r.winchY, h.z - r.winchZ);

/** Height of the cage's eye. The sea or the pad below, the swing height above. */
function eyeY(r: CrabRig, headY: number): number {
  const low = r.tilt > 0.5 ? r.seaY - DIVE : r.padY + r.bail;
  const high = Math.min(Math.max(r.clear, r.padY + 0.04) + r.bail, headY - 0.07);
  return THREE.MathUtils.lerp(low, high, soft(r.lift));
}

/** Arm pitch over one hand-over: back to the basket, over the head, out to the bin, home. */
function pitchAt(t: number, front: number): number {
  if (t < 0.24) return -2.35 * soft(t / 0.24);
  if (t < 0.50) return THREE.MathUtils.lerp(-2.35, front, soft((t - 0.24) / 0.26));
  if (t < 0.70) return front;
  return front * (1 - soft((t - 0.70) / 0.30));
}

export function syncCrabRig(r: CrabRig, s: CrabState, dt: number): boolean {
  const step = s.built ? Math.max(0, dt) : 0;
  const first = !r.live;
  const progress = clamp01(s.progress);
  const cap = Math.max(1, s.binCap);
  const stock = r.bins.map((_, i) => (s.built ? Math.max(0, Math.floor(s.bins[i] ?? 0)) : 0));
  const total = stock.reduce((a, b) => a + b, 0);
  const souvenirs = Math.min(2, Math.max(0, Math.floor(s.souvenirs)));
  const full = s.built && total >= (s.capacity ?? cap * r.bins.length);
  r.clock += step;
  r.splash = 0;

  // -- the state decides: more scrap than before brings the crab home with exactly that much ---------------
  if (first) {
    r.tilt = s.built && s.working && !full && progress >= CRAB_REST ? 1 : 0;
    r.shelfShown = souvenirs;
    r.bins.forEach((b, i) => { b.shown = b.stock = stock[i]; });
  } else if (s.built) {
    r.bins.forEach((b, i) => {
      for (let n = b.stock; n < stock[i] && r.load.length < MAX_LOAD; n++) r.load.push({ node: r.items[i], to: i });
    });
    for (let n = r.souvenirs; n < souvenirs; n++) r.load.push({ node: r.keepsakes[n], to: -1 - n });
    if (total > r.total || souvenirs > r.souvenirs) r.returning = true;
  }
  r.bins.forEach((b, i) => {
    b.stock = stock[i];
    b.shown = Math.min(b.shown, stock[i]);
  });
  r.shelfShown = Math.min(r.shelfShown, souvenirs);
  r.total = total;
  r.souvenirs = souvenirs;

  // -- interlocks: up before swinging, all the way across before going down --------------------------------
  const away = s.built && s.working && !full && !r.returning && progress >= CRAB_REST;
  const target = away ? 1 : 0;
  const wasWet = r.tilt > 0.5 && r.lift < 0.3;
  const h0 = head(r, r.tilt);
  const span = Math.max(0.2, Math.min(Math.max(r.clear, r.padY + 0.04) + r.bail, h0.y - 0.07) - (r.tilt > 0.5 ? r.seaY - DIVE : r.padY + r.bail));
  if (r.tilt !== target) {
    if (r.lift >= 1) r.tilt = approach(r.tilt, target, step / SWING_SEC);
    else r.lift = approach(r.lift, 1, step * LIFT_SPEED / span);
  } else r.lift = approach(r.lift, 0, step * LIFT_SPEED / span);
  if (!first && wasWet !== (r.tilt > 0.5 && r.lift < 0.3)) r.splash = 8;

  // -- frame, ropes, counterweight -----------------------------------------------------------------------
  const h = head(r, soft(r.tilt));
  const under = r.tilt > 0.999 && r.lift < 0.05;
  const y = eyeY(r, h.y) + (under ? Math.sin(r.clock * 1.3) * 0.025 + Math.max(0, Math.sin(r.clock * 4.1) * Math.sin(r.clock * 0.9)) * -0.035 : 0);
  if (first) r.lastZ = h.z;
  const speed = step > 0 ? (h.z - r.lastZ) / step : 0;
  r.lastZ = h.z;
  if (step > 0) r.sway = ease(r.sway, speed * 0.17, 3.2, step);
  const airborne = r.lift * (r.tilt > 0 && r.tilt < 1 ? 1 : 0.4);
  r.frame.rotation.x = h.a;
  r.cage.position.set(0, y, h.z);
  r.cage.rotation.x = r.sway + Math.sin(r.clock * 2.6) * 0.035 * airborne;
  r.cage.rotation.y = under ? Math.sin(r.clock * 0.7) * 0.25 : Math.sin(r.clock * 1.4) * 0.05 * airborne;
  r.ropeDrop.position.set(0, h.y, h.z);
  r.ropeDrop.scale.y = Math.max(0.01, h.y - y);
  const length = run(r, h);
  r.ropeRun.rotation.x = -Math.atan2(h.y - r.winchY, h.z - r.winchZ);
  r.ropeRun.scale.z = length;
  const paid = length + h.y - y;
  r.winch.rotation.x = paid / r.drum;
  for (const sheave of r.sheaves) if (sheave) sheave.rotation.x = -paid / 0.058;
  const home = head(r, 0);
  const out = head(r, 1);
  const least = run(r, home) + home.y - Math.max(r.clear, r.padY + 0.04) - r.bail;
  const most = run(r, out) + out.y - r.seaY + DIVE;
  r.weight.position.y = THREE.MathUtils.lerp(r.weightLow, r.weightTop, clamp01((paid - least) / (most - least)));
  if (r.weightRope) r.weightRope.scale.y = Math.max(0.01, r.weightHang - r.weight.position.y - 0.15);

  // -- hand-overs, one piece at a time ---------------------------------------------------------------------
  const docked = r.tilt === 0 && r.lift <= 0;
  const job = docked && s.built ? r.load[0] : undefined;
  const toss = !!job && job.to < 0;
  const duration = toss ? TOSS_SEC : HAND_SEC;
  let aimed = true;
  if (r.sorter) {
    // The wanted compartment turns to the crab before the claw moves.
    const want = job && job.to >= 0 ? Math.PI - (job.to * Math.PI) / 2 : r.sorter.rotation.y;
    const gap = Math.atan2(Math.sin(want - r.sorter.rotation.y), Math.cos(want - r.sorter.rotation.y));
    aimed = Math.abs(gap) < 0.02;
    r.sorter.rotation.y += Math.sign(gap) * Math.min(Math.abs(gap), step * 2.6);
  }
  if (job && aimed) r.hand += step;
  const t = job ? clamp01(r.hand / duration) : 0;
  const bin = job && job.to >= 0 ? r.bins[job.to] : undefined;
  const turn = bin ? Math.atan2(bin.at.x, bin.at.z - h.z) * 0.92 : toss ? 0.45 : 0;
  r.turn = first ? 0 : ease(r.turn, t > 0.12 || !job ? turn : r.turn, 7, step);
  r.lean = first ? 0 : ease(r.lean, job && !toss ? 1 : 0, 5, step);
  r.crab.rotation.y = r.turn;
  r.crab.position.z = r.crabZ + r.lean * 0.085;
  r.crab.position.y = r.crabY + Math.sin(r.clock * 2.1) * 0.006 * (1 - r.tilt);

  const active = job ? (turn > 0.05 ? 1 : turn < -0.05 ? 0 : job.to % 2 === 0 ? 1 : 0) : -1;
  const shoulder = y - r.bail + 0.17;
  const front = bin ? THREE.MathUtils.clamp(Math.asin(clamp01(Math.abs(shoulder - bin.at.y - 0.07) / REACH)) * Math.sign(shoulder - bin.at.y - 0.07), -0.6, 0.6) : -0.5;
  r.arms.forEach((a, i) => {
    const busy = i === active;
    const dig = under ? Math.sin(r.clock * 3.4 + i * Math.PI) : 0;
    const pitch = busy ? pitchAt(t, front) : under ? 0.15 + dig * 0.35 : Math.sin(r.clock * 1.6 + i * 2.1) * 0.10 - 0.05;
    a.arm.rotation.x = first ? pitch : busy ? pitch : ease(a.arm.rotation.x, pitch, 9, step);
    a.arm.rotation.y = busy ? -a.sign * 0.25 * ramp(t, 0.05, 0.24) * (1 - ramp(t, 0.3, 0.5)) : ease(a.arm.rotation.y, 0, 9, step);
    const snap = Math.max(0, Math.sin(r.clock * 1.1 + i * 2.6)) ** 12;
    const open = busy ? (t < 0.24 ? ramp(t, 0.02, 0.16) : t < RELEASE ? 0.25 : 1 - ramp(t, 0.72, 0.92)) : under ? 0.5 + 0.5 * dig : snap;
    if (a.pinch) a.pinch.rotation.y = a.sign * open * 0.62;
  });

  // -- finds ride in the basket, then in the claw, then fall into their bin -----------------------------------
  for (const o of [...r.items, ...r.keepsakes]) o.visible = false;
  if (r.load.length && s.built) {
    r.mesh.updateWorldMatrix(true, true);
    const seen = new Set<THREE.Object3D>();
    r.load.forEach((load, k) => {
      if (seen.has(load.node)) return;
      seen.add(load.node);
      const inClaw = k === 0 && job && t >= 0.22;
      load.node.visible = true;
      if (inClaw && t >= RELEASE) {
        if (r.held.lengthSq() === 0) r.held.copy(r.from);
        const goal = bin ? bin.at : r.shelfAt;
        const f = clamp01((t - RELEASE) * duration / (toss ? 0.58 : 0.30));
        load.node.position.lerpVectors(r.held, goal, f);
        load.node.position.y += Math.sin(f * Math.PI) * (toss ? 0.55 : 0.07) - (bin ? 0.10 * f * f : 0);
        load.node.rotation.set(toss ? f * Math.PI * 2 : f * 1.4, turn + (toss ? 0.35 : 0), 0);
        if (f >= 1) {
          load.node.visible = false;
          if (!r.landed) {
            r.landed = true;
            if (bin) bin.shown = Math.min(bin.stock, bin.shown + 1);
            else r.shelfShown = Math.max(r.shelfShown, -job!.to);
          }
        }
        return;
      }
      if (inClaw) r.arms[active].claw.localToWorld(load.node.position.set(0, -0.01, 0.215));
      else r.crab.localToWorld(load.node.position.set((k % 2 ? 1 : -1) * 0.035, 0.175 + 0.03 * k, -0.115 + (k > 1 ? 0.05 : 0)));
      r.mesh.worldToLocal(load.node.position);
      load.node.rotation.set(inClaw ? 0.3 : -0.9 + k * 0.2, r.turn + (inClaw ? 0 : k * 1.3), inClaw ? 0 : 0.5);
      if (inClaw) { r.from.copy(load.node.position); r.held.set(0, 0, 0); }
    });
  }
  if (job && t >= 1) {
    r.load.shift();
    r.hand = 0;
    r.landed = false;
    r.held.set(0, 0, 0);
  }
  if (r.returning && docked && r.load.length === 0) {
    // More than the crab can carry at once is simply there after the last piece.
    r.returning = false;
    for (const b of r.bins) b.shown = b.stock;
    r.shelfShown = souvenirs;
  }

  // -- bins, shelf, legs, eyes ------------------------------------------------------------------------------
  r.bins.forEach((b, i) => {
    b.fill.visible = b.shown > 0;
    const share = Math.min(1, b.shown / cap);
    const goal = b.y + Math.max(0, r.fillRise - 0.10) * share;
    b.fill.position.y = first ? goal : ease(b.fill.position.y, goal, 8, step);
    b.fill.scale.setScalar(0.66 + 0.34 * share);
  });
  r.shelf.forEach((o, i) => { if (o) o.visible = r.shelfShown > i; });
  const walk = under ? 1 : job ? 0.8 : Math.abs(speed) > 0.05 ? 0.25 : 0.12;
  r.legs.forEach((legs, i) => {
    if (!legs) return;
    const phase = Math.sin(r.clock * (under || job ? 9 : 2.2) + i * Math.PI);
    legs.rotation.y = phase * 0.13 * walk;
    legs.position.y = -0.02 + Math.max(0, phase) * 0.018 * walk;
  });
  if (r.eyes) {
    const look = job ? 0 : Math.sin(r.clock * 0.6) * 0.35 + Math.sin(r.clock * 0.23 + 1) * 0.25;
    r.eyes.rotation.y = first ? look : ease(r.eyes.rotation.y, look, 6, step);
    const nod = r.tilt > 0.6 ? 0.45 : job ? 0.28 : 0;
    r.eyes.rotation.x = first ? nod : ease(r.eyes.rotation.x, nod, 5, step);
  }
  syncNotices(r.notices, full && !r.returning, s, r.clock, step, first);
  r.live = true;
  return away || r.returning;
}

/** Where the cage meets the water, in the building's own frame; for splashes. */
export function crabPoint(r: CrabRig, out: THREE.Vector3): THREE.Vector3 {
  return out.set(0, r.seaY + 0.03, r.cage.position.z);
}

export type CrabStep = 'rest' | 'full' | 'dive' | 'search' | 'haul' | 'sort';

/** What the crab is doing, for captions. */
export function crabStep(r: CrabRig): CrabStep {
  if (r.returning) return r.tilt === 0 && r.lift <= 0 ? 'sort' : 'haul';
  if (r.tilt > 0.999 && r.lift < 0.05) return 'search';
  if (r.tilt > 0 || r.lift > 0) return 'dive';
  return r.notices.raised > 0.5 ? 'full' : 'rest';
}
