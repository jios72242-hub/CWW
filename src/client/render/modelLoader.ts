import * as THREE from 'three';
import { finishLodgeMaterial } from './lodgeSurface.ts';
import { finishOxygenMaterial } from './pufferOxygen.ts';
import { finishPondWater } from './pondRig.ts';
import { finishPondFish, type PondModel } from './pondSchool.ts';
import { finishEelSkin } from './eelRig.ts';
import { finishBeam } from './beaconRig.ts';
import { finishSurface, makeSurfaceTexture } from './marineMaterials.ts';
import { addSwim, createFishWarmupProbes, getFishSwimStyle } from './fishSwim.ts';
import { addShoreNet } from './shoreNet.ts';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { createHeroWarmupProbe, isHeroTemplate, prepareHeroTemplate } from './heroRig.ts';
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
import {
  buildPositionOnlyOutline,
  getSharedStructureOutlineMat,
  getSharedVertexBasicMat,
  mergeStaticSubtree
} from './meshBatching.ts';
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
  'swim',
  'boatRadar',
  'boatFlags',
  'tailFin',
  'cargo',
  'bodyGroup',
  'headGroup',
  'leftArmPivot',
  'rightArmPivot',
  'leftLegPivot',
  'rightLegPivot'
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
/**
 * The service worker serves GLBs cache-first, so a remodelled file needs a new URL or returning
 * players would keep the old one. Bump the number whenever the files behind a prefix change.
 */
const ASSET_VERSION_QUERIES: ReadonlyArray<readonly [prefix: string, query: string]> = [
  ['puffer_oxygen:', '?o2=4'],
  ['detail:puffer_oxygen:', '?o2=4'],
  ['eel_generator:', '?v=2'],
  ['fishing_net:', '?v=2'],
  ['fish_farm:', '?v=2'],
  ['respawn_beacon:', '?v=2'],
  ['gear_bench:', '?v=2'],
  ['defense_turret:', '?v=2'],
  ['attack:turret:', '?v=2'],
  ['entity:boat:', '?v=2'],
  ['entity:fish:', '?v=2'],
  ['entity:shark:', '?v=2'],
  ['entity:player:orange_diver', '?hero=1']
];

export function assetVersionQuery(assetKey: string): string {
  return ASSET_VERSION_QUERIES.find(([prefix]) => assetKey.startsWith(prefix))?.[1] ?? '';
}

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
  return buildPositionOnlyOutline(geo, thickness) ?? ownGeometry(geo.clone());
}

function isIdentityMatrix(m: THREE.Matrix4): boolean {
  const e = m.elements;
  return (
    Math.abs(e[0] - 1) < 1e-6 && Math.abs(e[1]) < 1e-6 && Math.abs(e[2]) < 1e-6 && Math.abs(e[3]) < 1e-6 &&
    Math.abs(e[4]) < 1e-6 && Math.abs(e[5] - 1) < 1e-6 && Math.abs(e[6]) < 1e-6 && Math.abs(e[7]) < 1e-6 &&
    Math.abs(e[8]) < 1e-6 && Math.abs(e[9]) < 1e-6 && Math.abs(e[10] - 1) < 1e-6 && Math.abs(e[11]) < 1e-6 &&
    Math.abs(e[12]) < 1e-6 && Math.abs(e[13]) < 1e-6 && Math.abs(e[14]) < 1e-6 && Math.abs(e[15] - 1) < 1e-6
  );
}

/**
 * Prepares a single unmerged static geometry while preserving its index buffer.
 */
function prepareSingleStaticGeometry(
  geo: THREE.BufferGeometry,
  matrix?: THREE.Matrix4
): THREE.BufferGeometry {
  const out = ownGeometry(geo.clone());
  out.clearGroups();
  for (const key of Object.keys(out.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      out.deleteAttribute(key);
    }
  }
  ensureFloat32Attribute(out, 'position');
  ensureFloat32Attribute(out, 'normal');
  ensureFloat32Attribute(out, 'uv');
  if (matrix && !isIdentityMatrix(matrix)) {
    out.applyMatrix4(matrix);
  }
  if (!out.getAttribute('normal')) out.computeVertexNormals();
  const pos = out.getAttribute('position');
  if (!out.getAttribute('uv') && pos) {
    out.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.count * 2), 2));
  }
  out.computeBoundingSphere();
  return out;
}

function bakeVertexColor(geo: THREE.BufferGeometry, color: THREE.Color): void {
  const pos = geo.getAttribute('position');
  if (!pos) return;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    arr[i * 3] = color.r;
    arr[i * 3 + 1] = color.g;
    arr[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3));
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

