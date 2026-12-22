import * as THREE from 'three';
import {
  cloneSharedModel,
  isSharedGeometry,
  markModelGeometryShared,
  markSharedGeometry
} from './geometryOwnership.ts';
import { mergeStaticSubtree } from './meshBatching.ts';
import { box, cone, cyl, dodeca, octa, sphere, toonColor, torus, add } from './primitiveHelpers.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import type { ModelAssetManager } from './modelLoader.ts';

export type EnemyAttackKind =
  | 'bite'
  | 'ranged'
  | 'lunge'
  | 'ram'
  | 'saw'
  | 'explode'
  | 'acid'
  | 'lightning'
  | 'waterspout'
  | 'frost';

export type AttackModelKey =
  | 'attack:hook:lv1'
  | 'attack:hook:lv2'
  | 'attack:hook:lv3'
  | 'attack:weapon:lv1'
  | 'attack:weapon:lv2'
  | 'attack:weapon:lv3'
  | 'attack:turret:catapult'
  | 'attack:turret:blower'
  | 'attack:turret:tesla'
  | 'attack:pirate:shot'
  | `attack:enemy:${EnemyAttackKind}`;

export const ATTACK_ASSET_KEYS: readonly AttackModelKey[] = [
  'attack:hook:lv1',
  'attack:hook:lv2',
  'attack:hook:lv3',
  'attack:weapon:lv1',
  'attack:weapon:lv2',
  'attack:weapon:lv3',
  'attack:turret:catapult',
  'attack:turret:blower',
  'attack:turret:tesla',
  'attack:pirate:shot',
  'attack:enemy:bite',
  'attack:enemy:ranged',
  'attack:enemy:lunge',
  'attack:enemy:ram',
  'attack:enemy:saw',
  'attack:enemy:explode',
  'attack:enemy:acid',
  'attack:enemy:lightning',
  'attack:enemy:waterspout',
  'attack:enemy:frost'
] as const;

export function getHookAttackKey(level: number): AttackModelKey {
  return level >= 3 ? 'attack:hook:lv3' : level === 2 ? 'attack:hook:lv2' : 'attack:hook:lv1';
}

export function getWeaponAttackKey(level: number): AttackModelKey {
  return level >= 3 ? 'attack:weapon:lv3' : level === 2 ? 'attack:weapon:lv2' : 'attack:weapon:lv1';
}

export function getTurretAttackKey(kindOrLevel: 'catapult' | 'blower' | 'tesla' | number): AttackModelKey {
  if (kindOrLevel === 'tesla' || (typeof kindOrLevel === 'number' && kindOrLevel >= 3)) {
    return 'attack:turret:tesla';
  }
  if (kindOrLevel === 'blower' || kindOrLevel === 2) {
    return 'attack:turret:blower';
  }
  return 'attack:turret:catapult';
}

export function getEnemyAttackKey(kind: EnemyAttackKind): AttackModelKey {
  return `attack:enemy:${kind}`;
}

export interface HookRopeStyle {
  colorHex: number;
  widthScale: number;
  whipAmp: number;
  clawScale: number;
}

export function getHookRopeStyle(level: number): HookRopeStyle {
  if (level >= 3) {
    return { colorHex: 0x38bdf8, widthScale: 1.25, whipAmp: 0.42, clawScale: 1.2 };
  }
  if (level === 2) {
    return { colorHex: 0xfacc15, widthScale: 1.1, whipAmp: 0.36, clawScale: 1.1 };
  }
  return { colorHex: 0xd9a05b, widthScale: 1.0, whipAmp: 0.32, clawScale: 1.0 };
}

const fallbackProtoCache = new WeakMap<MaterialKit, Map<AttackModelKey, THREE.Group>>();

function releaseFallbackGroup(root: THREE.Group, kit: MaterialKit): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const kitMats = new Set<THREE.Material>();
  for (const val of Object.values(kit)) {
    if (val instanceof THREE.Material) kitMats.add(val);
  }
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.geometry) geos.add(obj.geometry);
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of list) {
      if (m) mats.add(m);
    }
  });
  for (const g of geos) g.dispose();
  for (const m of mats) {
    if (!kitMats.has(m) && !m.userData?.sharedMat) m.dispose();
  }
}

