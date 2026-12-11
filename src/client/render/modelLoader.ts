import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FISH_CATALOG } from '../../shared/config/fishCatalog.ts';
import type { BuildingKind, FishSpeciesId, WallKind } from '../../shared/types.ts';
import {
  bakeGeometry,
  isSharedGeometry,
  ownGeometry,
  releaseMergeInputs
} from './geometryOwnership.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import { TURRET_ARM_COCKED, TURRET_ARM_RELEASE } from './turretThrow.ts';

interface ModelManifest {
  models?: Record<string, string>;
}

const ANIMATED_PART_NAMES = new Set([
  'spinner',
  'pulse',
  'jaw',
  'sway',
  'arc',
  'turbine',
  'radar',
  'pedalWheel',
  'pedalWheelR',
  'rider',
  'throwArm',
  'throwStone',
  'swim'
]);

const OUTLINE_THICKNESS_DEFAULT = 0.018;
const OUTLINE_THICKNESS_CAMP = 0.025;

const fishToonCache = new WeakMap<MaterialKit, Map<number, THREE.MeshToonMaterial>>();

function getSharedToonColor(kit: MaterialKit, color: number): THREE.MeshToonMaterial {
  let byColor = fishToonCache.get(kit);
  if (!byColor) {
    byColor = new Map();
    fishToonCache.set(kit, byColor);
  }
  const hit = byColor.get(color);
  if (hit) return hit;
  const mat = new THREE.MeshToonMaterial({ color, gradientMap: kit.toonGradient });
  mat.userData.sharedMat = true;
  byColor.set(color, mat);
  return mat;
}

/**
 * Returns the canonical manifest asset key for a shelter building variant.
 */
export function getBuildingAssetKey(
  kind: BuildingKind,
  level: number,
  opts?: { worker?: boolean; campStage?: number }
): string {
  if (kind === 'camp_core') {
    const stage = Math.max(1, Math.min(5, Math.round(opts?.campStage ?? level)));
    return `camp_core:stage${stage}`;
  }
  const lv = Math.max(1, Math.min(3, Math.round(level)));
  if (kind === 'pedal_generator' && opts?.worker) {
    return `pedal_generator:lv${lv}:worker`;
  }
  return `${kind}:lv${lv}`;
}

/**
 * Returns the canonical manifest asset key for a defensive wall variant.
 */
export function getWallAssetKey(kind: WallKind, level: number): string {
  const lv = Math.max(1, Math.min(3, Math.round(level)));
  return `${kind}:lv${lv}`;
}

function ensureFloat32Attribute(geo: THREE.BufferGeometry, name: string): void {
  const attr = geo.getAttribute(name);
  if (!attr) return;
  const isInterleaved = 'isInterleavedBufferAttribute' in attr && attr.isInterleavedBufferAttribute;
  if (
    !isInterleaved &&
    attr instanceof THREE.BufferAttribute &&
    attr.array instanceof Float32Array &&
    !attr.normalized
  ) {
    return;
  }
  const itemSize = attr.itemSize;
  const count = attr.count;
  const arr = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    const base = i * itemSize;
    if (itemSize >= 1) arr[base] = attr.getX(i);
    if (itemSize >= 2) arr[base + 1] = attr.getY(i);
    if (itemSize >= 3) arr[base + 2] = attr.getZ(i);
    if (itemSize >= 4) arr[base + 3] = attr.getW(i);
  }
  geo.setAttribute(name, new THREE.Float32BufferAttribute(arr, itemSize));
}

export function expandNormals(geo: THREE.BufferGeometry, thickness: number): THREE.BufferGeometry {
  const out = ownGeometry(geo.clone());
  ensureFloat32Attribute(out, 'position');
  ensureFloat32Attribute(out, 'normal');
  const pos = out.getAttribute('position');
  const nrm = out.getAttribute('normal');
  if (!pos || !nrm) return out;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(
      i,
      pos.getX(i) + nrm.getX(i) * thickness,
      pos.getY(i) + nrm.getY(i) * thickness,
      pos.getZ(i) + nrm.getZ(i) * thickness
    );
  }
  pos.needsUpdate = true;
  out.computeBoundingSphere();
  return out;
}

