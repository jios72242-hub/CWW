import * as THREE from 'three';
import { BUILDINGS } from '../../shared/config/buildings.ts';
import { DAMAGE_ALERT_RATIO } from '../../shared/sim/baseAlerts.ts';
import type { FishSpeciesId, PlacedBuilding } from '../../shared/types.ts';
import { swimClock } from './fishSwim.ts';

/**
 * Fish farm (levels 1-3): the still parts of the pond. Bubbles need a working oxygen machine next
 * door, the pump and paddle need a power line, running water needs a water line; all three are read
 * from the rules, never guessed. The swimming fish live in `pondSchool.ts`.
 */

/** Real links of one farm, as the shared rules report them. */
export interface PondLinks {
  oxygen: boolean;
  powered: boolean;
  watered: boolean;
}

export interface PondZone {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Water the fish may use below the surface. */
  depth: number;
  surface: number;
}

export interface PondLayout {
  zones: PondZone[];
  feed: { x: number; z: number };
  hides: { x: number; z: number }[];
}

/** Places in the harvest creel; `readyQty` is clamped to the same number by the simulation. */
export const CREEL_SLOTS = 10;

export function readPondLayout(data: Record<string, unknown>): PondLayout | undefined {
  const raw = data.zones as ArrayLike<number> | undefined;
  const feed = data.feed as ArrayLike<number> | undefined;
  const hide = data.hide as ArrayLike<number> | undefined;
  if (data.farmRevision !== 1 || !raw || raw.length < 6 || !feed || !hide) return undefined;
  const zones: PondZone[] = [];
  for (let i = 0; i + 5 < raw.length; i += 6) {
    zones.push({ x0: raw[i], z0: raw[i + 1], x1: raw[i + 2], z1: raw[i + 3], depth: raw[i + 4], surface: raw[i + 5] });
  }
  const hides: { x: number; z: number }[] = [];
  for (let i = 0; i + 1 < hide.length; i += 2) hides.push({ x: hide[i], z: hide[i + 1] });
  return { zones, feed: { x: feed[0], z: feed[1] }, hides };
}

function numbered(mesh: THREE.Object3D, name: string) {
  const out: { node: THREE.Object3D; y: number; turn: number }[] = [];
  for (let i = 0; ; i++) {
    const node = mesh.getObjectByName(`${name}${i}`);
    if (!node) return out;
    node.rotation.reorder('YXZ');
    out.push({ node, y: node.position.y, turn: node.rotation.y });
  }
}

export function bindPondRig(mesh: THREE.Object3D) {
  const layout = readPondLayout(mesh.userData);
  if (!layout) return undefined;
  const node = (name: string) => mesh.getObjectByName(name);
  return {
    layout,
    water: node('water'),
    flow: node('flow'),
    fan: node('pumpFan'),
    paddle: node('paddle'),
    airline: node('airline'),
    culture: node('culture'),
    egg: node('egg'),
    lampPower: node('lampPower'),
    lampWater: node('lampWater'),
    flag: node('flag'),
    sign: node('sign'),
    bubbles: numbered(mesh, 'bub'),
    weeds: numbered(mesh, 'weed'),
    floats: numbered(mesh, 'float'),
    stock: numbered(mesh, 'stock'),
    live: false,
    clock: 0,
    drive: 0,
    turn: 0,
    shown: 0,
    raised: 0,
    dropped: 0,
    /** Snapshot stock of the last frame: a drop means the player has just collected. */
    ready: 0,
    collected: false,
    progress: 0,
    links: { oxygen: false, powered: false, watered: false } as PondLinks,
    nextLinkPoll: 0,
    species: 'striped_bream' as FishSpeciesId
  };
}
export type PondRig = NonNullable<ReturnType<typeof bindPondRig>>;

const ease = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt));

