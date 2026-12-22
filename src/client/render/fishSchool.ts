import * as THREE from 'three';
import type { ShelterFishKind } from '../../shared/types.ts';
import { getFishEntityKey } from './entityGlb.ts';
import { getFishSwimStyle } from './fishSwim.ts';
import type { ModelAssetManager } from './modelLoader.ts';
import type { MaterialKit } from './proceduralTextures.ts';

/** Kinds the ordinary waves can send; loaded as soon as the base is defended. */
const WAVE_KINDS: readonly ShelterFishKind[] = ['darter', 'mutant', 'puffer', 'armor', 'shark'];

/**
 * `scale` turns model units into fish-scale units, so each species is about as long as its hit
 * circle suggests; `lift` raises big-jawed fish until the mouth clears the water.
 */
const MODEL_FIT: Partial<Record<ShelterFishKind, { scale: number; lift: number }>> = {
  darter: { scale: 0.92, lift: 0.05 },
  mutant: { scale: 0.95, lift: 0.16 },
  puffer: { scale: 0.8, lift: 0.05 },
  armor: { scale: 0.86, lift: 0.05 },
  shark: { scale: 0.83, lift: 0.13 },
  storm_eel: { scale: 0.84, lift: 0.08 },
  fog_angler: { scale: 0.82, lift: 0.24 }
};

interface SchoolPart {
  mesh: THREE.InstancedMesh;
  /** Transform inside the fish; for jaw parts, relative to the hinge. */
  local: THREE.Matrix4;
  hinge: THREE.Matrix4 | null;
}

interface School {
  parts: SchoolPart[];
  anim: THREE.InstancedBufferAttribute;
  count: number;
  /** Frames left in which an empty school is still submitted, so its shaders compile early. */
  warm: number;
}

/**
 * Draws the ordinary raid fish: one instanced mesh per material of each species, so a crowd costs
 * no more draw calls than a single fish. `place` returns false while a species is still loading.
 */
export class FishSchool {
  public readonly group = new THREE.Group();
  private readonly schools = new Map<ShelterFishKind, School>();
  private readonly requested = new Set<ShelterFishKind>();
  private loader: ModelAssetManager | null = null;
  private kit: MaterialKit | null = null;
  private disposed = false;
  private readonly scaled = new THREE.Matrix4();
  private readonly matrix = new THREE.Matrix4();
  private readonly jawTurn = new THREE.Matrix4();

  constructor(private readonly capacity: number) {
    this.group.name = 'fishSchool';
  }

  public attach(loader: ModelAssetManager, kit: MaterialKit): void {
    this.loader = loader;
    this.kit = kit;
  }

  public begin(): void {
    for (const kind of WAVE_KINDS) this.request(kind);
    for (const school of this.schools.values()) school.count = 0;
  }

  /** Beats per second (radians) of this species' tail. */
  public swimRate(kind: ShelterFishKind): number {
    return getFishSwimStyle(getFishEntityKey(kind))?.rate ?? 8;
  }

  /**
   * @param phase swim beat in radians
   * @param flash 0..1 blend to white after a hit
   * @param jaw hinge angle in radians added to the modelled pose; positive opens
   */
  public place(kind: ShelterFishKind, fish: THREE.Matrix4, phase: number, flash: number, jaw: number): boolean {
    const school = this.schools.get(kind);
    if (!school) {
      this.request(kind);
      return false;
    }
    if (school.count >= this.capacity) return true;
    const i = school.count++;
    const { scale, lift } = MODEL_FIT[kind] ?? { scale: 1, lift: 0 };
    this.scaled.copy(fish).multiply(this.matrix.makeScale(scale, scale, scale).setPosition(0, lift, 0));
    for (const part of school.parts) {
      this.matrix.copy(this.scaled);
      if (part.hinge) this.matrix.multiply(part.hinge).multiply(this.jawTurn.makeRotationX(jaw));
      this.matrix.multiply(part.local);
      part.mesh.setMatrixAt(i, this.matrix);
    }
    school.anim.setXY(i, phase, flash);
    return true;
  }

  public end(): void {
    for (const school of this.schools.values()) {
      const visible = school.count > 0 || school.warm > 0;
      if (school.warm > 0) school.warm--;
      for (const part of school.parts) {
        part.mesh.visible = visible;
        part.mesh.count = school.count;
        if (school.count > 0) part.mesh.instanceMatrix.needsUpdate = true;
      }
      if (school.count > 0) school.anim.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.disposed = true;
    for (const school of this.schools.values()) {
      for (const part of school.parts) {
        part.mesh.removeFromParent();
        part.mesh.geometry.dispose();
        part.mesh.dispose();
      }
    }
    this.schools.clear();
  }

  private request(kind: ShelterFishKind): void {
    if (!this.loader || !this.kit || this.requested.has(kind)) return;
    this.requested.add(kind);
    const key = getFishEntityKey(kind);
    const cached = this.loader.getCachedTemplate(key);
    if (cached) {
      this.build(kind, cached);
      return;
    }
    void this.loader.tryLoadGlb(key, this.kit).then((template) => {
      if (template && !this.disposed) this.build(kind, template);
    });
  }

  private build(kind: ShelterFishKind, template: THREE.Group): void {
    template.updateMatrixWorld(true);
    const toRoot = template.matrixWorld.clone().invert();
    const anim = new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * 2), 2);
    anim.setUsage(THREE.DynamicDrawUsage);
    const parts: SchoolPart[] = [];
    template.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const source = obj.geometry as THREE.BufferGeometry;
      // Same buffers as the template, plus this school's own per-fish animation values.
      const geo = new THREE.BufferGeometry();
      geo.setIndex(source.index);
      for (const [name, attr] of Object.entries(source.attributes)) geo.setAttribute(name, attr);
      geo.setAttribute('fishAnim', anim);
      const mesh = new THREE.InstancedMesh(geo, obj.material as THREE.Material, this.capacity);
      mesh.name = `${kind}:${obj.name}`;
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const local = toRoot.clone().multiply(obj.matrixWorld);
      let hinge: THREE.Matrix4 | null = null;
      for (let o: THREE.Object3D | null = obj; o && o !== template; o = o.parent) {
        if (o.name !== 'jaw') continue;
        hinge = toRoot.clone().multiply(o.matrixWorld);
        local.premultiply(hinge.clone().invert());
        break;
      }
      this.group.add(mesh);
      parts.push({ mesh, local, hinge });
    });
    if (parts.length > 0) this.schools.set(kind, { parts, anim, count: 0, warm: 2 });
  }
}

/** Jaw angle over a bite: gape wide, snap shut, settle. `progress` runs 0..1; idle mouths breathe. */
export function jawAngle(progress: number, phase: number): number {
  if (progress <= 0 || progress >= 1) return -0.05 + Math.sin(phase * 0.35) * 0.04;
  if (progress < 0.45) return 0.34 * Math.sin((progress / 0.45) * Math.PI * 0.5);
  if (progress < 0.6) return 0.34 - ((progress - 0.45) / 0.15) * 0.5;
  return -0.16 * (1 - (progress - 0.6) / 0.4);
}