function getNearestAnimatedAncestor(obj: THREE.Object3D, root: THREE.Object3D): THREE.Object3D | null {
  let cur: THREE.Object3D | null = obj;
  while (cur && cur !== root) {
    if (ANIMATED_PART_NAMES.has(cur.name)) return cur;
    cur = cur.parent;
  }
  return null;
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
  // Revised farms get their fish from pondSchool.ts; this route only serves the older models.
  if (root.userData.farmRevision === 1) return;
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
    fish.position.set(fx, root.userData.marineRevision ? waterTop - 0.063 - i * 0.048 : waterTop + 0.07, fz);
    if (root.userData.marineRevision) fish.scale.setScalar(species === 'volt_eel' ? 0.44 : 0.65);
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
    mergeStaticSubtree(fish, kit, {
      skipOutline: !!root.userData.marineRevision,
      outlineThickness: 0.014,
      outlineMat: getSharedStructureOutlineMat(kit)
    });
    root.add(fish);
  }

  if (species === 'golden_koi_king' || species === 'bulb_angler' || species === 'volt_eel') {
    const ringGeo = new THREE.TorusGeometry(0.46, 0.022, 5, 20);
    const ring = new THREE.Mesh(ringGeo, fishBody);
    ring.position.set(0, waterTop + 0.02, 0);
    ring.rotation.x = Math.PI / 2;
    ring.userData.fishRarityRing = true;
    const ringInk = new THREE.Mesh(expandNormals(ringGeo, 0.012), getSharedStructureOutlineMat(kit));
    ringInk.userData.isOutline = true;
    ringInk.userData.sharedMat = true;
    ring.add(ringInk);
    root.add(ring);
  }
}

export const LOBBY_PREWARM_BUILDING_KEYS = [
  'camp_core:stage1',
  'water_purifier:lv1',
  'storage_chest:lv1',
  'defense_turret:lv1',
  'defense_turret:lv2',
  'defense_turret:lv3',
  'gear_bench:lv1',
  'crop_planter:lv1',
  'salt_rack:lv1',
  'fishing_net:lv1',
  'respawn_beacon:lv1',
  'pedal_generator:lv1',
  'dormitory:lv1',
  'scrap_seawall:lv1',
  'barrel_wall:lv1',
  'water_boom:lv1'
] as const;

let activeModelManager: ModelAssetManager | null = null;

export function getActiveModelAssetManager(): ModelAssetManager | null {
  return activeModelManager;
}

function createMinimalPrewarmKit(): MaterialKit {
  const steps = new Uint8Array([92, 165, 224, 255]);
  const toonGradient = new THREE.DataTexture(steps, 4, 1, THREE.RedFormat);
  toonGradient.minFilter = THREE.NearestFilter;
  toonGradient.magFilter = THREE.NearestFilter;
  toonGradient.generateMipmaps = false;
  toonGradient.needsUpdate = true;

  const mats: THREE.Material[] = [];
  const toon = (color: number, transparent = false, opacity = 1): THREE.MeshToonMaterial => {
    const m = new THREE.MeshToonMaterial({ color, gradientMap: toonGradient, transparent, opacity });
    m.userData.sharedMat = true;
    mats.push(m);
    return m;
  };
  const basic = (color: number): THREE.MeshBasicMaterial => {
    const m = new THREE.MeshBasicMaterial({ color });
    m.userData.sharedMat = true;
    mats.push(m);
    return m;
  };
  const outlineMat = new THREE.MeshBasicMaterial({ color: 0x1b242c, side: THREE.BackSide });
  outlineMat.userData.sharedMat = true;
  mats.push(outlineMat);

  return {
    textures: [toonGradient],
    toonGradient,
    outlineMat,
    woodDeck: toon(0xc29563),
    woodTrim: toon(0x9a6d3f),
    rustIron: toon(0xb45309),
    steel: toon(0xcbd5e1),
    darkSteel: toon(0x475569),
    hullRed: toon(0xef4444),
    ceramicWhite: toon(0xf1f5f9),
    brassGold: toon(0xf59e0b),
    copper: toon(0xd97706),
    hazard: toon(0xfacc15),
    glassCyan: toon(0x38bdf8, true, 0.68),
    glowCyan: basic(0x22d3ee),
    glowYellow: basic(0xfde047),
    barrelBlue: toon(0x3b82f6),
    barrelYellow: toon(0xeab308),
    ropeTan: toon(0xd6b88d),
    seabed: toon(0x157496),
    pirateHull: toon(0x334155),
    portRed: basic(0xef4444),
    portBlue: basic(0x0ea5e9),
    portYellow: basic(0xfacc15),
    dispose: () => {
      toonGradient.dispose();
      for (const m of mats) m.dispose();
    }
  };
}

function scheduleIdleTurn(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const ric = (
      globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }
    ).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(() => resolve(), { timeout: timeoutMs });
      return;
    }
    setTimeout(resolve, 0);
  });
}

/**
 * Standard `.glb` asset loader with template cache and smooth procedural fallback.
 * Reads `public/assets/models/manifest.json` once so missing `.glb` assets never emit 404 console errors.
 */
export class ModelAssetManager {
  private loader = new GLTFLoader();
  private dracoLoader: DRACOLoader | null = null;
  private templateCache = new Map<string, THREE.Group>();
  private detailRetryAfter = new Map<string, number>();
  private inFlight = new Map<string, Promise<THREE.Group | null>>();
  private manifestPromise: Promise<Record<string, string>> | null = null;
  private attackManifestPromise: Promise<Record<string, string>> | null = null;
  private entityManifestPromise: Promise<Record<string, string>> | null = null;
  private sharedAdaptedMats = new Map<string, THREE.Material>();
  private ownedMaterials = new Set<THREE.Material>();
  private ownedTextures = new Set<THREE.Texture>();
  private lodgeTextures = new Map<string, THREE.DataTexture>();
  private warmupGeos: THREE.BufferGeometry[] = [];
  private surfaceNoise?: THREE.DataTexture;
  private prewarmKit: MaterialKit | null = null;
  private internalPrewarmKit: MaterialKit | null = null;
  private warmupCompileDone = false;
  private activeLoads = 0;
  private loadQueue: Array<() => void> = [];
  private readonly maxConcurrentLoads = 4;
  private disposed = false;
  private baseUrl: string;

