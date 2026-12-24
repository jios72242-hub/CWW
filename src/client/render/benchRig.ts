import * as THREE from 'three';
import { DAMAGE_ALERT_RATIO } from '../../shared/sim/baseAlerts.ts';
import type { PlacedBuilding } from '../../shared/types.ts';
import type { GearWork } from './raftEvents.ts';

/**
 * Puffer gear workshop (levels 1-3). A steel puffer is the pressure drum: its shell rises on a
 * bellows, the hose passes the pressure on, the tool works, the clamp opens and the mouth vents.
 * Repairs and upgrades settle at once on the server, so all of this is feedback after the fact: it
 * never holds back the result or the next click. Models without `benchRevision` stay still.
 */

/** Sparks and steam. Off in the smooth setting: clamp, drum, hose and tool still tell the story. */
export const benchFx = { particles: true };

export interface BenchSignals {
  /** What was settled last, and how long ago; only for the bench that plays it. */
  work: GearWork | null;
  workAge: number;
  /** Durability of the player's own gear, 0..1: the needle in the right eye. */
  gauge: number;
}

export const WORK_SEC = 3.2;
const PRESS_FROM = 0.35;
const WORK_FROM = 1.0;
const WORK_TO = 2.4;
const RELEASE_TO = 2.75;
const NEEDLE_START = 2.18;
const NEEDLE_SWEEP = 4.36;
/** `item_*` node for each kind of work. A repair restores the durability of the whole kit; the weapon stands for it. */
const ITEM: Record<GearWork, string> = {
  repair: 'weapon', weapon: 'weapon', hook: 'hook', oxygen: 'oxygen', securePod: 'pod', boat: 'boat'
};

/** Pieces are drawn a little over size, to be read from the default camera. */
const PIECE = 1.18;

type ArmPose = [yaw: number, shoulder: number, elbow: number, wrist: number];
interface ArmData { rest: ArmPose; work: ArmPose }

export function bindBenchRig(mesh: THREE.Object3D) {
  const node = (name: string) => mesh.getObjectByName(name);
  const dome = node('pulse');
  const bellows = node('bellows');
  const mouth = node('mouth');
  const jaw = node('jaw_front');
  if (mesh.userData.benchRevision !== 1 || !dome || !bellows || !mouth || !jaw) return undefined;
  const items = new Map<string, THREE.Object3D>();
  for (const name of Object.values(ITEM)) {
    const item = node(`item_${name}`);
    if (!item) continue;
    item.visible = false;
    item.userData.seatY = item.position.y;
    items.set(name, item);
  }
  const hoops: THREE.Object3D[] = [];
  for (let h = node('hoop0'); h; h = node(`hoop${hoops.length}`)) hoops.push(h);
  const poses = (mesh.userData.arms ?? []) as ArmData[];
  const arms = ['A', 'B'].flatMap((id, i) => {
    const joints = [node(`arm${id}`), node(`arm${id}1`), node(`arm${id}2`), node(`arm${id}3`)];
    return poses[i] && joints.every(Boolean) ? [{ joints: joints as THREE.Object3D[], ...poses[i] }] : [];
  });
  const spring = node('spring');
  const carriage = node('carriage');
  const gun = node('gun');
  return {
    dome, bellows, mouth, jaw, items, hoops, arms, spring, carriage, gun,
    handle: node('handle'),
    needle: node('needle'),
    hammer: node('hammer'),
    turntable: node('turntable'),
    sign: node('sign'),
    seam: bellows.position.y,
    mouthX: mouth.rotation.x,
    jawZ: jaw.position.z,
    carriageX: carriage?.position.x ?? 0,
    gapRest: Number(mesh.userData.gapRest),
    gapFull: Number(mesh.userData.gapFull),
    gunDrop: Number(mesh.userData.gunDrop ?? 0),
    springAt: Number(mesh.userData.springAt ?? 0),
    springLen: Number(mesh.userData.springLen ?? 1),
    jigs: (mesh.userData.jigs ?? {}) as Partial<Record<string, number>>,
    vent: new THREE.Vector3().fromArray(mesh.userData.vent as number[]),
    ventYaw: Number(mesh.userData.ventYaw),
    workAt: new THREE.Vector3().fromArray(mesh.userData.work as number[]),
    clock: 0,
    age: Infinity,
    kind: null as GearWork | null,
    /** Smoothed pose, so a second click in the middle of a cycle never makes anything jump. */
    clamp: 0, press: 0, reach: 0, tap: 0, open: 0, show: 0, needleAt: 0,
    /** One-frame cues for the shared particle pools. */
    sparks: false,
    steam: false
  };
}
export type BenchRig = NonNullable<ReturnType<typeof bindBenchRig>>;

