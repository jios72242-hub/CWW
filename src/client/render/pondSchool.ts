import * as THREE from 'three';
import type { FishSpeciesId } from '../../shared/types.ts';
import { addSwim, type FishSwimStyle } from './fishSwim.ts';
import type { ModelAssetManager } from './modelLoader.ts';
import type { PondLayout } from './pondRig.ts';
import type { MaterialKit } from './proceduralTextures.ts';

/**
 * Fish swimming in the farms. Small groups choose their own places and every fish answers after its
 * own delay, so a school turns in steps instead of chasing one point. Display only: the numbers of
 * fish, their species mix and their growth never feed back into production.
 */

/** Half the fish and coarser steps in the smooth setting. */
export const pondFx = { full: true };

export type PondModel = 'bream' | 'koi' | 'angler' | 'volt';

interface PondTraits {
  /** Metres per second while cruising, radians per second while turning. */
  speed: number;
  turn: number;
  /** 0 just below the surface .. 1 at the bottom. */
  depth: number;
  scale: number;
  swim: FishSwimStyle;
}

const SWIM: FishSwimStyle = { sway: 0.05, heave: 0, wing: 0, wave: 12, rate: 9, from: 0.05, reach: 0.17 };

export const POND_TRAITS: Readonly<Record<PondModel, PondTraits>> = {
  bream: { speed: 0.17, turn: 2.7, depth: 0.4, scale: 1.08, swim: SWIM },
  koi: { speed: 0.14, turn: 1.9, depth: 0.18, scale: 1, swim: { ...SWIM, sway: 0.075, wave: 9, rate: 6.5, reach: 0.24 } },
  angler: { speed: 0.09, turn: 1.6, depth: 0.7, scale: 0.95, swim: { ...SWIM, sway: 0.04, rate: 6, reach: 0.18 } },
  volt: { speed: 0.22, turn: 2.3, depth: 0.3, scale: 1.15, swim: { ...SWIM, sway: 0.075, wave: 17, rate: 8, from: 0.14, reach: 0.38 } }
};

/** The special fish that may show up for a species, or null for the ordinary pool. */
export function pondModelFor(species: FishSpeciesId): PondModel | null {
  if (species === 'golden_koi_king') return 'koi';
  if (species === 'bulb_angler') return 'angler';
  if (species === 'volt_eel') return 'volt';
  return null;
}

/** Ordinary and special fish drawn per level. Specials stay the minority: the rules roll them at 5-35%. */
export const POND_CROWD: Readonly<Record<1 | 2 | 3, { common: number; special: number }>> = {
  1: { common: 5, special: 1 },
  2: { common: 7, special: 1 },
  3: { common: 9, special: 2 }
};

interface Fish {
  x: number;
  z: number;
  heading: number;
  speed: number;
  /** Own copy of the place to swim to, taken over from the group after `lag` seconds. */
  tx: number;
  tz: number;
  lag: number;
  beat: number;
  size: number;
  offset: number;
  depth: number;
}

interface Group {
  zone: number;
  first: number;
  count: number;
  x: number;
  z: number;
  wait: number;
  feeding: boolean;
  /** The rare fish: always the last group, swimming only while `PondState.special` is set. */
  rare: boolean;
}

export interface PondState {
  fish: Fish[];
  groups: Group[];
  special: PondModel | null;
  fright: number;
  seed: number;
  owed: number;
}

/** Small repeatable generator, so a farm behaves the same after a reload and in tests. */
function next(state: { seed: number }): number {
  state.seed = (Math.imul(state.seed ^ (state.seed >>> 15), 2246822519) + 1013904223) >>> 0;
  return ((state.seed ^ (state.seed >>> 13)) >>> 0) / 4294967296;
}

const clamp = THREE.MathUtils.clamp;

