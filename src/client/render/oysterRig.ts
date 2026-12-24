import * as THREE from 'three';
import { bindNotices, clamp01, ease, ramp, soft, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Oyster pearl rack (gallery sample, levels 1-3). A shell opens only for a pearl that the state calls
 * ripe; the next one gapes a little wider as its progress grows. Collecting makes the pearls hop into
 * the box on the bench, then the shells close.
 */

export interface OysterState extends SampleState {
  /** Ripe pearls that wait on the rack. */
  ready: number;
  /** Growth of the next pearl, 0..1. */
  progress: number;
  /** Swell, 0 calm .. 1 storm. Shells keep nearly shut in heavy weather. */
  swell: number;
}

const OPEN = 1.02;
const HOP_SEC = 0.95;
const HOP_GAP = 0.16;
/** How long the box stays open after the last pearl has landed. */
const BOX_SEC = 1.3;

export function bindOysterRig(mesh: THREE.Object3D) {
  const data = mesh.userData;
  const node = (name: string) => mesh.getObjectByName(name);
  const count = Number(data.oysters);
  if (data.ecologyRevision !== 1 || !node('lid0') || !node('tray0')) return undefined;
  const seats = data.seats as number[][];
  const hang = (prefix: string) => [0, 1, 2].map(i => node(`${prefix}${i}`)).filter(o => !!o) as THREE.Object3D[];
  return {
    mesh, trays: hang('tray'), lows: hang('low'), boxLid: node('boxLid'),
    shells: Array.from({ length: count }, (_, i) => ({
      lid: node(`lid${i}`)!, pearl: node(`pearl${i}`)!, gem: node(`gem${i}`)!, pearlY: node(`pearl${i}`)!.position.y,
      seat: new THREE.Vector3().fromArray(seats[i]), from: new THREE.Vector3(),
      gape: 0, size: 0,
      /** Seconds into the hop to the box; negative while waiting for its turn, null when nothing flies. */
      hop: null as number | null
    })),
    notices: bindNotices(mesh),
    live: false, clock: 0, ready: 0, boxOpen: 0, boxHold: 0, swell: 0
  };
}
export type OysterRig = NonNullable<ReturnType<typeof bindOysterRig>>;

/** A shut shell takes a sip of water now and then; each at its own time. */
function sip(clock: number, i: number): number {
  const t = (clock / (6.5 + i * 0.7) + i * 0.37) % 1;
  return ramp(t, 0.80, 0.86) * (1 - ramp(t, 0.92, 0.99));
}

export function syncOysterRig(r: OysterRig, s: OysterState, dt: number): boolean {
  const step = s.built ? Math.max(0, dt) : 0;
  const first = !r.live;
  const cap = r.shells.length;
  const ready = s.built ? Math.min(cap, Math.max(0, Math.floor(s.ready))) : 0;
  const progress = s.built ? clamp01(s.progress) : 0;
  r.clock += step;
  r.swell = first ? clamp01(s.swell) : ease(r.swell, clamp01(s.swell), 1.5, step);

  // -- trays: hang points are fixed, everything below them follows the swell --------------------------
  const reach = 0.035 + 0.13 * r.swell;
  const pace = 1.05 + 0.5 * r.swell;
  r.trays.forEach((tray, i) => {
    tray.rotation.x = Math.sin(r.clock * pace + i * 0.9) * reach;
    tray.rotation.z = Math.sin(r.clock * pace * 0.83 + i * 1.7) * reach * 0.6;
  });
  r.lows.forEach((low, i) => {
    low.rotation.x = Math.sin(r.clock * pace - 0.7 + i * 0.9) * reach * 0.75;
    low.rotation.z = Math.sin(r.clock * pace * 0.83 - 0.6 + i * 1.7) * reach * 0.5;
  });

  // -- a smaller stock means that somebody collected: those pearls hop to the box -----------------------
  if (!first && ready < r.ready && s.built) {
    r.mesh.updateWorldMatrix(true, true);
    for (let i = ready, k = 0; i < r.ready; i++, k++) {
      const shell = r.shells[i];
      r.mesh.worldToLocal(shell.pearl.getWorldPosition(shell.from));
      shell.hop = -0.35 - k * HOP_GAP;
    }
  }
  r.ready = ready;
  let flying = false;
  for (let i = 0; i < cap; i++) {
    const shell = r.shells[i];
    const ripe = i < ready;
    if (shell.hop !== null) {
      shell.hop += step;
      if (shell.hop < HOP_SEC) flying = true;
    }
    const waiting = shell.hop !== null && shell.hop < 0;
    // Growth: the pearl swells with the real progress and shows through a small gap near the end.
    const size = ripe || waiting ? 1 : i === ready ? 0.25 + 0.75 * progress : 0.25;
    const gape = ripe || waiting ? 1 : i === ready ? 0.06 + 0.26 * ramp(progress, 0.35, 1) + 0.03 * sip(r.clock, i) : 0.10 * sip(r.clock, i);
    const shy = 1 - 0.45 * r.swell;
    shell.gape = first ? gape * shy : ease(shell.gape, gape * shy, ripe ? 3.2 : 4.5, step);
    shell.size = first || size < shell.size ? size : ease(shell.size, size, 4, step);
    shell.lid.rotation.x = -OPEN * shell.gape - (ripe ? Math.sin(r.clock * 1.3 + i) * 0.03 : 0);
    // The pearl must not shine through a shell that has just let it go.
    shell.pearl.visible = s.built && !(shell.hop !== null && shell.hop >= 0) && shell.gape > 0.03;
    shell.pearl.scale.setScalar(shell.size);
    shell.pearl.position.y = shell.pearlY + (ripe ? 0.022 * soft(clamp01(shell.gape)) : 0);

    const t = shell.hop === null ? -1 : clamp01(shell.hop / HOP_SEC);
    shell.gem.visible = shell.hop !== null && shell.hop >= 0 && r.boxOpen > 0.02;
    if (shell.gem.visible) {
      shell.gem.position.lerpVectors(shell.from, shell.seat, t);
      shell.gem.position.y += Math.sin(t * Math.PI) * 0.55;
      shell.gem.scale.setScalar(1.6 - 0.6 * t);
    }
  }
  // -- the box opens before the first pearl arrives and shuts after the last one --------------------------
  const busy = r.shells.some(q => q.hop !== null);
  if (flying) r.boxHold = BOX_SEC;
  else r.boxHold = Math.max(0, r.boxHold - step);
  r.boxOpen = first ? 0 : ease(r.boxOpen, busy && (flying || r.boxHold > 0) ? 1 : 0, 6, step);
  if (busy && !flying && r.boxHold <= 0 && r.boxOpen < 0.03) for (const q of r.shells) q.hop = null;
  if (r.boxLid) r.boxLid.rotation.x = -1.85 * r.boxOpen;
  syncNotices(r.notices, s.built && ready >= cap, s, r.clock, step, first);
  r.live = true;
  return s.built && s.working && ready < cap;
}

export type OysterStep = 'idle' | 'grow' | 'ripe' | 'full' | 'collect';

/** What the rack is doing, for captions. */
export function oysterStep(r: OysterRig, s: OysterState): OysterStep {
  if (r.shells.some(q => q.hop !== null)) return 'collect';
  if (r.ready >= r.shells.length) return 'full';
  if (r.ready > 0) return 'ripe';
  return s.built && s.working ? 'grow' : 'idle';
}
