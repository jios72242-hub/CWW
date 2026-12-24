import * as THREE from 'three';
import { finishOxygenMaterial } from './pufferOxygen.ts';
import { bindNotices, clamp01, ease, ramp, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Sponge bio-filter (gallery sample, levels 1-3). One round: muddy water soaks the sponge, the plate
 * squeezes it, the dirt leaves through the side pipe, the sponge springs back. Level 3 runs its two
 * columns half a round apart and rinses the one being squeezed.
 */

export interface SpongeState extends SampleState {
  /** Share of the settling box that is taken; 1 stops the inflow. */
  sediment: number;
  /** Share of the sight glass filled with clean water. */
  clean: number;
}

export const SPONGE_ROUND_SEC = 7.6;
/** Marks inside one round, as shares of it. */
const FLOW_END = 0.44;
const PRESS = [0.48, 0.60] as const;
const LIFT = [0.77, 0.88] as const;
const DIRT = new THREE.Color(0x7d5a35);
const CLEAN = new THREE.Color(0xffffff);

export function bindSpongeRig(mesh: THREE.Object3D) {
  const data = mesh.userData;
  const node = (name: string) => mesh.getObjectByName(name);
  if (data.ecologyRevision !== 1 || !node('plate0') || !node('sponge00')) return undefined;
  const layers = Number(data.layers);
  const columns = Array.from({ length: Number(data.columns) }, (_, c) => ({
    plate: node(`plate${c}`)!,
    mud: node(`mud${c}`),
    puddle: node(`puddle${c}`),
    wash: node(`wash${c}`),
    trays: Array.from({ length: layers - 1 }, (_, l) => node(`tray${c}${l}`)!),
    sponges: Array.from({ length: layers }, (_, l) => {
      const sponge = node(`sponge${c}${l}`)!;
      // Dirt is a tint of its own per sponge; the shared atlas material stays untouched.
      let tint: THREE.MeshStandardMaterial | undefined;
      sponge.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        if (!tint) {
          tint = (o.material as THREE.MeshStandardMaterial).clone();
          tint.userData = {};
          finishOxygenMaterial(tint);
        }
        o.material = tint;
      });
      return { node: sponge, tint };
    }),
    /** Position in the round, 0..1. */
    at: c * 0.5,
    flow: 0
  }));
  return {
    columns, layers,
    wheel: node('wheel'), lever: node('lever'), valve: node('valve'), sludge: node('sludge'),
    silt: node('silt'), clean: node('clean'), float: node('float'), clear: node('clear'), impeller: node('impeller'),
    notices: bindNotices(mesh),
    spongeH: Number(data.spongeH), trayH: Number(data.trayH), stackY: Number(data.stackY), plateY: Number(data.plateY),
    travel: Number(data.travel), squash: Number(data.squash), leverR: Number(data.leverR ?? 1),
    siltY0: Number(data.siltY0), siltY1: Number(data.siltY1), sludgeH: Number(data.sludgeH),
    cleanH: Number(data.cleanH), washH: Number(data.washH ?? 1),
    live: false, clock: 0, open: 0, drain: 0, sediment: 0, level: 0,
    /** How far the first plate is down, 0..1; tests and captions read it. */
    press: 0
  };
}
export type SpongeRig = NonNullable<ReturnType<typeof bindSpongeRig>>;

/** Plate position for a point of the round: 0 raised, 1 fully down. */
export const spongePress = (at: number) => ramp(at, ...PRESS) * (1 - ramp(at, ...LIFT));

/** Height of a sponge that is free to spring back, as a share of its full height. */
function rebound(at: number, squash: number): number {
  if (at < LIFT[0]) return 1;
  const t = (at - LIFT[0]) * SPONGE_ROUND_SEC;
  return 1 - (1 - squash) * Math.exp(-3.4 * t) * Math.cos(7.5 * t);
}

const dirtAt = (at: number) => ramp(at, 0.05, FLOW_END) * (1 - ramp(at, PRESS[0] + 0.04, LIFT[0] - 0.02));

/** A falling stream grows downwards and thins out sideways when it stops. */
function stream(node: THREE.Object3D | undefined, amount: number, length: number, clock: number): void {
  if (!node) return;
  node.visible = amount > 0.02;
  if (!node.visible) return;
  const wide = Math.min(1, amount * 1.3) * (1 + Math.sin(clock * 11) * 0.04);
  node.scale.set(wide, Math.max(0.01, length * Math.min(1, amount * 2)), wide);
}