export function syncPondRig(r: PondRig, b: PlacedBuilding, dt: number): boolean {
  const built = b.hp > 0 && (b.constructionSec ?? 0) <= 0;
  const ready = built ? Math.min(CREEL_SLOTS, b.readyQty) : 0;
  const step = Math.max(0, dt);
  const worn = b.maxHp > 0 && b.hp / b.maxHp <= DAMAGE_ALERT_RATIO;
  const { oxygen, powered, watered } = r.links;
  r.collected = r.live && ready < r.ready;
  if (!r.live) {
    r.live = true;
    r.shown = ready;
    r.drive = built && powered ? 1 : 0;
    r.raised = ready >= CREEL_SLOTS ? 1 : 0;
    r.dropped = worn ? 1 : 0;
  }
  r.ready = ready;
  r.progress = built ? THREE.MathUtils.clamp(b.progressSec / (BUILDINGS.fish_farm.levels[b.level].productionIntervalSec ?? 1), 0, 1) : 0;
  if (built) r.clock += step;
  r.shown = ready < r.shown ? ready : Math.min(ready, r.shown + step * Math.max(2.4, (ready - r.shown) * 2));
  r.drive = ease(r.drive, built && powered ? 1 : 0, 2.2, step);
  r.turn += step * r.drive;
  const t = r.clock;

  if (r.lampPower) r.lampPower.visible = built && powered;
  if (r.lampWater) r.lampWater.visible = built && watered;
  if (r.fan) r.fan.rotation.z = -r.turn * 9;
  if (r.paddle) r.paddle.rotation.x = r.turn * 2.6;
  // Level 3 circulates its spillway with either the pump or the water line; below that only the line runs.
  if (r.flow) r.flow.visible = built && (watered || (powered && b.level >= 3));
  if (r.airline) {
    const beat = built && oxygen ? Math.max(0, Math.sin(t * 3.4)) * 0.16 : 0;
    r.airline.scale.set(1 + beat, 1 + beat, 1);
  }
  for (let i = 0; i < r.bubbles.length; i++) {
    const { node, y } = r.bubbles[i];
    node.visible = built && oxygen;
    if (!node.visible) continue;
    const rise = (t * 0.62 + i * 0.37) % 1;
    node.position.y = y + rise * 0.09;
    node.rotation.y = t * 0.8 + i;
    node.scale.setScalar(Math.max(0.05, Math.min(1, rise * 5, (1 - rise) * 5)));
  }
  for (let i = 0; i < r.weeds.length; i++) {
    const w = r.weeds[i].node;
    w.rotation.x = Math.sin(t * 0.9 + i * 1.7) * 0.10;
    w.rotation.z = Math.cos(t * 0.74 + i * 2.3) * 0.12;
  }
  for (let i = 0; i < r.floats.length; i++) r.floats[i].node.position.y = r.floats[i].y + Math.sin(t * 1.6 + i * 1.9) * 0.008;
  if (r.culture) r.culture.rotation.y = Math.sin(t * 0.5) * 0.4;
  if (r.egg) r.egg.scale.setScalar(1 + Math.sin(t * 1.8) * 0.07);

  for (let i = 0; i < r.stock.length; i++) {
    const { node, y, turn } = r.stock[i];
    const seat = THREE.MathUtils.clamp(r.shown - i, 0, 1);
    node.visible = seat > 0;
    node.position.y = y + 0.12 * (1 - seat);
    node.scale.setScalar(0.6 + 0.4 * seat);
    // Fresh fish flap now and then, never two neighbours together.
    node.rotation.y = turn + Math.max(0, Math.sin(t * 1.3 + i * 2.4) - 0.86) * Math.sin(t * 22) * 0.8;
  }
  r.raised = ease(r.raised, ready >= CREEL_SLOTS ? 1 : 0, 5, step);
  r.dropped = ease(r.dropped, worn ? 1 : 0, 5, step);
  if (r.flag) {
    r.flag.visible = r.raised > 0.02;
    r.flag.rotation.x = -1.55 * (1 - r.raised);
  }
  if (r.sign) {
    r.sign.visible = r.dropped > 0.02;
    r.sign.rotation.x = -1.5 * (1 - r.dropped);
    r.sign.rotation.z = r.dropped * Math.sin(t * 1.4) * 0.05;
  }
  return built;
}

/** Pond surface: tinted glass-clear water with slow, hard-edged light lines. One pass, no refraction. */
export function finishPondWater(mat: THREE.MeshStandardMaterial): void {
  mat.transparent = true;
  mat.depthWrite = false;
  mat.side = THREE.DoubleSide;
  mat.customProgramCacheKey = () => 'pond-water-1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.pondClock = swimClock;
    shader.vertexShader = 'varying vec3 vPond;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n vPond = (modelMatrix * vec4(transformed, 1.0)).xyz;'
    );
    shader.fragmentShader = 'varying vec3 vPond;\nuniform float pondClock;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec2 q = vPond.xz * 8.2 + vec2(0.0, vPond.y * 9.0 + pondClock * 0.10);
      float wa = sin(q.x * 1.25 + pondClock * 0.70 + sin(q.y * 1.60 - pondClock * 0.50) * 1.15);
      float wb = sin(q.y * 1.45 - pondClock * 0.62 + sin(q.x * 1.85 + pondClock * 0.42) * 1.20);
      float web = 1.0 - smoothstep(0.02, 0.11, abs(wa + wb) * 0.5);
      float pondDay = clamp(dot(totalDiffuse, vec3(0.6, 0.9, 0.5)) * 1.5, 0.12, 1.0);
      float pondEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.0);
      outgoingLight += (vec3(0.55, 0.95, 0.98) * web * 0.42 + vec3(0.30, 0.55, 0.62) * pondEdge) * pondDay;
      diffuseColor.a = clamp(diffuseColor.a * 0.62 + web * 0.20 + pondEdge * 0.14, 0.0, 0.85);
      #include <opaque_fragment>`);
  };
}