  constructor(baseUrl = './') {
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    if (typeof Worker !== 'undefined') {
      this.dracoLoader = new DRACOLoader();
      this.dracoLoader.setDecoderPath(`${this.baseUrl}assets/draco/`);
      this.dracoLoader.setDecoderConfig({ type: 'wasm' });
      this.dracoLoader.setWorkerLimit(2);
      this.loader.setDRACOLoader(this.dracoLoader);
    }
    activeModelManager = this;
  }

  private acquireLoadSlot(): Promise<void> {
    if (this.activeLoads < this.maxConcurrentLoads) {
      this.activeLoads += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.loadQueue.push(() => {
        this.activeLoads += 1;
        resolve();
      });
    });
  }

  private releaseLoadSlot(): void {
    this.activeLoads = Math.max(0, this.activeLoads - 1);
    const next = this.loadQueue.shift();
    if (next) next();
  }

  private getManifest(): Promise<Record<string, string>> {
    if (this.manifestPromise) return this.manifestPromise;
    if (typeof fetch !== 'function') {
      this.manifestPromise = Promise.resolve({});
      return this.manifestPromise;
    }
    this.manifestPromise = fetch(THREE.DefaultLoadingManager.resolveURL(`${this.baseUrl}assets/models/manifest.json`))
      .then(async (res) => {
        if (!res.ok) return {};
        const parsed = (await res.json()) as ModelManifest;
        return parsed.models ?? {};
      })
      .catch(() => ({}));
    return this.manifestPromise;
  }

  private getAttackManifest(): Promise<Record<string, string>> {
    if (this.attackManifestPromise) return this.attackManifestPromise;
    if (typeof fetch !== 'function') {
      this.attackManifestPromise = Promise.resolve({});
      return this.attackManifestPromise;
    }
    this.attackManifestPromise = fetch(
      THREE.DefaultLoadingManager.resolveURL(`${this.baseUrl}assets/models/attacks/manifest.json`)
    )
      .then(async (res) => {
        if (!res.ok) return {};
        const parsed = (await res.json()) as ModelManifest;
        return parsed.models ?? {};
      })
      .catch(() => ({}));
    return this.attackManifestPromise;
  }

  private getEntityManifest(): Promise<Record<string, string>> {
    if (this.entityManifestPromise) return this.entityManifestPromise;
    if (typeof fetch !== 'function') {
      this.entityManifestPromise = Promise.resolve({});
      return this.entityManifestPromise;
    }
    this.entityManifestPromise = fetch(
      THREE.DefaultLoadingManager.resolveURL(`${this.baseUrl}assets/models/entities/manifest.json`)
    )
      .then(async (res) => {
        if (!res.ok) return {};
        const parsed = (await res.json()) as ModelManifest;
        return parsed.models ?? {};
      })
      .catch(() => ({}));
    return this.entityManifestPromise;
  }

  public hasCached(assetKey: string): boolean {
    return this.templateCache.has(assetKey);
  }

  public getCachedTemplate(assetKey: string): THREE.Group | null {
    return this.templateCache.get(assetKey) ?? null;
  }

  /**
   * Initializes shared cel-shading textures, Draco WASM worker decoder, and base material kit
   * ahead of entering the 3D scene so first render / first attack never hitches.
   */
  public prewarmMaterials(kit?: MaterialKit): MaterialKit {
    if (!this.surfaceNoise) {
      this.surfaceNoise = makeSurfaceTexture();
      this.ownedTextures.add(this.surfaceNoise);
    }
    try {
      const draco = this.dracoLoader as (DRACOLoader & { preload?: () => void }) | null;
      if (draco && typeof draco.preload === 'function') {
        draco.preload();
      }
    } catch {
      /* ignore in environments without WebAssembly/Worker support */
    }
    if (kit) {
      this.prewarmKit = kit;
      return kit;
    }
    if (this.prewarmKit) return this.prewarmKit;
    if (!this.internalPrewarmKit) {
      this.internalPrewarmKit = createMinimalPrewarmKit();
    }
    return this.internalPrewarmKit;
  }

  /**
   * Preloads the given GLB asset keys across low-priority idle slices while the lobby is idle.
   * Safe to call multiple times: cached/in-flight keys are skipped and disposal aborts cleanly.
   */
  public async prewarmInIdle(
    keys: readonly string[],
    opts?: { kit?: MaterialKit; concurrency?: number; timeoutMs?: number }
  ): Promise<{ loaded: number; skipped: number; failed: number }> {
    if (this.disposed) return { loaded: 0, skipped: keys.length, failed: 0 };
    const kit = this.prewarmMaterials(opts?.kit);
    await Promise.all([this.getAttackManifest(), this.getEntityManifest(), this.getManifest()]);
    if (this.disposed) return { loaded: 0, skipped: keys.length, failed: 0 };

    const uniqueKeys = [...new Set(keys)];
    const pending: string[] = [];
    let skipped = 0;
    for (const key of uniqueKeys) {
      if (this.templateCache.has(key)) {
        skipped += 1;
      } else {
        pending.push(key);
      }
    }

    const concurrency = Math.max(1, Math.min(4, opts?.concurrency ?? 2));
    const timeoutMs = Math.max(100, opts?.timeoutMs ?? 800);
    let loaded = 0;
    let failed = 0;

    for (let i = 0; i < pending.length; i += concurrency) {
      if (this.disposed) break;
      await scheduleIdleTurn(timeoutMs);
      if (this.disposed) break;
      const batch = pending.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map(async (key) => {
          if (this.templateCache.has(key)) return 'skipped' as const;
          const tpl = await this.tryLoadGlb(key, kit);
          return tpl ? ('loaded' as const) : ('failed' as const);
        })
      );
      for (const res of results) {
        if (res === 'loaded') loaded += 1;
        else if (res === 'skipped') skipped += 1;
        else failed += 1;
      }
    }

    return { loaded, skipped, failed };
  }

  /**
   * Attaches live renderer context for non-blocking shader precompilation when available.
   */
  public attachWarmupContext(
    kit: MaterialKit,
    renderer?: THREE.WebGLRenderer | null,
    scene?: THREE.Scene | null,
    camera?: THREE.Camera | null
  ): void {
    this.prewarmMaterials(kit);
    if (!renderer || !scene || !camera || this.warmupCompileDone || this.disposed) return;
    this.warmupCompileDone = true;
    const run = (): void => {
      if (this.disposed) return;
      const noise = this.surfaceNoise;
      const warmupGroup = new THREE.Group();
      warmupGroup.name = '__entityPbrWarmup';
      warmupGroup.position.set(0, -999, 0);
      const vcGeo = new THREE.PlaneGeometry(0.01, 0.01);
      vcGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(12).fill(1), 3));
      const plainGeo = new THREE.PlaneGeometry(0.01, 0.01);
      const probeMats: THREE.Material[] = [];

      if (noise) {
        const hullVc = new THREE.MeshStandardMaterial({ map: noise, vertexColors: true });
        finishSurface(hullVc, noise, 'hull');
        const hullPlain = new THREE.MeshStandardMaterial({ map: noise });
        finishSurface(hullPlain, noise, 'hull');
        const glassMat = new THREE.MeshStandardMaterial({
          transparent: true,
          depthWrite: false,
          side: THREE.FrontSide
        });
        finishSurface(glassMat, noise, 'glass');
        probeMats.push(hullVc, hullPlain, glassMat);

        const m1 = new THREE.Mesh(vcGeo, hullVc);
        const m2 = new THREE.Mesh(plainGeo, hullPlain);
        const m3 = new THREE.Mesh(plainGeo, glassMat);
        for (const m of [m1, m2, m3]) {
          m.castShadow = false;
          m.receiveShadow = false;
          m.frustumCulled = false;
          warmupGroup.add(m);
        }
        for (const m of createFishWarmupProbes(noise)) {
          probeMats.push(m.material as THREE.MeshStandardMaterial);
          this.warmupGeos.push(m.geometry);
          warmupGroup.add(m);
        }
      }

      const glowMat = new THREE.MeshStandardMaterial({
        color: 0x22d3ee,
        emissive: new THREE.Color(0x22d3ee),
        emissiveIntensity: 0.64,
        roughness: 0.39
      });
      probeMats.push(glowMat);
      const m4 = new THREE.Mesh(plainGeo, glowMat);
      m4.castShadow = false;
      m4.receiveShadow = false;
      m4.frustumCulled = false;
      warmupGroup.add(m4);

      if (noise) {
        for (const probe of createHeroWarmupProbe(kit, noise)) {
          probeMats.push(probe.material as THREE.Material);
          this.warmupGeos.push(probe.geometry);
          warmupGroup.add(probe);
        }
      }

      for (const m of probeMats) {
        m.userData.sharedMat = true;
        this.ownedMaterials.add(m);
      }
      this.warmupGeos.push(vcGeo, plainGeo);

      // Remove probe meshes from the scene once compilation finishes, but defer disposing
      // probe materials/geometries until ModelAssetManager.dispose() so any concurrent
      // renderer.compileAsync(scene, camera) never polls a disposed material's currentProgram.
      const cleanup = (): void => {
        scene.remove(warmupGroup);
      };

      scene.add(warmupGroup);
      try {
        const r = renderer as THREE.WebGLRenderer & {
          compileAsync?: (s: THREE.Scene, c: THREE.Camera) => Promise<unknown>;
        };
        if (typeof r.compileAsync === 'function') {
          void r.compileAsync(scene, camera).catch(() => {}).finally(cleanup);
        } else {
          try {
            r.compile(scene, camera);
          } finally {
            cleanup();
          }
        }
      } catch {
        cleanup();
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run);
    } else {
      run();
    }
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

  /** Never remove the visible model while the other resolution is decoding. */
  public oxygenVariant(level: 1 | 2 | 3, closeup: boolean, kit: MaterialKit): THREE.Group | undefined {
    if (this.disposed) return;
    const key = `${closeup ? 'detail:' : ''}puffer_oxygen:lv${level}`;
    const template = this.templateCache.get(key);
    if (template) return template.clone(true);
    if (!this.inFlight.has(key) && Date.now() >= (this.detailRetryAfter.get(key) ?? 0)) {
      this.detailRetryAfter.set(key, Date.now() + 30000);
      void this.tryLoadGlb(key,kit);
    }
    return;
  }

  public async tryLoadGlb(assetKey: string, kit: MaterialKit): Promise<THREE.Group | null> {
    if (this.disposed) return null;
    const cached = this.templateCache.get(assetKey);
    if (cached) return cached;

    const existingFlight = this.inFlight.get(assetKey);
    if (existingFlight) return existingFlight;

    const promise = (async () => {
      // The HD mesh is identical at every stage. Reuse the prewarmed copy,
      // but still look up the correct legacy stage if the HD file is unavailable.
      if (assetKey.startsWith('camp_core:stage') && assetKey !== 'camp_core:stage1') {
        const shell = await this.tryLoadGlb('camp_core:stage1', kit);
        if (this.disposed) return null;
        if (shell?.userData.lodge === 'shell') {
          this.templateCache.set(assetKey, shell);
          this.inFlight.delete(assetKey);
          return shell;
        }
      }
      const isAttack = assetKey.startsWith('attack:');
      const isEntity = assetKey.startsWith('entity:');
      const manifest = isAttack
        ? await this.getAttackManifest()
        : isEntity
          ? await this.getEntityManifest()
          : await this.getManifest();
      if (this.disposed) return null;
      const detail = assetKey.startsWith('detail:puffer_oxygen:');
      const relPath = assetKey === 'lodge:room' || assetKey === 'lodge:items'
        ? assetKey : assetKey.startsWith('pond:') ? `pond/${assetKey.slice(5)}.glb` : manifest[detail ? assetKey.slice(7) : assetKey];
      if (!relPath) return null;
      const folder = detail ? 'assets/detail/' : isAttack
        ? 'assets/models/attacks/'
        : isEntity
          ? 'assets/models/entities/'
          : 'assets/models/';
      const url =
        relPath.startsWith('http') || relPath.startsWith('/')
          ? relPath
          : `${this.baseUrl}${folder}${relPath}`;
      let acquired = false;
      try {
        await this.acquireLoadSlot();
        acquired = true;
        if (this.disposed) return null;
        const version = assetVersionQuery(assetKey);
        // Keep the old staged GLB as a fallback when an older offline cache has no lodge.
        const lodgePart = assetKey === 'camp_core:stage1' ? 'shell' :
          assetKey === 'lodge:room' ? 'room' : assetKey === 'lodge:items' ? 'items' : null;
        const gltf = lodgePart
          ? await this.loader.loadAsync(this.baseUrl + 'assets/lodge/' + lodgePart + '-v1.glb')
              .catch(error => {
                if (lodgePart === 'shell') return this.loader.loadAsync(url);
                throw error;
              })
          : await this.loader.loadAsync(url + version);
        const root = gltf.scene;
        if (this.disposed) {
          this.disposeGroupFully(root, kit);
          return null;
        }
        if (lodgePart && (lodgePart !== 'shell' || root.getObjectByName('FrontDoor'))) {
          root.userData.isGlbAsset = true;
          root.userData.lodge = lodgePart;
          root.traverse(node => {
            if (!(node instanceof THREE.Mesh)) return;
            node.geometry.userData.sharedGeo = true;
            const mat = node.material as THREE.MeshStandardMaterial;
            if (!this.ownedMaterials.has(mat)) {
              finishLodgeMaterial(mat, this.lodgeTextures);
              mat.userData.sharedMat = true;
              this.ownedMaterials.add(mat);
              if (mat.map) this.ownedTextures.add(mat.map);
            }
            node.castShadow = mat.name !== 'light';
            node.receiveShadow = true;
          });
        } else {
          this.adaptToCelShaded(root, kit, assetKey);
        }
        this.templateCache.set(assetKey, root);
        return root;
      } catch {
        return null;
      } finally {
        if (acquired) this.releaseLoadSlot();
        this.inFlight.delete(assetKey);
      }
    })();

    this.inFlight.set(assetKey, promise);
    return promise;
  }

  // The marine assets are already indexed and batched offline. Keeping their original
  // colour attributes preserves the baked occlusion, and avoids a second outline mesh.
  private prepareMarineModel(root: THREE.Group): void {
    this.surfaceNoise ??= makeSurfaceTexture();
    const noise = this.surfaceNoise;
    this.ownedTextures.add(noise);
    root.traverse((obj) => {
      if (obj.name === 'throwArm') {
        obj.userData.cocked = TURRET_ARM_COCKED;
        obj.userData.release = TURRET_ARM_RELEASE;
        obj.rotation.x = TURRET_ARM_COCKED;
      }
      if (obj.name === 'jaw') obj.userData.baseRx = obj.rotation.x;
      if (!(obj instanceof THREE.Mesh)) return;
      obj.geometry.userData.sharedGeo = true;
      obj.castShadow = !obj.material.transparent && (obj.name.endsWith('_static_atlas') || obj.name === 'fittings' || /^(crane|boom)(_metal)?$/.test(obj.name) ||
        // The steel puffer of the workshop is the largest shape on its bench.
        (root.userData.benchRevision === 1 && /^pulse(_metal)?$/.test(obj.name)));
      obj.receiveShadow = obj.castShadow;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of materials) {
        if (mat.name === 'mat_beam') {
          this.ownedMaterials.add(mat);
          finishBeam(obj);
          continue;
        }
        if (this.ownedMaterials.has(mat)) continue;
        mat.userData.sharedMat = true;
        this.ownedMaterials.add(mat);
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        if (mat.map) {
          mat.map.anisotropy = 2;
          this.ownedTextures.add(mat.map);
        }
          const eel = root.userData.eelRevision === 1;
          if (mat.name === 'mat_water_pond') {
            finishPondWater(mat);
            continue;
          }
          const sea = [root.userData.netRevision, root.userData.farmRevision, root.userData.beaconRevision, root.userData.benchRevision, root.userData.lampRevision, root.userData.ecologyRevision].includes(1);
          if (eel && mat.name === 'Eel_skin') {
            finishEelSkin(mat);
            continue;
          }
          if (root.userData.oxygenRevision === 2 || ((eel || sea) && !mat.name.startsWith('mat_glow_'))) {
            // Both sea machines share one enamel, copper and clear glass, so one set of shaders.
            finishOxygenMaterial(mat);
            if ((eel || sea) && mat.transparent) obj.renderOrder = 2;
            if (obj.name === 'bellGlass') obj.renderOrder = 2;
            continue;
          }
          if (mat.name.startsWith('mat_glow_') || mat.name.startsWith('mat_port_')) {
          mat.emissive.copy(mat.color);
          mat.emissiveIntensity = 0.64;
          mat.roughness = 0.39;
          continue;
        }
        const glass = mat.name.startsWith('mat_glass_');
        if (glass) {
          mat.side = THREE.FrontSide;
          mat.depthWrite = false;
          mat.transparent = true;
        }
        finishSurface(mat, noise, glass ? 'glass' : 'hull');
      }
    });
  }

  private preparePondFish(root: THREE.Group, kind: PondModel): void {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.geometry.userData.sharedGeo = true;
      obj.castShadow = obj.receiveShadow = false;
      const mat = obj.material as THREE.MeshStandardMaterial;
      if (this.ownedMaterials.has(mat)) return;
      mat.userData.sharedMat = true;
      this.ownedMaterials.add(mat);
      finishPondFish(mat, kind);
    });
  }

  // Marine entity GLBs (boats, pirates, avatars, sharks, fish, NPCs, captives, props) reuse
  // the exact same finishSurface shader patch as the 74 marine buildings (zero extra shader
  // compiles) while disabling shadows on every mesh because entities move every frame.
  private prepareEntityModel(root: THREE.Group, kit: MaterialKit, assetKey?: string): void {
    if (isHeroTemplate(root)) {
      // The skinned protagonist is cel shaded: hull grain and rust do not belong on skin.
      const owned = prepareHeroTemplate(root, kit);
      for (const mat of owned.materials) this.ownedMaterials.add(mat);
      for (const tex of owned.textures) this.ownedTextures.add(tex);
      return;
    }
    const swim = getFishSwimStyle(assetKey);
    this.surfaceNoise ??= makeSurfaceTexture();
    const noise = this.surfaceNoise;
    this.ownedTextures.add(noise);
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.geometry.userData.sharedGeo = true;
      obj.castShadow = false;
      obj.receiveShadow = false;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of materials) {
        if (this.ownedMaterials.has(mat)) continue;
        mat.userData.sharedMat = true;
        this.ownedMaterials.add(mat);
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        if (mat.map) {
          mat.map.anisotropy = 2;
          this.ownedTextures.add(mat.map);
        }
        if (mat.name.startsWith('mat_glow_') || mat.name.startsWith('mat_port_')) {
          mat.emissive.copy(mat.color);
          mat.emissiveIntensity = 0.64;
          mat.roughness = 0.39;
          if (swim) addSwim(mat, swim);
          continue;
        }
        const glass = mat.name.startsWith('mat_glass_');
        if (glass) {
          mat.side = THREE.FrontSide;
          mat.depthWrite = false;
          mat.transparent = true;
        }
        finishSurface(mat, noise, glass ? 'glass' : mat.name.startsWith('mat_skin_') ? 'skin' : 'hull');
        if (swim) addSwim(mat, swim);
      }
    });
  }

  public adaptToCelShaded(root: THREE.Group, kit: MaterialKit, assetKey?: string): void {
    root.userData.isGlbAsset = true;
    if (root.userData.marineRevision === 1) {
      this.prepareMarineModel(root);
      if (assetKey?.startsWith('fishing_net:') && root.userData.netRevision !== 1) addShoreNet(root);
      return;
    }
    if (assetKey?.startsWith('pond:')) {
      this.preparePondFish(root, assetKey.slice(5) as PondModel);
      return;
    }
    if (root.userData.entityRevision === 1 || assetKey?.startsWith('entity:')) {
      this.prepareEntityModel(root, kit, assetKey);
      return;
    }
    const outlineThickness = assetKey?.startsWith('camp_core')
      ? OUTLINE_THICKNESS_CAMP
      : OUTLINE_THICKNESS_DEFAULT;

    const kitTextureSet = new Set<THREE.Texture>(kit.textures);
    kitTextureSet.add(kit.toonGradient);
    const kitMaterialSet = new Set<THREE.Material>();
    for (const val of Object.values(kit)) {
      if (val instanceof THREE.Material) kitMaterialSet.add(val);
    }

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
      const key = `${kit.toonGradient.uuid}|${role}|${finalColor.getHexString()}|${map?.uuid ?? ''}|${transparent ? opacity.toFixed(3) : '1'}|${srcEmissive.getHexString()}|${srcEmissiveIntensity.toFixed(2)}`;
      const cachedMat = this.sharedAdaptedMats.get(key);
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
      this.sharedAdaptedMats.set(key, adapted);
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
      if (getNearestAnimatedAncestor(obj, root) !== null) {
        animMeshes.push(obj);
      } else {
        staticMeshes.push(obj);
      }
    });

    const structureOutlineMat = getSharedStructureOutlineMat(kit);
    const vertexBasic = getSharedVertexBasicMat(kit);
    vertexBasic.userData.noOutline = true;

    interface BatchBucketEntry {
      geo: THREE.BufferGeometry;
      relMatrix: THREE.Matrix4;
      color: THREE.Color | null;
    }

    const collectAndBatchInto = (
      targetRoot: THREE.Object3D,
      meshesToBatch: THREE.Mesh[],
      replacedGeos: Set<THREE.BufferGeometry>,
      keptGeos: Set<THREE.BufferGeometry>,
      stopAtAnimatedChildren: boolean
    ): void => {
      if (meshesToBatch.length === 0) return;
      targetRoot.updateMatrixWorld(true);
      const invTarget = targetRoot.matrixWorld.clone().invert();
      const buckets = new Map<
        THREE.Material,
        { entries: BatchBucketEntry[]; needsVertexColor: boolean }
      >();
      const partOutlines: THREE.BufferGeometry[] = [];

      for (const mesh of meshesToBatch) {
        const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const adaptedMat = adaptMaterial(srcMat, mesh);
        const geo = mesh.geometry;
        mesh.parent?.remove(mesh);
        if (!geo) continue;
        const pos = geo.getAttribute('position');
        if (!pos || pos.count === 0) continue;

        if (!isSharedGeometry(geo)) replacedGeos.add(geo);
        const relMatrix = new THREE.Matrix4().multiplyMatrices(invTarget, mesh.matrixWorld);
        if (!mesh.userData.noOutline) {
          const outlineGeo = buildPositionOnlyOutline(geo, outlineThickness, relMatrix);
          if (outlineGeo) partOutlines.push(outlineGeo);
        }

        let bucketMat: THREE.Material = adaptedMat;
        let bakeColor: THREE.Color | null = null;
        if (
          adaptedMat instanceof THREE.MeshBasicMaterial &&
          !adaptedMat.map &&
          !adaptedMat.transparent &&
          adaptedMat.side === THREE.FrontSide
        ) {
          bucketMat = vertexBasic;
          bakeColor = adaptedMat.color;
        }

        let bucket = buckets.get(bucketMat);
        if (!bucket) {
          bucket = { entries: [], needsVertexColor: false };
          buckets.set(bucketMat, bucket);
        }
        if (bakeColor) bucket.needsVertexColor = true;
        bucket.entries.push({ geo, relMatrix, color: bakeColor });
      }

      const pruneEmpty = (node: THREE.Object3D): void => {
        for (const child of [...node.children]) {
          if (stopAtAnimatedChildren && ANIMATED_PART_NAMES.has(child.name)) continue;
          pruneEmpty(child);
          if (
            child !== targetRoot &&
            !(child instanceof THREE.Mesh) &&
            child.children.length === 0 &&
            !ANIMATED_PART_NAMES.has(child.name)
          ) {
            node.remove(child);
          }
        }
      };
      pruneEmpty(targetRoot);

      for (const [mat, bucket] of buckets) {
        if (bucket.entries.length === 1 && !bucket.needsVertexColor) {
          const entry = bucket.entries[0];
          const prepared = prepareSingleStaticGeometry(entry.geo, entry.relMatrix);
          prepared.userData.sharedGeo = true;
          keptGeos.add(prepared);
          const mesh = new THREE.Mesh(prepared, mat);
          mesh.userData.hasMergedOutline = true;
          if (mat.userData?.noOutline) mesh.userData.noOutline = true;
          targetRoot.add(mesh);
        } else {
          const geos = bucket.entries.map((entry) => {
            const normalized = normalizeGeometryForMerge(entry.geo, entry.relMatrix);
            if (bucket.needsVertexColor) {
              bakeVertexColor(normalized, entry.color ?? new THREE.Color(0xffffff));
            }
            return normalized;
          });
          const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
          if (merged) {
            merged.userData.sharedGeo = true;
            keptGeos.add(merged);
            const mesh = new THREE.Mesh(merged, mat);
            mesh.userData.hasMergedOutline = true;
            if (mat.userData?.noOutline) mesh.userData.noOutline = true;
            targetRoot.add(mesh);
            releaseMergeInputs(geos, merged);
          } else {
            for (const g of geos) {
              g.userData.sharedGeo = true;
              keptGeos.add(g);
              const mesh = new THREE.Mesh(g, mat);
              mesh.userData.hasMergedOutline = true;
              if (mat.userData?.noOutline) mesh.userData.noOutline = true;
              targetRoot.add(mesh);
            }
          }
        }
      }

      if (partOutlines.length > 0) {
        let mergedInk: THREE.BufferGeometry | null;
        if (partOutlines.length === 1) {
          mergedInk = partOutlines[0];
        } else {
          const nonIndexed = partOutlines.map((part) => {
            if (!part.index) return part;
            const ni = ownGeometry(part.toNonIndexed());
            part.dispose();
            return ni;
          });
          mergedInk = mergeGeometries(nonIndexed, false);
          releaseMergeInputs(nonIndexed, mergedInk);
        }
        if (mergedInk) {
          mergedInk.userData.sharedGeo = true;
          keptGeos.add(mergedInk);
          const inkMesh = new THREE.Mesh(mergedInk, structureOutlineMat);
          inkMesh.userData.isOutline = true;
          inkMesh.userData.sharedMat = true;
          targetRoot.add(inkMesh);
        }
      }
    };

    // 2. Batch meshes inside each animated sub-part while preserving animated pivots and nested animated children.
    const keptAnimGeos = new Set<THREE.BufferGeometry>();
    const replacedAnimGeos = new Set<THREE.BufferGeometry>();
    const animGroups = new Map<THREE.Object3D, THREE.Mesh[]>();
    for (const mesh of animMeshes) {
      const animRoot = getNearestAnimatedAncestor(mesh, root);
      if (!animRoot) continue;
      let list = animGroups.get(animRoot);
      if (!list) {
        list = [];
        animGroups.set(animRoot, list);
      }
      list.push(mesh);
    }

    for (const [animRoot, meshes] of animGroups) {
      if (animRoot instanceof THREE.Mesh) {
        const srcMat = Array.isArray(animRoot.material) ? animRoot.material[0] : animRoot.material;
        animRoot.material = adaptMaterial(srcMat, animRoot);
        if (animRoot.geometry) {
          ensureFloat32Attribute(animRoot.geometry, 'position');
          ensureFloat32Attribute(animRoot.geometry, 'uv');
          if (!animRoot.geometry.getAttribute('normal')) {
            animRoot.geometry.computeVertexNormals();
          } else {
            ensureFloat32Attribute(animRoot.geometry, 'normal');
          }
          animRoot.geometry.userData.sharedGeo = true;
          keptAnimGeos.add(animRoot.geometry);
          if (!animRoot.userData.noOutline) {
            const hasOutline = animRoot.children.some((c) => c instanceof THREE.Mesh && c.userData?.isOutline);
            if (!hasOutline) {
              const expanded = expandNormals(animRoot.geometry, outlineThickness);
              expanded.userData.sharedGeo = true;
              keptAnimGeos.add(expanded);
              const outline = new THREE.Mesh(expanded, structureOutlineMat);
              outline.userData.isOutline = true;
              outline.userData.sharedMat = true;
              animRoot.add(outline);
            }
          }
        }
        const childMeshes = meshes.filter((m) => m !== animRoot);
        if (childMeshes.length > 0) {
          collectAndBatchInto(animRoot, childMeshes, replacedAnimGeos, keptAnimGeos, true);
        }
      } else {
        collectAndBatchInto(animRoot, meshes, replacedAnimGeos, keptAnimGeos, true);
      }
    }

    for (const g of replacedAnimGeos) {
      if (!keptAnimGeos.has(g)) g.dispose();
    }

    // 3. Batch and outline static meshes into compact draw calls while preserving indexed single meshes.
    if (staticMeshes.length > 0) {
      const replacedStaticGeos = new Set<THREE.BufferGeometry>();
      collectAndBatchInto(root, staticMeshes, replacedStaticGeos, keptAnimGeos, false);
      for (const g of replacedStaticGeos) {
        if (!keptAnimGeos.has(g)) g.dispose();
      }
    }

    for (const srcMat of disposableSourceMats) {
      srcMat.dispose();
    }

    // Dynamic attack models never cast/receive static shadows (avoids shader recompilation).
    if (assetKey?.startsWith('attack:')) {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
        }
      });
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
    if (activeModelManager === this) {
      activeModelManager = null;
    }
    const geosToDispose = new Set<THREE.BufferGeometry>();
    for (const root of this.templateCache.values()) {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry) {
          geosToDispose.add(obj.geometry);
        }
      });
    }
    for (const g of geosToDispose) g.dispose();
    for (const g of this.warmupGeos) g.dispose();
    this.warmupGeos.length = 0;
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.internalPrewarmKit?.dispose();
    this.internalPrewarmKit = null;
    this.prewarmKit = null;

    this.templateCache.clear();
    this.inFlight.clear();
    this.sharedAdaptedMats.clear();
    this.ownedMaterials.clear();
    this.ownedTextures.clear();
    this.lodgeTextures.clear();
    this.loadQueue.length = 0;
    this.manifestPromise = null;
    this.attackManifestPromise = null;
    this.entityManifestPromise = null;
    this.dracoLoader?.dispose();
    this.dracoLoader = null;
  }
}