export function createPond(layout: PondLayout, common: number, rare: number, seed: number): PondState {
  const s: PondState = { fish: [], groups: [], special: null, fright: 0, seed: seed >>> 0 || 1, owed: 0 };
  let zone = 0;
  while (s.fish.length < common + rare) {
    const last = s.fish.length >= common;
    // Groups go round the pools in turn; the rare fish always get the main one.
    const at = last ? 0 : zone % layout.zones.length;
    const z = layout.zones[at];
    const size = last ? rare : Math.min(common - s.fish.length, 2 + Math.floor(next(s) * 2));
    const g: Group = { zone: at, rare: last, first: s.fish.length, count: size, x: 0, z: 0, wait: next(s) * 3, feeding: false };
    g.x = THREE.MathUtils.lerp(z.x0, z.x1, 0.2 + next(s) * 0.6);
    g.z = THREE.MathUtils.lerp(z.z0, z.z1, 0.2 + next(s) * 0.6);
    for (let i = 0; i < size; i++) {
      const x = clamp(g.x + (next(s) - 0.5) * 0.3, z.x0, z.x1);
      const pz = clamp(g.z + (next(s) - 0.5) * 0.3, z.z0, z.z1);
      s.fish.push({
        x, z: pz, heading: next(s) * Math.PI * 2, speed: 0, tx: g.x, tz: g.z, lag: 0,
        beat: next(s) * 6, size: 0.86 + next(s) * 0.26, offset: next(s) * Math.PI * 2, depth: next(s)
      });
    }
    s.groups.push(g);
    zone++;
  }
  return s;
}

/** The player has just taken fish out: everyone bolts, then the groups gather again. */
export function scarePond(s: PondState, layout: PondLayout, x: number, z: number): void {
  s.fright = 1.5;
  for (const g of s.groups) {
    const zone = layout.zones[g.zone];
    g.wait = 1.2 + next(s) * 1.6;
    g.feeding = false;
    for (let i = g.first; i < g.first + g.count; i++) {
      const f = s.fish[i];
      const away = Math.atan2(f.x - x, f.z - z) + (next(s) - 0.5) * 1.8;
      f.tx = clamp(f.x + Math.sin(away) * 0.7, zone.x0, zone.x1);
      f.tz = clamp(f.z + Math.cos(away) * 0.7, zone.z0, zone.z1);
      f.lag = 9;
      f.speed = 0.75;
    }
  }
}

const traitsOf = (s: PondState, g: Group): PondTraits => POND_TRAITS[g.rare && s.special ? s.special : 'bream'];

/** @param night 0 day .. 1 night; fish slow down, rest longer and stay near the caves */
export function stepPond(s: PondState, layout: PondLayout, night: number, dt: number): void {
  s.fright = Math.max(0, s.fright - dt);
  const calm = 1 - 0.6 * night;
  const rare = s.groups[s.groups.length - 1];
  const swimming = !s.special && rare?.rare ? rare.first : s.fish.length;
  for (const g of s.groups) {
    if (g.first >= swimming) continue;
    const t = traitsOf(s, g);
    const zone = layout.zones[g.zone];
    g.wait -= dt * calm;
    if (g.wait <= 0) {
      const roll = next(s);
      const hide = layout.hides[Math.floor(next(s) * layout.hides.length)];
      const inside = (p: { x: number; z: number }) => p.x > zone.x0 - 0.15 && p.x < zone.x1 + 0.15 && p.z > zone.z0 - 0.15 && p.z < zone.z1 + 0.15;
      g.feeding = false;
      if (roll < 0.28 * (1 - night) && inside(layout.feed)) {
        g.x = layout.feed.x;
        g.z = layout.feed.z;
        g.feeding = true;
        g.wait = 2.4 + next(s) * 2;
      } else if (hide && inside(hide) && roll > 1 - (0.12 + 0.55 * night)) {
        g.x = hide.x;
        g.z = hide.z;
        g.wait = 3 + next(s) * 4;
      } else {
        g.x = THREE.MathUtils.lerp(zone.x0, zone.x1, 0.08 + next(s) * 0.84);
        g.z = THREE.MathUtils.lerp(zone.z0, zone.z1, 0.08 + next(s) * 0.84);
        g.wait = 2.6 + next(s) * 3.4;
      }
      g.x = clamp(g.x, zone.x0, zone.x1);
      g.z = clamp(g.z, zone.z0, zone.z1);
      for (let i = g.first; i < g.first + g.count; i++) s.fish[i].lag = 0.15 + next(s) * 1.1;
    }
    for (let i = g.first; i < g.first + g.count; i++) {
      const f = s.fish[i];
      if (f.lag > 0) {
        f.lag -= dt;
        if (f.lag <= 0) {
          f.offset += 0.7 + next(s) * 1.4;
          const spread = g.feeding ? 0.10 : 0.17;
          f.tx = clamp(g.x + Math.sin(f.offset) * spread, zone.x0, zone.x1);
          f.tz = clamp(g.z + Math.cos(f.offset) * spread, zone.z0, zone.z1);
        }
      }
      let wx = f.tx - f.x;
      let wz = f.tz - f.z;
      const far = Math.hypot(wx, wz);
      // Personal space: neighbours in the same pool push each other aside.
      for (let k = 0; k < swimming; k++) {
        if (k === i) continue;
        const o = s.fish[k];
        const dx = f.x - o.x;
        const dz = f.z - o.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.026 || d2 < 1e-8) continue;
        const push = (0.026 - d2) * 9;
        wx += (dx / Math.sqrt(d2)) * push;
        wz += (dz / Math.sqrt(d2)) * push;
      }
      const bolt = s.fright > 0 ? 1 + 2.6 * Math.min(1, s.fright) : 1;
      const aim = Math.atan2(wx, wz);
      const gap = Math.atan2(Math.sin(aim - f.heading), Math.cos(aim - f.heading));
      const turn = t.turn * calm * bolt * dt * (0.35 + 0.65 * Math.min(1, far * 6));
      f.heading += clamp(gap, -turn, turn);
      // Slower through tight turns and near the goal, but a fish never quite stops.
      const want = t.speed * calm * bolt * (0.22 + 0.78 * Math.min(1, far * 3.2)) * (0.45 + 0.55 * Math.max(0, Math.cos(gap)));
      f.speed += (want - f.speed) * (1 - Math.exp(-3.2 * dt));
      f.x = clamp(f.x + Math.sin(f.heading) * f.speed * dt, zone.x0, zone.x1);
      f.z = clamp(f.z + Math.cos(f.heading) * f.speed * dt, zone.z0, zone.z1);
      f.beat += dt * t.swim.rate * (0.35 + 0.65 * Math.min(3, f.speed / t.speed));
    }
  }
}