const { clamp, smoothstep, lerp } = THREE.MathUtils;
const ease = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt));

/** Tool strokes of one job: a repair takes 3, an upgrade 6. */
export const strokes = (kind: GearWork) => (kind === 'repair' ? 3 : 6);

/** 0..1 depth of the stroke at `age`; the second arm works in the gaps of the first. */
function strokeDepth(age: number, n: number, offset: number): number {
  const u = ((age - WORK_FROM) / (WORK_TO - WORK_FROM)) * n + offset;
  if (u < 0 || u >= n) return 0;
  const f = u % 1;
  return f < 0.5 ? smoothstep(f, 0.12, 0.5) : 1 - smoothstep(f, 0.5, 0.86);
}

export function syncBenchRig(r: BenchRig, b: PlacedBuilding, s: BenchSignals, dt: number): boolean {
  const built = b.hp > 0 && (b.constructionSec ?? 0) <= 0;
  dt = Math.max(0, dt);
  r.clock += dt;
  const was = r.age;
  const active = built && s.work !== null && s.workAge < WORK_SEC;
  const fresh = active && (r.kind !== s.work || s.workAge < was);
  r.age = active ? s.workAge : Infinity;
  r.kind = active ? s.work : null;
  const age = r.age;
  const n = r.kind ? strokes(r.kind) : 0;

  const held = active && age < WORK_TO;
  r.clamp = ease(r.clamp, held ? 1 : 0, 13, dt);
  // A quarter of the pressure is spent stroke by stroke, the rest leaves with the steam.
  const spent = active ? 0.25 * clamp((age - WORK_FROM) / (WORK_TO - WORK_FROM), 0, 1) : 0;
  const pressing = active && age >= PRESS_FROM && age < RELEASE_TO;
  r.press = ease(r.press, pressing ? 1 - spent : 0, pressing ? 6 : 11, dt);
  r.reach = ease(r.reach, active && age >= WORK_FROM - 0.4 && age < WORK_TO + 0.05 ? 1 : 0, 9, dt);
  r.open = ease(r.open, active && age >= RELEASE_TO - 0.05 && age < WORK_SEC - 0.1 ? 1 : 0, 16, dt);
  r.show = ease(r.show, active && age < RELEASE_TO + 0.1 ? 1 : 0, 12, dt);

  const breath = built ? 0.05 + 0.05 * Math.sin(r.clock * 1.3 + b.gx) : 0;
  // The shell springs back once after the burst of steam.
  const after = age - RELEASE_TO;
  const rebound = after > 0 && after < 1 ? 0.12 * Math.sin(after * 24) * Math.exp(-after * 6) : 0;
  const press = Math.max(0, Math.max(r.press, breath) + rebound);
  const gap = lerp(r.gapRest, r.gapFull, press);
  r.dome.position.y = r.seam + gap;
  r.dome.scale.x = r.dome.scale.z = 1 + 0.035 * press;
  r.bellows.scale.set(1 + 0.05 * press, gap / 0.05, 1 + 0.05 * press);
  r.mouth.rotation.x = r.mouthX + 0.62 * r.open + 0.03 * breath;

  r.hoops.forEach((hoop, i) => {
    const t = active ? (age - PRESS_FROM - 0.15 - i * 0.12) : -1;
    const first = t > 0 ? Math.max(0, 1 - Math.abs(t - 0.14) / 0.2) : 0;
    const beat = active && age > WORK_FROM && age < WORK_TO
      ? 0.55 * strokeDepth(age + i * 0.02, n, 0) : 0;
    const swell = 1 + 0.45 * Math.max(first, beat);
    hoop.scale.set(swell, 1, swell);
  });

  const down = active ? strokeDepth(age, n, 0) : 0;
  const downB = active ? strokeDepth(age, n, 0.5) : 0;
  r.tap = ease(r.tap, down, 30, dt);
  if (r.hammer) {
    const angle = -0.40 + 0.22 * r.reach + 0.18 * r.reach * r.tap;
    r.hammer.rotation.x = angle;
    if (r.spring) r.spring.scale.y = (r.springLen - Math.sin(angle) * r.springAt) / r.springLen;
  }
  if (r.carriage && r.gun) {
    // Rivets go in from side to side; the carriage only moves between strokes.
    const step = active && age > WORK_FROM ? Math.floor(clamp((age - WORK_FROM) / (WORK_TO - WORK_FROM), 0, 0.999) * n) : 0;
    const side = n > 1 ? (step / (n - 1) - 0.5) * 0.13 : 0;
    r.carriage.position.x = ease(r.carriage.position.x, r.carriageX + side * r.reach - 0.12 * (1 - r.reach), 14, dt);
    r.gun.position.y = -r.gunDrop * r.reach * (0.62 + 0.38 * r.tap);
  }
  r.arms.forEach((arm, i) => {
    const depth = i ? downB : down;
    arm.joints.forEach((joint, j) => {
      const rest = arm.rest[j] + (j === 0 ? 0.05 * Math.sin(r.clock * 0.7 + i * 2) : 0);
      const lift = j === 1 ? -0.16 * (1 - depth) : j === 3 ? 0.16 * (1 - depth) : 0;
      const angle = lerp(rest, arm.work[j] + lift, r.reach);
      if (j === 0) joint.rotation.y = angle;
      else joint.rotation.x = angle;
    });
  });

  const wanted = r.kind ? ITEM[r.kind] : null;
  if (r.turntable && wanted) {
    const turn = -(r.jigs[wanted] ?? 0);
    const diff = Math.atan2(Math.sin(turn - r.turntable.rotation.y), Math.cos(turn - r.turntable.rotation.y));
    r.turntable.rotation.y += diff * (1 - Math.exp(-11 * dt));
  }
  if (fresh) r.show = Math.min(r.show, 0.1);
  for (const [name, item] of r.items) {
    // On the way out the last piece shrinks away; a new job swaps the piece at once.
    if (wanted ? name === wanted : r.show < 0.04) item.visible = !!wanted;
    else if (wanted) item.visible = false;
    if (!item.visible) continue;
    item.scale.setScalar(Math.max(0.001, r.show * PIECE));
    item.position.y = (item.userData.seatY as number) + 0.10 * (1 - r.show);
  }

  r.jaw.position.z = r.jawZ + 0.075 * (1 - r.clamp);
  if (r.handle) r.handle.rotation.z = r.clamp * 7.5;
  r.needleAt = ease(r.needleAt, clamp(s.gauge, 0, 1), 5, dt);
  if (r.needle) r.needle.rotation.z = NEEDLE_START - NEEDLE_SWEEP * r.needleAt;
  if (r.sign) r.sign.visible = b.maxHp > 0 && b.hp / b.maxHp <= DAMAGE_ALERT_RATIO;

  r.sparks = r.steam = false;
  if (active && benchFx.particles && !fresh) {
    const from = Math.max(0, was);
    r.steam = from < RELEASE_TO && age >= RELEASE_TO;
    // Contact is the middle of each stroke; the second arm lands half a beat later.
    const beats = r.arms.length > 1 ? 2 : 1;
    const beat = (t: number) => Math.floor((((t - WORK_FROM) / (WORK_TO - WORK_FROM)) * n) * beats + 0.5);
    r.sparks = age > WORK_FROM && age < WORK_TO && beat(age) > beat(from) && beat(age) > 0;
  }
  return built;
}