/**
 * Normalizes a geometry into a non-indexed copy with strictly `position`, `normal`, and `uv`
 * attributes so `mergeGeometries` never returns `null` due to mismatched glTF attributes.
 */
export function normalizeGeometryForMerge(
  geo: THREE.BufferGeometry,
  matrix?: THREE.Matrix4
): THREE.BufferGeometry {
  const src = bakeGeometry(geo);
  src.clearGroups();
  for (const key of Object.keys(src.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      src.deleteAttribute(key);
    }
  }
  ensureFloat32Attribute(src, 'position');
  ensureFloat32Attribute(src, 'normal');
  ensureFloat32Attribute(src, 'uv');
  if (matrix) src.applyMatrix4(matrix);
  if (!src.getAttribute('normal')) src.computeVertexNormals();
  const pos = src.getAttribute('position');
  if (!src.getAttribute('uv') && pos) {
    src.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.count * 2), 2));
  }
  return src;
}

function isInsideAnimatedPart(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur && cur !== root) {
    if (ANIMATED_PART_NAMES.has(cur.name)) return true;
    cur = cur.parent;
  }
  return false;
}

/**
 * Attaches species-specific swimming fish (`name='swim'`) and rarity ring onto a `fish_farm`
 * model root (used when upgrading `fish_farm:lv<1..3>.glb` which omits baked fish).
 */