interface Part {
  mesh: THREE.InstancedMesh;
  local: THREE.Matrix4;
}
interface Crowd {
  parts: Part[];
  anim: THREE.InstancedBufferAttribute;
  count: number;
}

const CAPACITY = 160;

/** Every farm on the raft shares one instanced mesh per species and material. */
export class PondSchool {
  public readonly group = new THREE.Group();
  private readonly crowds = new Map<PondModel, Crowd>();
  private readonly requested = new Set<PondModel>();
  private readonly ponds = new Map<string, { state: PondState; layout: PondLayout; common: number; seen: number }>();
  private readonly matrix = new THREE.Matrix4();
  private readonly pose = new THREE.Object3D();
  private frame = 0;
  private disposed = false;

  constructor(private readonly loader: Pick<ModelAssetManager, 'tryLoadGlb'>, private readonly kit: MaterialKit) {
    this.group.name = 'pondSchool';
    this.pose.rotation.order = 'YXZ';
  }

  public get fishDrawn(): number {
    let n = 0;
    for (const c of this.crowds.values()) n += c.count;
    return n;
  }

  public begin(): void {
    this.frame++;
    for (const c of this.crowds.values()) c.count = 0;
  }

  /**
   * @param grow 0..1 real production progress; the crowd grows a little towards the next harvest
   * @param coarse far away: steer every third frame only
   */
  public sync(
    uid: string, layout: PondLayout, level: 1 | 2 | 3, species: FishSpeciesId, at: THREE.Vector3,
    grow: number, night: number, collected: boolean, coarse: boolean, dt: number
  ): void {
    const crowd = POND_CROWD[level];
    const special = pondModelFor(species);
    const common = pondFx.full ? crowd.common : Math.ceil(crowd.common / 2);
    let pond = this.ponds.get(uid);
    if (!pond || pond.common !== common || pond.layout !== layout) {
      let seed = 2166136261;
      for (let i = 0; i < uid.length; i++) seed = Math.imul(seed ^ uid.charCodeAt(i), 16777619) >>> 0;
      pond = { state: createPond(layout, common, crowd.special, seed), layout, common, seen: 0 };
      this.ponds.set(uid, pond);
    }
    pond.seen = this.frame;
    const { state } = pond;
    state.special = special;
    if (collected) scarePond(state, layout, 0.3, 0.45);
    state.owed = Math.min(0.2, state.owed + Math.max(0, dt));
    if (!coarse || state.fright > 0 || (this.frame + state.seed) % 3 === 0) {
      stepPond(state, layout, night, state.owed);
      state.owed = 0;
    }
    for (const g of state.groups) {
      if (g.rare && !special) continue;
      const zone = layout.zones[g.zone];
      const kind: PondModel = g.rare && special ? special : 'bream';
      const t = POND_TRAITS[kind];
      const c = this.crowds.get(kind);
      if (!c) {
        this.request(kind);
        continue;
      }
      for (let i = g.first; i < g.first + g.count && c.count < CAPACITY; i++) {
        const f = state.fish[i];
        const nibble = g.feeding ? 0.6 : 1;
        const deep = clamp((t.depth + (f.depth - 0.5) * 0.4) * nibble, 0.12, 0.95) * zone.depth;
        const size = t.scale * f.size * (kind === 'bream' ? 0.84 + 0.16 * grow : 1) * (zone.depth < 0.1 ? 0.66 : 1);
        this.pose.position.set(at.x + f.x, at.y + zone.surface - 0.035 - deep + Math.sin(f.beat * 0.21) * 0.006, at.z + f.z);
        this.pose.rotation.set(g.feeding ? -0.22 : 0, f.heading, 0);
        this.pose.scale.setScalar(size);
        this.pose.updateMatrix();
        const n = c.count++;
        for (const p of c.parts) p.mesh.setMatrixAt(n, this.matrix.multiplyMatrices(this.pose.matrix, p.local));
        c.anim.setXY(n, f.beat, 0);
      }
    }
  }