export function disposeAttackFallbacks(kit: MaterialKit): void {
  const map = fallbackProtoCache.get(kit);
  if (!map) return;
  for (const group of map.values()) {
    releaseFallbackGroup(group, kit);
  }
  map.clear();
  fallbackProtoCache.delete(kit);
}

function buildFallbackByKey(kit: MaterialKit, key: AttackModelKey): THREE.Group {
  const g = new THREE.Group();
  const acidMat = toonColor(kit, 0x84cc16);
  const violetMat = toonColor(kit, 0x9333ea);
  const iceMat = toonColor(kit, 0xbae6fd);
  const orangeMat = toonColor(kit, 0xfb923c);
  const whiteMat = toonColor(kit, 0xf8fafc);

  switch (key) {
    case 'attack:hook:lv1': {
      add(g, cyl(0.11, 0.14, 0.3, 8), kit.ropeTan, 0, 0, 0.05, Math.PI / 2);
      add(g, torus(0.13, 0.03, 5, 10), kit.rustIron, 0, 0, -0.18, 0, Math.PI / 2, 0);
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        add(g, cone(0.065, 0.42, 5), kit.rustIron, Math.cos(a) * 0.16, Math.sin(a) * 0.16, 0.24, 0.55, 0, a);
      }
      break;
    }
    case 'attack:hook:lv2': {
      add(g, cyl(0.16, 0.18, 0.34, 8), kit.steel, 0, 0, 0.02, Math.PI / 2);
      add(g, cyl(0.22, 0.22, 0.12, 10), kit.hazard, 0, 0, -0.18, Math.PI / 2);
      add(g, octa(0.14, 0), kit.glowCyan, 0, 0, 0.2, 0, 0, 0, { noOutline: true });
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        add(g, cone(0.075, 0.46, 5), kit.steel, Math.cos(a) * 0.18, Math.sin(a) * 0.18, 0.26, 0.55, 0, a);
      }
      break;
    }
    case 'attack:hook:lv3': {
      add(g, cyl(0.18, 0.21, 0.38, 10), kit.brassGold, 0, 0, -0.04, Math.PI / 2);
      add(g, torus(0.24, 0.035, 5, 12), kit.glowCyan, 0, 0, 0.14, 0, 0, 0, { noOutline: true });
      add(g, cone(0.05, 0.45, 5), kit.darkSteel, 0, 0, 0.36, Math.PI / 2);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        add(g, cone(0.07, 0.48, 5), kit.brassGold, Math.cos(a) * 0.2, Math.sin(a) * 0.2, 0.26, 0.52, 0, a);
      }
      break;
    }
    case 'attack:weapon:lv1': {
      add(g, cone(0.19, 0.54, 8), kit.glassCyan, 0, 0, 0.14, Math.PI / 2);
      add(g, cyl(0.14, 0.14, 0.16, 8), orangeMat, 0, 0, -0.18, Math.PI / 2);
      add(g, sphere(0.11, 6, 5), kit.glowCyan, 0, 0, 0.26, 0, 0, 0, { noOutline: true });
      break;
    }
    case 'attack:weapon:lv2': {
      add(g, octa(0.24, 0), kit.brassGold);
      add(g, torus(0.28, 0.035, 5, 10), kit.copper, 0, 0, 0, 0.5, 0.4, 0);
      add(g, sphere(0.15, 6, 5), kit.glowYellow, 0, 0, 0.12, 0, 0, 0, { noOutline: true });
      break;
    }
    case 'attack:weapon:lv3': {
      add(g, torus(0.34, 0.05, 5, 10), violetMat);
      add(g, torus(0.2, 0.04, 5, 10), kit.glowYellow, 0, 0, 0.08, 0, 0, 0, { noOutline: true });
      add(g, sphere(0.12, 6, 5), kit.glowYellow, 0, 0, 0.08, 0, 0, 0, { noOutline: true });
      break;
    }
    case 'attack:turret:catapult': {
      add(g, dodeca(0.24, 0), kit.rustIron);
      add(g, box(0.14, 0.08, 0.48), kit.woodDeck, 0.06, 0.05, 0, 0.3, 0.5, 0.2);
      add(g, torus(0.23, 0.035, 5, 10), kit.ropeTan, 0, 0, 0, 0.6, 0.3, 0);
      break;
    }
    case 'attack:turret:blower': {
      add(g, sphere(0.22, 8, 6), kit.glassCyan);
      add(g, torus(0.31, 0.04, 5, 10, Math.PI * 1.4), violetMat, 0, 0.04, 0, 0.4, 0.3, 0);
      add(g, torus(0.32, 0.035, 5, 10, Math.PI * 1.3), kit.glowCyan, 0, -0.04, 0, -0.4, 1.0, 0, { noOutline: true });
      break;
    }
    case 'attack:turret:tesla': {
      add(g, sphere(0.24, 8, 6), kit.glowCyan, 0, 0, 0, 0, 0, 0, { noOutline: true });
      add(g, torus(0.34, 0.03, 4, 10), kit.glowYellow, 0, 0, 0, 0.5, 0.3, 0, { noOutline: true });
      add(g, torus(0.34, 0.03, 4, 10), kit.glowYellow, 0, 0, 0, -0.7, 1.1, 0, { noOutline: true });
      break;
    }
    case 'attack:pirate:shot': {
      add(g, dodeca(0.25, 0), kit.pirateHull);
      add(g, cone(0.13, 0.3, 6), orangeMat, 0, 0, -0.24, -Math.PI / 2, 0, 0, { noOutline: true });
      break;
    }
    case 'attack:enemy:bite': {
      for (const s of [-1, 1]) {
        add(g, torus(0.34, 0.06, 5, 10, Math.PI), kit.hullRed, 0, s * 0.16, 0, s * 0.35, 0, -Math.PI * 0.5);
        for (let i = -1; i <= 1; i++) {
          add(g, cone(0.05, 0.15, 4), whiteMat, i * 0.16, s * 0.12, 0.24, s > 0 ? Math.PI : 0, 0, 0, { noOutline: true });
        }
      }
      break;
    }
    case 'attack:enemy:ranged': {
      add(g, cone(0.14, 0.64, 5), kit.glowYellow, 0, 0, 0.1, Math.PI / 2, 0, 0, { noOutline: true });
      add(g, box(0.32, 0.05, 0.24), kit.glowCyan, 0, 0, -0.14, 0, 0, 0.4, { noOutline: true });
      break;
    }
    case 'attack:enemy:lunge': {
      for (const ox of [-0.16, 0, 0.16]) {
        add(g, cone(0.06, 0.54, 4), violetMat, ox, 0.08, 0.1, Math.PI * 0.42, 0, 0);
      }
      add(g, sphere(0.13, 6, 5), kit.glowCyan, 0, 0.1, 0.32, 0, 0, 0, { noOutline: true });
      break;
    }
    case 'attack:enemy:ram': {
      add(g, torus(0.4, 0.1, 5, 10, Math.PI * 1.1), kit.glassCyan, 0, 0, -0.06, Math.PI / 2, 0, -Math.PI * 0.55);
      for (let i = -2; i <= 2; i++) {
        add(g, cone(0.07, 0.22, 4), orangeMat, i * 0.16, 0.04, 0.26, Math.PI / 2, 0, i * 0.2);
      }
      break;
    }
    case 'attack:enemy:saw': {
      add(g, cyl(0.38, 0.38, 0.07, 12), kit.rustIron);
      add(g, cyl(0.18, 0.18, 0.11, 8), kit.hazard);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        add(g, cone(0.07, 0.18, 4), kit.steel, Math.cos(a) * 0.4, 0, Math.sin(a) * 0.4, 0, 0, -Math.PI / 2 + a);
      }
      break;
    }
    case 'attack:enemy:explode': {
      add(g, octa(0.3, 0), kit.glowYellow, 0, 0, 0, 0, 0, 0, { noOutline: true });
      add(g, dodeca(0.24, 0), kit.hazard);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        add(g, cone(0.1, 0.34, 4), orangeMat, Math.cos(a) * 0.34, 0, Math.sin(a) * 0.34, 0, a, Math.PI / 2, { noOutline: true });
      }
      break;
    }
    case 'attack:enemy:acid': {
      add(g, sphere(0.24, 8, 6), acidMat, 0, 0.12, 0);
      add(g, torus(0.28, 0.06, 5, 10), acidMat, 0, -0.04, 0, Math.PI / 2);
      add(g, sphere(0.09, 6, 5), kit.glowYellow, 0.18, 0.32, 0.12, 0, 0, 0, { noOutline: true });
      break;
    }
    case 'attack:enemy:lightning': {
      add(g, box(0.15, 0.72, 0.15), kit.glowYellow, 0.06, 0.35, 0, 0, 0, 0.24, { noOutline: true });
      add(g, box(0.14, 0.72, 0.14), kit.glowCyan, -0.06, 0.96, 0, 0, 0, -0.24, { noOutline: true });
      add(g, torus(0.26, 0.05, 4, 8), kit.glowYellow, 0, 0.06, 0, Math.PI / 2, 0, 0, { noOutline: true });
      break;
    }
    case 'attack:enemy:waterspout': {
      for (let i = 0; i < 4; i++) {
        add(g, torus(0.16 + i * 0.09, 0.07, 5, 10), kit.glassCyan, 0, 0.16 + i * 0.25, 0, Math.PI / 2);
      }
      break;
    }
    case 'attack:enemy:frost': {
      add(g, cone(0.14, 0.7, 5), iceMat, 0, 0.34, 0);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        add(g, cone(0.1, 0.52, 4), iceMat, Math.cos(a) * 0.2, 0.2, Math.sin(a) * 0.2, 0.5 * Math.sin(a), a, -0.5 * Math.cos(a));
      }
      add(g, torus(0.34, 0.045, 4, 10), kit.glowCyan, 0, 0.04, 0, Math.PI / 2, 0, 0, { noOutline: true });
      break;
    }
  }

  mergeStaticSubtree(g, kit, { outlineThickness: 0.018, shareGeometry: true });
  g.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      markSharedGeometry(obj.geometry);
    }
  });
  return g;
}