export function attachFishFarmSpeciesVisuals(
  root: THREE.Group,
  kit: MaterialKit,
  level: 1 | 2 | 3,
  species: FishSpeciesId = 'striped_bream'
): void {
  // Remove any previously attached species visuals cleanly before attaching.
  for (const ch of [...root.children]) {
    if (ch.name === 'swim' || ch.userData?.fishRarityRing) {
      root.remove(ch);
      ch.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry && !isSharedGeometry(obj.geometry)) {
          obj.geometry.dispose();
        }
      });
    }
  }

  const fishColor = new THREE.Color(FISH_CATALOG[species]?.color ?? '#7dd3fc').getHex();
  const fishBody = getSharedToonColor(kit, fishColor);
  const fishFin = fishBody;
  const fishCream = getSharedToonColor(kit, 0xf6efdd);
  const waterTop = 1.02;

  const addFishPart = (
    parent: THREE.Group,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
    rx = 0,
    ry = 0,
    rz = 0,
    noOutline = false
  ): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    if (noOutline) m.userData.noOutline = true;
    parent.add(m);
    return m;
  };

  const fishCount = level === 1 ? 2 : level === 2 ? 3 : 4;
  const spots: Array<[number, number]> = [
    [-0.22, -0.12],
    [0.18, 0.12],
    [-0.04, 0.26],
    [0.24, -0.22]
  ];

  for (let i = 0; i < fishCount; i++) {
    const [fx, fz] = spots[i];
    const fish = new THREE.Group();
    fish.name = 'swim';
    fish.position.set(fx, waterTop + 0.07, fz);
    fish.userData.phase = i * 1.7;

    const puffer = species === 'bottle_cap_puffer';
    const eel = species === 'volt_eel';
    const koi = species === 'golden_koi_king';

    const body = new THREE.Mesh(new THREE.SphereGeometry(puffer ? 0.16 : 0.15, 10, 8), fishBody);
    if (puffer) body.scale.set(1, 0.95, 0.95);
    else if (eel) body.scale.set(2.2, 0.5, 0.48);
    else if (koi) body.scale.set(1.5, 0.8, 0.7);
    else body.scale.set(1.35, 0.72, 0.62);
    fish.add(body);

    addFishPart(
      fish,
      new THREE.ConeGeometry(puffer ? 0.09 : 0.12, puffer ? 0.13 : 0.2, 5),
      fishFin,
      eel ? -0.42 : -0.235,
      0,
      0,
      0,
      0,
      -Math.PI / 2
    ).scale.set(1, 1, 0.35);
    addFishPart(fish, new THREE.ConeGeometry(0.055, 0.1, 4), fishFin, -0.02, 0.095, 0, 0, 0, 0.5).scale.set(
      1,
      1,
      0.35
    );
    addFishPart(fish, new THREE.ConeGeometry(0.045, 0.09, 4), fishFin, 0.05, -0.035, 0.095, 1.0, 0, 0.7).scale.set(
      1,
      1,
      0.4
    );
    addFishPart(fish, new THREE.ConeGeometry(0.045, 0.09, 4), fishFin, 0.05, -0.035, -0.095, -1.0, 0, 0.7).scale.set(
      1,
      1,
      0.4
    );
    addFishPart(fish, new THREE.SphereGeometry(0.085, 8, 6), fishCream, -0.06, 0.02, 0.075).scale.set(1.1, 0.75, 0.42);
    addFishPart(fish, new THREE.SphereGeometry(0.065, 8, 6), fishCream, 0.08, -0.025, 0.065).scale.set(1, 0.8, 0.4);

    if (puffer) {
      for (let s = 0; s < 6; s++) {
        const a = (s / 6) * Math.PI * 2;
        addFishPart(
          fish,
          new THREE.ConeGeometry(0.035, 0.1, 4),
          fishFin,
          Math.cos(a) * 0.16,
          Math.sin(a) * 0.14,
          0,
          0,
          0,
          -a
        );
      }
      addFishPart(fish, new THREE.CylinderGeometry(0.06, 0.06, 0.03, 8), kit.portBlue, 0.05, 0.18, 0);
    }
    if (species === 'striped_bream') {
      for (const sx of [-0.08, 0.03, 0.13]) {
        const k = Math.sqrt(Math.max(0, 1 - (sx / 0.2025) ** 2));
        addFishPart(fish, new THREE.BoxGeometry(0.018, 0.229 * k, 0.197 * k), fishCream, sx, 0, 0, 0, 0, 0, true);
      }
    }
    if (species === 'kelp_oil_belly' || species === 'scrap_shark') {
      const kelpMat = getSharedToonColor(kit, 0x166534);
      for (let s = 0; s < 3; s++) {
        addFishPart(fish, new THREE.ConeGeometry(0.04, 0.16, 4), kelpMat, -0.08 + s * 0.08, 0.12, -0.04, 0, 0, 0.35);
      }
    }
    if (koi) {
      addFishPart(fish, new THREE.ConeGeometry(0.13, 0.22, 5), fishFin, -0.255, 0, 0, 0, 0, Math.PI);
      addFishPart(
        fish,
        new THREE.SphereGeometry(0.06, 6, 5),
        getSharedToonColor(kit, 0xef4444),
        0.02,
        0.02,
        0.07,
        0,
        0,
        0,
        true
      );
    }
    if (species === 'tin_can_tuna') {
      addFishPart(fish, new THREE.TorusGeometry(0.13, 0.032, 5, 10), kit.rustIron, 0, 0, 0, 0, 0, Math.PI / 2);
    }
    if (species === 'bulb_angler') {
      addFishPart(fish, new THREE.CylinderGeometry(0.012, 0.012, 0.26, 4), kit.darkSteel, 0.08, 0.18, 0.02, 0, 0, 0.5);
      addFishPart(fish, new THREE.SphereGeometry(0.05, 8, 6), kit.glowCyan, 0.17, 0.31, 0.02, 0, 0, 0, true);
    }

    addFishPart(fish, new THREE.SphereGeometry(0.03, 6, 5), kit.darkSteel, 0.135, 0.055, 0.075);

    // Merge fish children by material for compact draw calls & add cel outline.
    fish.updateMatrixWorld(true);
    const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const outlines: THREE.BufferGeometry[] = [];
    for (const child of [...fish.children]) {
      if (!(child instanceof THREE.Mesh)) continue;
      child.updateMatrix();
      const baked = normalizeGeometryForMerge(child.geometry, child.matrix);
      const list = buckets.get(child.material as THREE.Material) ?? [];
      list.push(baked);
      buckets.set(child.material as THREE.Material, list);
      if (!child.userData.noOutline) {
        outlines.push(expandNormals(baked, 0.014));
      }
      fish.remove(child);
      child.geometry.dispose();
    }
    for (const [mat, geos] of buckets) {
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (merged) {
        fish.add(new THREE.Mesh(merged, mat));
      }
      releaseMergeInputs(geos, merged);
    }
    if (outlines.length > 0) {
      const mergedOutline = outlines.length === 1 ? outlines[0] : mergeGeometries(outlines, false);
      if (mergedOutline) {
        const ink = new THREE.Mesh(mergedOutline, kit.outlineMat);
        ink.userData.isOutline = true;
        fish.add(ink);
      }
      releaseMergeInputs(outlines, mergedOutline);
    }
    root.add(fish);
  }

  if (species === 'golden_koi_king' || species === 'bulb_angler' || species === 'volt_eel') {
    const ringGeo = new THREE.TorusGeometry(0.46, 0.022, 5, 20);
    const ring = new THREE.Mesh(ringGeo, fishBody);
    ring.position.set(0, waterTop + 0.02, 0);
    ring.rotation.x = Math.PI / 2;
    ring.userData.fishRarityRing = true;
    const ringInk = new THREE.Mesh(expandNormals(ringGeo, 0.012), kit.outlineMat);
    ringInk.userData.isOutline = true;
    ring.add(ringInk);
    root.add(ring);
  }
}