export function syncSpongeRig(r: SpongeRig, s: SpongeState, dt: number): boolean {
  const step = s.built ? Math.max(0, dt) : 0;
  const first = !r.live;
  const sediment = clamp01(s.sediment);
  const full = s.built && sediment >= 1;
  const feeding = s.built && s.working && !full;
  r.clock += step;
  r.sediment = first ? sediment : ease(r.sediment, sediment, 2.5, step);
  r.level = first ? clamp01(s.clean) : ease(r.level, clamp01(s.clean), 2.5, step);
  let draining = 0;
  let soaking = 0;

  for (const c of r.columns) {
    // A round that has begun to squeeze always ends with the plate up; a new one needs inflow.
    if (feeding || c.at >= PRESS[0]) c.at = (c.at + step / SPONGE_ROUND_SEC) % 1;
    const wet = feeding && c.at < FLOW_END;
    c.flow = first ? Number(wet) : ease(c.flow, Number(wet), 9, step);
    const press = s.built ? spongePress(c.at) : 0;
    if (c === r.columns[0]) r.press = press;
    draining = Math.max(draining, ramp(c.at, PRESS[0] + 0.05, PRESS[1]) * (1 - ramp(c.at, LIFT[0] - 0.04, LIFT[0] + 0.02)));
    soaking = Math.max(soaking, c.flow * ramp(c.at, 0.10, 0.18));

    // -- the plate sets the ceiling, the sponges fill what is left below it ---------------------------
    const under = r.plateY - press * r.travel;
    const room = (under - r.stackY - (r.layers - 1) * r.trayH) / (r.layers * r.spongeH);
    const height = Math.min(room, rebound(c.at, r.squash)) * (1 + Math.sin(r.clock * 1.7 + c.at) * 0.008 * c.flow);
    const bulge = 1 + 0.34 * Math.max(0, 1 - height);
    c.plate.position.y = under;
    const dirt = dirtAt(c.at);
    let y = r.stackY;
    for (let l = 0; l < r.layers; l++) {
      const sponge = c.sponges[l];
      sponge.node.position.y = y;
      sponge.node.scale.set(bulge, height, bulge);
      // The top sponge meets the dirt first.
      const share = clamp01(dirt * (1 + 0.35 * (r.layers - 1)) - (r.layers - 1 - l) * 0.35);
      sponge.tint?.color.copy(CLEAN).lerp(DIRT, share * 0.78);
      y += r.spongeH * height;
      if (l < r.layers - 1) {
        c.trays[l].position.y = y;
        y += r.trayH;
      }
    }
    if (c.puddle) {
      c.puddle.visible = c.flow > 0.03;
      c.puddle.position.y = y + 0.004;
      c.puddle.scale.setScalar(Math.max(0.01, c.flow * (0.94 + Math.sin(r.clock * 7) * 0.05)));
    }
    stream(c.mud, c.flow, 1, r.clock);
    stream(c.wash, press > 0.96 ? 1 : ramp(press, 0.6, 0.96), r.washH, r.clock);
  }

  // -- drives ---------------------------------------------------------------------------------------
  const lead = r.columns[0];
  if (r.wheel) r.wheel.rotation.y = -(r.press * r.travel) / 0.17 * Math.PI * 2;
  if (r.lever) r.lever.rotation.z = Math.atan2(r.travel * (r.press - 0.5), r.leverR);
  if (r.impeller) r.impeller.rotation.z -= step * 11 * Math.max(...r.columns.map(c => spongePress(c.at)));

  // -- dirt out on the left, clean water into the glass on the right ------------------------------------
  r.drain = first ? draining : ease(r.drain, draining, 8, step);
  r.open = first ? Number(draining > 0) : ease(r.open, Number(draining > 0.02), 7, step);
  if (r.valve) r.valve.rotation.y = r.open * Math.PI / 2;
  const silt = THREE.MathUtils.lerp(r.siltY0, r.siltY1, r.sediment);
  if (r.silt) r.silt.position.y = silt;
  if (r.sludge) stream(r.sludge, r.drain, (r.sludge.position.y - silt) / r.sludgeH, r.clock);
  const tall = Math.max(0.03, r.level) * r.cleanH;
  if (r.clean) r.clean.scale.y = tall;
  if (r.float && r.clean) {
    r.float.position.y = r.clean.position.y + tall + Math.sin(r.clock * 2.2) * 0.004;
    r.float.rotation.z = Math.sin(r.clock * 1.6) * 0.10;
  }
  if (r.clear && r.clean) stream(r.clear, s.built ? soaking : 0, r.clear.position.y - r.clean.position.y - tall, r.clock);
  syncNotices(r.notices, full, s, r.clock, step, first);
  r.live = true;
  return feeding || lead.at >= PRESS[0];
}

export type SpongeStep = 'idle' | 'full' | 'inflow' | 'press' | 'drain' | 'rebound';

/** What the first column is doing, for captions. */
export function spongeStep(r: SpongeRig, s: SpongeState): SpongeStep {
  const at = r.columns[0].at;
  if (at >= LIFT[0]) return 'rebound';
  if (at >= PRESS[1]) return 'drain';
  if (at >= PRESS[0]) return 'press';
  return s.sediment >= 1 ? 'full' : s.built && s.working ? 'inflow' : 'idle';
}