export function createAttackFallbackModel(kit: MaterialKit, key: AttackModelKey): THREE.Group {
  let byKey = fallbackProtoCache.get(kit);
  if (!byKey) {
    byKey = new Map();
    fallbackProtoCache.set(kit, byKey);
  }
  const hit = byKey.get(key);
  if (hit) return cloneSharedModel(hit);

  const built = buildFallbackByKey(kit, key);
  byKey.set(key, built);
  return cloneSharedModel(built);
}

interface PoolLayer {
  mesh: THREE.InstancedMesh;
  localMatrix: THREE.Matrix4;
  writeCount: number;
}

interface TransientEffectSlot {
  active: boolean;
  key: AttackModelKey;
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  roll: number;
  baseScale: number;
  endScale: number;
  ageSec: number;
  durationSec: number;
  spinSpeed: number;
  riseSpeed: number;
  /** Travel speed along `yaw`, for effects that keep flying. */
  forwardSpeed: number;
}

export interface AttackEffectSpawnOpts {
  x: number;
  y: number;
  z: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
  scale?: number;
  endScale?: number;
  durationSec?: number;
  spinSpeed?: number;
  riseSpeed?: number;
  forwardSpeed?: number;
}

export interface AttackModelPoolOptions {
  capacityPerKey?: number;
  maxEffects?: number;
}

