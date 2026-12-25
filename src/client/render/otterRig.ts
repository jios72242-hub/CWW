import * as THREE from 'three';
import { bindNotices, clamp01, ease, ramp, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Otter repair station, levels 1-3. One job per worker: fetch a plank, lay it over the hole, hammer
 * it down. Every pose follows the progress of the running repair; nothing is repaired here.
 */

export interface OtterState extends SampleState {
  /** Share of the running repair per worker, 0..1; null while it has none. The second one is the pup. */
  jobs: readonly (number | null)[];
  /** Planks that lie ready in the rack. */
  wood: number;
}

/** Turn, walk, pick up, drag home, lay down, hammer, step back; shares of one repair. */
export const OTTER_BEATS = { swap: 0.05, there: 0.15, grab: 0.19, back: 0.31, laid: 0.38, done: 0.92 };
export const OTTER_HITS = 7;
/** Share of one beat at which the hammer meets the nail. */
const CONTACT = 0.54;

function bindWorker(mesh: THREE.Object3D, i: number) {
  const who = mesh.getObjectByName(i ? 'pup' : 'otter');
  const node = (name: string) => mesh.getObjectByName(name);
  const limb = (name: string) => node(name + (i ? '1' : ''))!;
  const job = node(`job${i}`);
  const patch = node(`patch${i}`);
  const nails = node(`nails${i}`);
  if (!who || !job || !patch || !nails) return undefined;
  who.rotation.setFromQuaternion(who.quaternion, 'YXZ');
  return {
    who, job, patch, nails,
    body: limb('body'), head: limb('head'), tail: limb('tail'),
    armL: limb('armL'), armR: limb('armR'), legL: limb('legL'), legR: limb('legR'),
    jobY: job.position.y, patchY: patch.position.y, nailsY: nails.position.y,
    home: who.position.clone(), yaw: who.rotation.y,
    beat: 0, arm: 0, armIn: 0, lean: 0, calm: 1, seed: i * 2.1
  };
}

export function bindOtterRig(mesh: THREE.Object3D) {
  const data = mesh.userData;
  const workers = [bindWorker(mesh, 0), bindWorker(mesh, 1)].filter(w => w !== undefined);
  const carry = mesh.getObjectByName('carry');
  if (!workers.length || !carry || !data.rack || !data.hammerFace) return undefined;
  const stock = Array.from({ length: Number(data.stock) }, (_, i) => mesh.getObjectByName(`stock${i}`)!);
  // x and z of the spot in front of the rack, and which way the otter looks there.
  const [x, , z, yaw] = data.rack as number[];
  return {
    mesh, workers, stock, carry, rack: { x, z, yaw }, notices: bindNotices(mesh),
    clock: 0, live: false,
    /** The worker whose hammer met a nail in this frame, or -1. */
    hit: -1
  };
}
export type OtterRig = NonNullable<ReturnType<typeof bindOtterRig>>;

export function syncOtterRig(r: OtterRig, s: OtterState, dt: number): void {
  const step = s.built ? Math.max(0, dt) : 0;
  const B = OTTER_BEATS;
  r.clock += step;
  r.hit = -1;
  r.stock.forEach((plank, i) => { plank.visible = i < Math.floor(s.wood); });
  r.workers.forEach((w, i) => {
    const job = s.built ? s.jobs[i] ?? null : null;
    const busy = job !== null;
    const p = clamp01(job ?? 0);
    const t = r.clock + w.seed;
    const pup = i === 1;

    // The panel: a fresh one at the start of each job, the boards on it once they are laid.
    const fresh = busy ? ramp(p, 0, B.swap) : 1;
    const laid = busy ? ramp(p, B.back, B.laid) : 0;
    w.job.scale.setScalar(0.7 + 0.3 * fresh);
    w.job.position.y = w.jobY + (1 - fresh) * 0.1;
    w.patch.visible = laid > 0;
    w.patch.position.y = w.patchY + (1 - laid) * 0.34;
    const beat = busy ? clamp01((p - B.laid) / (B.done - B.laid)) * OTTER_HITS : 0;
    const k = beat % 1;
    const sunk = Math.min(OTTER_HITS, Math.floor(beat) + ramp(k, 0.5, 0.58));
    w.nails.position.y = w.nailsY + 0.04 * (1 - sunk / OTTER_HITS);
    w.nails.visible = busy && p > B.laid - 0.01;
    const hammering = busy && p > B.laid && p < B.done;
    if (hammering && w.beat < CONTACT && k >= CONTACT) r.hit = i;
    w.beat = k;

    // Walking: only the grown otter fetches, the pup is handed its boards.
    const going = !pup && busy && p > B.swap && p < B.there;
    const dragging = !pup && busy && p > B.grab && p < B.back;
    const walk = going || dragging ? 1 : 0;
    let yaw = w.yaw;
    let away = 0;
    if (!pup && busy && p < B.back) {
      away = ramp(p, B.swap, B.there) - ramp(p, B.grab, B.back);
      yaw += (r.rack.yaw - w.yaw) * ramp(p, B.swap - 0.03, B.there) * (1 - ramp(p, B.grab + 0.03, B.back - 0.02));
    }
    if (!pup) r.carry.visible = busy && p > (B.there + B.grab) / 2 && p < B.back;
    const gait = Math.sin(t * 13);
    w.who.position.set(
      THREE.MathUtils.lerp(w.home.x, r.rack.x, away),
      w.home.y + walk * Math.abs(gait) * 0.035,
      THREE.MathUtils.lerp(w.home.z, r.rack.z, away)
    );
    w.legL.rotation.x = ease(w.legL.rotation.x, walk * gait * 0.75, 24, step);
    w.legR.rotation.x = ease(w.legR.rotation.x, -walk * gait * 0.75, 24, step);

    // The hammer arm: up slowly, down fast, a short rest on the nail.
    const swing = !hammering ? 0 : k < 0.42 ? 1 - ramp(k, 0, 0.34) : ramp(k, 0.42, CONTACT);
    const reaching = busy && p > 0.12 && p < B.laid;
    const rest = busy ? 0.12 : 0.3 + 0.05 * Math.sin(t * 1.3);
    const arm = hammering ? THREE.MathUtils.lerp(-0.12, 1.79, swing) : rest + (reaching ? 0.55 : 0);
    const lean = hammering ? THREE.MathUtils.lerp(-0.03, 0.2, swing) : dragging ? -0.1 : reaching ? 0.1 : 0;
    w.arm = ease(w.arm, arm, hammering ? 60 : 9, step);
    w.armIn = ease(w.armIn, hammering ? 0.45 * swing : 0, hammering ? 60 : 9, step);
    w.lean = ease(w.lean, lean, hammering ? 50 : 8, step);
    w.armR.rotation.set(w.arm, 0, w.armIn);
    w.who.rotation.set(w.lean, yaw, 0);
    const left = hammering ? 0.42 : dragging ? 0.55 : reaching ? -0.35 : 0.06 * Math.sin(t * 1.7);
    w.armL.rotation.x = ease(w.armL.rotation.x, left, 9, step);

    // It watches the nail while working and looks around the deck otherwise.
    w.calm = ease(w.calm, busy ? 0 : 1, 4, step);
    w.head.rotation.set(
      hammering ? 0.34 - 0.1 * swing : 0.05 + 0.04 * Math.sin(t * 1.1),
      w.calm * 0.55 * Math.sin(t * 0.6),
      hammering ? 0.04 * Math.sin(t * 3) : 0.05 * Math.sin(t * 0.9)
    );
    w.tail.rotation.set(hammering ? -0.1 * swing : 0, 0.16 * Math.sin(t * (busy ? 4.2 : 1.6)), w.tail.rotation.z);
    const breath = 1 + 0.012 * Math.sin(t * 2.4);
    w.body.scale.set(breath, 1, breath);
  });
  syncNotices(r.notices, false, s, r.clock, step, !r.live);
  r.live = true;
}