  public end(): void {
    for (const c of this.crowds.values()) {
      for (const p of c.parts) {
        p.mesh.count = c.count;
        p.mesh.visible = c.count > 0;
        if (c.count > 0) p.mesh.instanceMatrix.needsUpdate = true;
      }
      if (c.count > 0) c.anim.needsUpdate = true;
    }
    if (this.frame % 300 === 0) {
      for (const [uid, pond] of this.ponds) if (pond.seen < this.frame - 200) this.ponds.delete(uid);
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const c of this.crowds.values()) {
      for (const p of c.parts) {
        p.mesh.removeFromParent();
        p.mesh.geometry.dispose();
        p.mesh.dispose();
      }
    }
    this.crowds.clear();
    this.ponds.clear();
  }

  private request(kind: PondModel): void {
    if (this.requested.has(kind)) return;
    this.requested.add(kind);
    void this.loader.tryLoadGlb(`pond:${kind}`, this.kit).then((template) => {
      if (template && !this.disposed) this.build(kind, template);
      // A lost connection must not leave the pond empty for good.
      else if (!this.disposed) setTimeout(() => this.requested.delete(kind), 15000);
    });
  }

  private build(kind: PondModel, template: THREE.Group): void {
    template.updateMatrixWorld(true);
    const toRoot = template.matrixWorld.clone().invert();
    const anim = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 2), 2).setUsage(THREE.DynamicDrawUsage);
    const parts: Part[] = [];
    template.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const source = obj.geometry as THREE.BufferGeometry;
      const geo = new THREE.BufferGeometry();
      geo.setIndex(source.index);
      for (const [name, attr] of Object.entries(source.attributes)) geo.setAttribute(name, attr);
      geo.setAttribute('fishAnim', anim);
      const mesh = new THREE.InstancedMesh(geo, obj.material as THREE.Material, CAPACITY);
      mesh.name = `pond:${kind}:${obj.name}`;
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(mesh);
      parts.push({ mesh, local: toRoot.clone().multiply(obj.matrixWorld) });
    });
    if (parts.length > 0) this.crowds.set(kind, { parts, anim, count: 0 });
  }
}

/** Paint for pond fish: bright enough to read through tinted water, with the swim bend on top. */
export function finishPondFish(mat: THREE.MeshStandardMaterial, kind: PondModel): void {
  const glow = mat.name.startsWith('mat_glow_');
  if (glow) {
    mat.emissive.copy(mat.color);
    mat.emissiveIntensity = 0.75;
  }
  mat.customProgramCacheKey = () => (glow ? 'pond-glow-1' : 'pond-fish-1');
  mat.onBeforeCompile = (shader) => {
    if (glow) return;
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      outgoingLight += diffuseColor.rgb * 0.34 * clamp(dot(totalDiffuse, vec3(0.6)) * 1.6 + 0.12, 0.0, 1.0);
      #include <opaque_fragment>`);
  };
  addSwim(mat, POND_TRAITS[kind].swim);
}