/**
 * Zero-allocation instanced pool for all 20 player/turret/enemy attack models.
 * Starts from procedural cel-shaded fallbacks and upgrades seamlessly to Draco+WebP GLBs
 * as soon as `ModelAssetManager` completes idle prewarming or on-demand loading.
 */
export class AttackModelPool {
  private readonly parentGroup: THREE.Group;
  private readonly kit: MaterialKit;
  private readonly capacityPerKey: number;
  private readonly layersByKey = new Map<AttackModelKey, PoolLayer[]>();
  private readonly upgradedKeys = new Set<AttackModelKey>();
  private readonly effects: TransientEffectSlot[];
  private effectCursor = 0;
  private upgradeStarted = false;
  private disposed = false;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpInstMat = new THREE.Matrix4();
  private readonly tmpFinalMat = new THREE.Matrix4();

  constructor(parentGroup: THREE.Group, kit: MaterialKit, opts: AttackModelPoolOptions = {}) {
    this.parentGroup = parentGroup;
    this.kit = kit;
    this.capacityPerKey = Math.max(4, opts.capacityPerKey ?? 28);
    const maxEffects = Math.max(8, opts.maxEffects ?? 48);
    this.effects = Array.from({ length: maxEffects }, () => ({
      active: false,
      key: 'attack:enemy:bite' as AttackModelKey,
      x: 0,
      y: 0,
      z: 0,
      pitch: 0,
      yaw: 0,
      roll: 0,
      baseScale: 1,
      endScale: 1,
      ageSec: 0,
      durationSec: 0.4,
      spinSpeed: 0,
      riseSpeed: 0,
      forwardSpeed: 0
    }));

    for (const key of ATTACK_ASSET_KEYS) {
      const tpl = createAttackFallbackModel(kit, key);
      this.setLayersFromTemplate(key, tpl);
    }
  }