/**
 * Standard `.glb` asset loader with template cache and smooth procedural fallback.
 * Reads `public/assets/models/manifest.json` once so missing `.glb` assets never emit 404 console errors.
 */
export class ModelAssetManager {
  private loader = new GLTFLoader();
  private templateCache = new Map<string, THREE.Group>();
  private inFlight = new Map<string, Promise<THREE.Group | null>>();
  private manifestPromise: Promise<Record<string, string>> | null = null;
  private ownedMaterials = new Set<THREE.Material>();
  private ownedTextures = new Set<THREE.Texture>();
  private disposed = false;
  private baseUrl: string;

  constructor(baseUrl = './') {
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  }

  private getManifest(): Promise<Record<string, string>> {
    if (this.manifestPromise) return this.manifestPromise;
    if (typeof fetch !== 'function') {
      this.manifestPromise = Promise.resolve({});
      return this.manifestPromise;
    }
    this.manifestPromise = fetch(`${this.baseUrl}assets/models/manifest.json`)
      .then(async (res) => {
        if (!res.ok) return {};
        const parsed = (await res.json()) as ModelManifest;
        return parsed.models ?? {};
      })
      .catch(() => ({}));
    return this.manifestPromise;
  }

  /**
   * Returns a cached `.glb` clone immediately if loaded, otherwise returns the procedural
   * fallback immediately and optionally invokes `onUpgrade` if a `.glb` entry exists in manifest.json.
   */
  public loadOrFallback(
    assetKey: string,
    fallbackBuilder: () => THREE.Group,
    kit: MaterialKit,
    onUpgrade?: (glbClone: THREE.Group) => void
  ): THREE.Group {
    if (this.disposed) {
      return fallbackBuilder();
    }
    const cached = this.templateCache.get(assetKey);
    if (cached) {
      return cached.clone(true);
    }

    if (onUpgrade) {
      void this.tryLoadGlb(assetKey, kit).then((tpl) => {
        if (tpl && !this.disposed) onUpgrade(tpl.clone(true));
      });
    }
    return fallbackBuilder();
  }