  private setLayersFromTemplate(key: AttackModelKey, template: THREE.Object3D): void {
    const existing = this.layersByKey.get(key);
    if (existing) {
      for (const layer of existing) {
        this.parentGroup.remove(layer.mesh);
        layer.mesh.dispose();
      }
    }

    template.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(template.matrixWorld).invert();
    const layers: PoolLayer[] = [];

    template.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      // Preserve sharedGeo / sharedMat ownership on all pooled meshes; never toggle shadows.
      markSharedGeometry(obj.geometry);
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (!mat) return;
      mat.userData = { ...(mat.userData ?? {}), sharedMat: true };

      const localMatrix = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
      const inst = new THREE.InstancedMesh(obj.geometry, mat, this.capacityPerKey);
      inst.count = 0;
      inst.frustumCulled = false;
      inst.castShadow = false;
      inst.receiveShadow = false;
      inst.userData.sharedGeo = true;
      inst.userData.sharedMat = true;
      inst.userData.attackKey = key;
      this.parentGroup.add(inst);
      layers.push({ mesh: inst, localMatrix, writeCount: 0 });
    });

    this.layersByKey.set(key, layers);
  }

  /**
   * Synchronously swaps in any already-cached GLB templates from `loader`, and triggers
   * non-blocking upgrades for remaining keys if not yet cached.
   */
  public upgradeFromModelLoader(loader: ModelAssetManager): void {
    if (this.disposed) return;
    for (const key of ATTACK_ASSET_KEYS) {
      if (this.upgradedKeys.has(key)) continue;
      const cached = loader.getCachedTemplate(key);
      if (cached) {
        markModelGeometryShared(cached);
        this.setLayersFromTemplate(key, cached);
        this.upgradedKeys.add(key);
      }
    }
    if (this.upgradeStarted) return;
    this.upgradeStarted = true;
    for (const key of ATTACK_ASSET_KEYS) {
      if (this.upgradedKeys.has(key)) continue;
      void loader.tryLoadGlb(key, this.kit).then((tpl) => {
        if (!tpl || this.disposed || this.upgradedKeys.has(key)) return;
        markModelGeometryShared(tpl);
        this.setLayersFromTemplate(key, tpl);
        this.upgradedKeys.add(key);
      });
    }
  }

  public isKeyUpgraded(key: AttackModelKey): boolean {
    return this.upgradedKeys.has(key);
  }

  public getLayerCount(key: AttackModelKey): number {
    return this.layersByKey.get(key)?.length ?? 0;
  }

  public getActiveInstanceCount(key: AttackModelKey): number {
    const layers = this.layersByKey.get(key);
    return layers && layers.length > 0 ? layers[0].mesh.count : 0;
  }

  public beginFrame(): void {
    for (const layers of this.layersByKey.values()) {
      for (const layer of layers) {
        layer.writeCount = 0;
      }
    }
  }

  public pushInstance(
    key: AttackModelKey,
    x: number,
    y: number,
    z: number,
    pitch = 0,
    yaw = 0,
    roll = 0,
    sx = 1,
    sy = sx,
    sz = sx
  ): void {
    const layers = this.layersByKey.get(key);
    if (!layers || layers.length === 0) return;

    this.tmpPos.set(x, y, z);
    this.tmpEuler.set(pitch, yaw, roll, 'YXZ');
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.set(sx, sy, sz);
    this.tmpInstMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);

    for (const layer of layers) {
      if (layer.writeCount >= this.capacityPerKey) continue;
      this.tmpFinalMat.multiplyMatrices(this.tmpInstMat, layer.localMatrix);
      layer.mesh.setMatrixAt(layer.writeCount, this.tmpFinalMat);
      layer.writeCount += 1;
    }
  }

  public spawnEffect(key: AttackModelKey, opts: AttackEffectSpawnOpts): void {
    let slot: TransientEffectSlot | null = null;
    for (let i = 0; i < this.effects.length; i++) {
      if (!this.effects[i].active) {
        slot = this.effects[i];
        break;
      }
    }
    if (!slot) {
      slot = this.effects[this.effectCursor];
      this.effectCursor = (this.effectCursor + 1) % this.effects.length;
    }
    slot.active = true;
    slot.key = key;
    slot.x = opts.x;
    slot.y = opts.y;
    slot.z = opts.z;
    slot.yaw = opts.yaw ?? 0;
    slot.pitch = opts.pitch ?? 0;
    slot.roll = opts.roll ?? 0;
    slot.baseScale = opts.scale ?? 1;
    slot.endScale = opts.endScale ?? slot.baseScale * 1.15;
    slot.ageSec = 0;
    slot.durationSec = Math.max(0.05, opts.durationSec ?? 0.42);
    slot.spinSpeed = opts.spinSpeed ?? 0;
    slot.riseSpeed = opts.riseSpeed ?? 0;
    slot.forwardSpeed = opts.forwardSpeed ?? 0;
  }

  public stepEffects(dt: number): void {
    const stepDt = Math.max(0, dt);
    for (let i = 0; i < this.effects.length; i++) {
      const slot = this.effects[i];
      if (!slot.active) continue;
      slot.ageSec += stepDt;
      if (slot.ageSec >= slot.durationSec) {
        slot.active = false;
        continue;
      }
      const t = slot.ageSec / slot.durationSec;
      const scale = slot.baseScale + (slot.endScale - slot.baseScale) * t;
      slot.roll += slot.spinSpeed * stepDt;
      slot.y += slot.riseSpeed * stepDt;
      slot.x += Math.sin(slot.yaw) * slot.forwardSpeed * stepDt;
      slot.z += Math.cos(slot.yaw) * slot.forwardSpeed * stepDt;
      this.pushInstance(
        slot.key,
        slot.x,
        slot.y,
        slot.z,
        slot.pitch,
        slot.yaw,
        slot.roll,
        scale,
        scale,
        scale
      );
    }
  }

  public endFrame(): void {
    for (const layers of this.layersByKey.values()) {
      for (const layer of layers) {
        if (layer.writeCount > 0 || layer.mesh.count > 0) {
          layer.mesh.count = layer.writeCount;
          if (layer.writeCount > 0) {
            layer.mesh.instanceMatrix.needsUpdate = true;
          }
        }
      }
    }
  }

  public clearEffects(): void {
    for (const slot of this.effects) slot.active = false;
    this.beginFrame();
    this.endFrame();
  }

  public dispose(): void {
    this.disposed = true;
    for (const layers of this.layersByKey.values()) {
      for (const layer of layers) {
        this.parentGroup.remove(layer.mesh);
        // Only dispose the InstancedMesh handle itself; never free sharedGeo/sharedMat.
        if (!isSharedGeometry(layer.mesh.geometry)) {
          markSharedGeometry(layer.mesh.geometry);
        }
        layer.mesh.dispose();
      }
    }
    this.layersByKey.clear();
    this.upgradedKeys.clear();
  }
}