  public async tryLoadGlb(assetKey: string, kit: MaterialKit): Promise<THREE.Group | null> {
    if (this.disposed) return null;
    const cached = this.templateCache.get(assetKey);
    if (cached) return cached;

    const existingFlight = this.inFlight.get(assetKey);
    if (existingFlight) return existingFlight;

    const promise = (async () => {
      const manifest = await this.getManifest();
      if (this.disposed) return null;
      const relPath = manifest[assetKey];
      if (!relPath) return null;
      const url =
        relPath.startsWith('http') || relPath.startsWith('/')
          ? relPath
          : `${this.baseUrl}assets/models/${relPath}`;
      try {
        const gltf = await this.loader.loadAsync(url);
        const root = gltf.scene;
        if (this.disposed) {
          this.disposeGroupFully(root, kit);
          return null;
        }
        this.adaptToCelShaded(root, kit, assetKey);
        this.templateCache.set(assetKey, root);
        return root;
      } catch {
        return null;
      } finally {
        this.inFlight.delete(assetKey);
      }
    })();

    this.inFlight.set(assetKey, promise);
    return promise;
  }

  public adaptToCelShaded(root: THREE.Group, kit: MaterialKit, assetKey?: string): void {
    root.userData.isGlbAsset = true;
    const outlineThickness = assetKey?.startsWith('camp_core')
      ? OUTLINE_THICKNESS_CAMP
      : OUTLINE_THICKNESS_DEFAULT;

    const kitTextureSet = new Set<THREE.Texture>(kit.textures);
    kitTextureSet.add(kit.toonGradient);
    const kitMaterialSet = new Set<THREE.Material>();
    for (const val of Object.values(kit)) {
      if (val instanceof THREE.Material) kitMaterialSet.add(val);
    }

    const adaptedMatCache = new Map<string, THREE.Material>();
    const disposableSourceMats = new Set<THREE.Material>();

    const adaptMaterial = (
      src: THREE.Material | null | undefined,
      meshObj: THREE.Object3D
    ): THREE.Material => {
      const matName = (src?.name ?? '').toLowerCase();
      const roleHint = typeof src?.userData?.role === 'string' ? src.userData.role.toLowerCase() : '';
      const isGlowOrPort =
        matName.startsWith('mat_glow_') ||
        matName.startsWith('mat_port_') ||
        roleHint === 'glow' ||
        roleHint === 'port';
      const isGlass = matName.startsWith('mat_glass_') || roleHint === 'glass';
      const isNoOutline = Boolean(meshObj.userData?.noOutline || src?.userData?.noOutline || isGlowOrPort);
      if (isNoOutline) {
        meshObj.userData.noOutline = true;
      }

      if (src && !kitMaterialSet.has(src) && !src.userData?.sharedMat) {
        disposableSourceMats.add(src);
      }

      const map = src && 'map' in src ? ((src.map as THREE.Texture | null) ?? null) : null;
      if (map && !kitTextureSet.has(map)) {
        this.ownedTextures.add(map);
      }

      const srcColor =
        src && 'color' in src && src.color instanceof THREE.Color
          ? src.color.clone()
          : new THREE.Color(0xffffff);
      const intentionalTint = Boolean(src?.userData?.intentionalTint || meshObj.userData?.intentionalTint);
      const finalColor = map && !intentionalTint ? new THREE.Color(0xffffff) : srcColor;

      const srcOpacity =
        src && 'opacity' in src && typeof (src as { opacity?: number }).opacity === 'number'
          ? (src as { opacity: number }).opacity
          : 1;
      const srcTransparent = Boolean(src && 'transparent' in src && src.transparent);
      const srcEmissive =
        !isGlowOrPort && src && 'emissive' in src && src.emissive instanceof THREE.Color
          ? src.emissive.clone()
          : new THREE.Color(0x000000);
      const srcEmissiveIntensity =
        !isGlowOrPort &&
        src &&
        'emissiveIntensity' in src &&
        typeof (src as THREE.MeshStandardMaterial).emissiveIntensity === 'number'
          ? (src as THREE.MeshStandardMaterial).emissiveIntensity
          : 1;

      const role = isGlowOrPort ? 'basic' : isGlass ? 'glass' : 'toon';
      const opacity = isGlass ? 0.68 : srcTransparent ? srcOpacity : 1;
      const transparent = isGlass || srcTransparent;
      const key = `${role}|${finalColor.getHexString()}|${map?.uuid ?? ''}|${transparent ? opacity.toFixed(3) : '1'}|${srcEmissive.getHexString()}|${srcEmissiveIntensity.toFixed(2)}`;
      const cachedMat = adaptedMatCache.get(key);
      if (cachedMat) return cachedMat;

      let adapted: THREE.Material;
      if (isGlowOrPort) {
        adapted = new THREE.MeshBasicMaterial({
          color: finalColor,
          map: map ?? null,
          transparent: srcTransparent,
          opacity: srcTransparent ? srcOpacity : 1
        });
        adapted.userData.noOutline = true;
      } else if (isGlass) {
        adapted = new THREE.MeshToonMaterial({
          color: finalColor,
          map: map ?? null,
          transparent: true,
          opacity: 0.68,
          gradientMap: kit.toonGradient
        });
      } else {
        adapted = new THREE.MeshToonMaterial({
          color: finalColor,
          map: map ?? null,
          transparent: srcTransparent,
          opacity: srcTransparent ? srcOpacity : 1,
          emissive: srcEmissive,
          emissiveIntensity: srcEmissiveIntensity,
          gradientMap: kit.toonGradient
        });
      }
      adapted.userData.sharedMat = true;
      adaptedMatCache.set(key, adapted);
      this.ownedMaterials.add(adapted);
      return adapted;
    };

    // 1. Restore deterministic animated userData & collect animated vs static meshes.
    let swimIndex = 0;
    const animMeshes: THREE.Mesh[] = [];
    const staticMeshes: THREE.Mesh[] = [];

    root.traverse((obj) => {
      if (obj === root) return;
      if (obj.name === 'throwArm') {
        obj.userData.cocked = TURRET_ARM_COCKED;
        obj.userData.release = TURRET_ARM_RELEASE;
        obj.rotation.x = TURRET_ARM_COCKED;
      } else if (obj.name === 'swim') {
        if (typeof obj.userData.phase !== 'number') {
          obj.userData.phase = swimIndex * 1.7;
        }
        swimIndex += 1;
      } else if (obj.name === 'jaw') {
        if (typeof obj.userData.baseRx !== 'number') {
          obj.userData.baseRx = obj.rotation.x;
        }
      }

      if (!(obj instanceof THREE.Mesh) || obj.userData?.isOutline) return;
      if (isInsideAnimatedPart(obj, root)) {
        animMeshes.push(obj);
      } else {
        staticMeshes.push(obj);
      }
    });

    // 2. Adapt animated sub-part meshes in-place (preserving local pivots & hierarchy).
    const keptAnimGeos = new Set<THREE.BufferGeometry>();
    for (const mesh of animMeshes) {
      const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      mesh.material = adaptMaterial(srcMat, mesh);
      if (mesh.geometry) {
        if (!mesh.geometry.getAttribute('normal')) {
          mesh.geometry.computeVertexNormals();
        } else {
          ensureFloat32Attribute(mesh.geometry, 'normal');
        }
        mesh.geometry.userData.sharedGeo = true;
        keptAnimGeos.add(mesh.geometry);
        if (!mesh.userData.noOutline) {
          const hasOutline = mesh.children.some((c) => c instanceof THREE.Mesh && c.userData?.isOutline);
          if (!hasOutline) {
            const expanded = expandNormals(mesh.geometry, outlineThickness);
            expanded.userData.sharedGeo = true;
            const outline = new THREE.Mesh(expanded, kit.outlineMat);
            outline.userData.isOutline = true;
            mesh.add(outline);
          }
        }
      }
    }

    // 3. Normalize, batch, and outline static meshes into compact draw calls.
    if (staticMeshes.length > 0) {
      root.updateMatrixWorld(true);
      const invRoot = root.matrixWorld.clone().invert();
      const relMatrix = new THREE.Matrix4();
      const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
      const staticOutlines: THREE.BufferGeometry[] = [];
      const replacedStaticGeos = new Set<THREE.BufferGeometry>();

      for (const mesh of staticMeshes) {
        const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const mat = adaptMaterial(srcMat, mesh);
        const geo = mesh.geometry;
        mesh.parent?.remove(mesh);
        if (!geo) continue;
        const pos = geo.getAttribute('position');
        if (!pos || pos.count === 0) continue;

        if (!isSharedGeometry(geo)) replacedStaticGeos.add(geo);
        relMatrix.multiplyMatrices(invRoot, mesh.matrixWorld);
        const normalized = normalizeGeometryForMerge(geo, relMatrix);
        if (!mesh.userData.noOutline) {
          staticOutlines.push(expandNormals(normalized, outlineThickness));
        }
        const list = buckets.get(mat) ?? [];
        list.push(normalized);
        buckets.set(mat, list);
      }

      for (const g of replacedStaticGeos) {
        if (!keptAnimGeos.has(g)) g.dispose();
      }

      // Prune empty non-animated wrapper nodes left over from glTF hierarchy.
      const pruneEmpty = (node: THREE.Object3D): void => {
        for (const child of [...node.children]) {
          pruneEmpty(child);
          if (
            child !== root &&
            !(child instanceof THREE.Mesh) &&
            child.children.length === 0 &&
            !ANIMATED_PART_NAMES.has(child.name)
          ) {
            node.remove(child);
          }
        }
      };
      pruneEmpty(root);

      for (const [mat, geos] of buckets) {
        const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
        if (merged) {
          merged.userData.sharedGeo = true;
          const mesh = new THREE.Mesh(merged, mat);
          mesh.userData.hasMergedOutline = true;
          if (mat.userData?.noOutline) mesh.userData.noOutline = true;
          root.add(mesh);
          releaseMergeInputs(geos, merged);
        } else {
          for (const g of geos) {
            g.userData.sharedGeo = true;
            const mesh = new THREE.Mesh(g, mat);
            mesh.userData.hasMergedOutline = true;
            if (mat.userData?.noOutline) mesh.userData.noOutline = true;
            root.add(mesh);
          }
        }
      }

      if (staticOutlines.length > 0) {
        const mergedInk =
          staticOutlines.length === 1 ? staticOutlines[0] : mergeGeometries(staticOutlines, false);
        if (mergedInk) {
          mergedInk.userData.sharedGeo = true;
          const inkMesh = new THREE.Mesh(mergedInk, kit.outlineMat);
          inkMesh.userData.isOutline = true;
          root.add(inkMesh);
          releaseMergeInputs(staticOutlines, mergedInk);
        } else {
          for (const g of staticOutlines) {
            g.userData.sharedGeo = true;
            const inkMesh = new THREE.Mesh(g, kit.outlineMat);
            inkMesh.userData.isOutline = true;
            root.add(inkMesh);
          }
        }
      }
    }

    for (const srcMat of disposableSourceMats) {
      srcMat.dispose();
    }
  }

  private disposeGroupFully(root: THREE.Object3D, kit?: MaterialKit): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const kitMats = new Set<THREE.Material>();
    const kitTexs = new Set<THREE.Texture>();
    if (kit) {
      for (const val of Object.values(kit)) {
        if (val instanceof THREE.Material) kitMats.add(val);
      }
      for (const t of kit.textures) kitTexs.add(t);
      kitTexs.add(kit.toonGradient);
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
      if (kitMats.has(m)) continue;
      if ('map' in m && m.map instanceof THREE.Texture && !kitTexs.has(m.map)) {
        m.map.dispose();
      }
      m.dispose();
    }
  }

  public dispose(): void {
    this.disposed = true;
    const geosToDispose = new Set<THREE.BufferGeometry>();
    for (const root of this.templateCache.values()) {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry) {
          geosToDispose.add(obj.geometry);
        }
      });
    }
    for (const g of geosToDispose) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();

    this.templateCache.clear();
    this.inFlight.clear();
    this.ownedMaterials.clear();
    this.ownedTextures.clear();
    this.manifestPromise = null;
  }
}
