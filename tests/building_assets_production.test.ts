import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createShelterBuildingModel, disposeShelterBuildingPrototypes } from '../src/client/render/buildingModels.ts';
import { disposeObject3D, isSharedGeometry } from '../src/client/render/geometryOwnership.ts';
import {
  ModelAssetManager,
  attachFishFarmSpeciesVisuals,
  getBuildingAssetKey,
  getWallAssetKey
} from '../src/client/render/modelLoader.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import {
  setWallGhost,
  syncShelterScene,
  syncWalls,
  type ShelterRendererHost
} from '../src/client/render/shelterRenderer.ts';
import { SnapshotInterpolator } from '../src/client/net/interpolator.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { TURRET_ARM_COCKED, TURRET_ARM_RELEASE } from '../src/client/render/turretThrow.ts';
import { createRaftWallModel, disposeRaftWallPrototypes } from '../src/client/render/wallModels.ts';
import { getBuildingCollisionBox } from '../src/shared/config/buildingCollision.ts';
import { BUILDINGS, BUILDING_ORDER, RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import { FISH_CATALOG, FISH_SPECIES_ORDER } from '../src/shared/config/fishCatalog.ts';
import { WALL_COLLISION, WALL_ORDER } from '../src/shared/config/walls.ts';
import type { AuthoritativeWorldSnapshot, BuildingKind, FishSpeciesId, WallKind } from '../src/shared/types.ts';
import { HitFlashMaterials, HitReactState } from '../src/client/render/hitReact.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODELS_DIR = path.join(ROOT_DIR, 'public', 'assets', 'models');
const MUJOCO_DIR = path.join(ROOT_DIR, 'assets', 'mujoco');
const MANIFEST_PATH = path.join(MODELS_DIR, 'manifest.json');

interface CanonicalAssetVariant {
  assetKey: string;
  assetId: string;
  category: 'building' | 'wall';
  kind: BuildingKind | WallKind;
  level: 1 | 2 | 3;
  campStage?: 1 | 2 | 3 | 4 | 5;
  worker?: boolean;
}

function buildCanonicalVariants(): CanonicalAssetVariant[] {
  const out: CanonicalAssetVariant[] = [];
  for (const kind of BUILDING_ORDER) {
    if (kind === 'camp_core') {
      for (const stage of [1, 2, 3, 4, 5] as const) {
        const level = Math.min(3, stage) as 1 | 2 | 3;
        out.push({
          assetKey: getBuildingAssetKey(kind, level, { campStage: stage }),
          assetId: `camp_core_lv${stage}`,
          category: 'building',
          kind,
          level,
          campStage: stage
        });
      }
      continue;
    }
    if (kind === 'pedal_generator') {
      for (const level of [1, 2, 3] as const) {
        out.push({
          assetKey: getBuildingAssetKey(kind, level, { worker: false }),
          assetId: `pedal_generator_lv${level}`,
          category: 'building',
          kind,
          level,
          worker: false
        });
        out.push({
          assetKey: getBuildingAssetKey(kind, level, { worker: true }),
          assetId: `pedal_generator_lv${level}_worker`,
          category: 'building',
          kind,
          level,
          worker: true
        });
      }
      continue;
    }
    for (const level of [1, 2, 3] as const) {
      if (level > (BUILDINGS[kind].maxLevel ?? 3)) break;
      out.push({
        assetKey: getBuildingAssetKey(kind, level),
        assetId: `${kind}_lv${level}`,
        category: 'building',
        kind,
        level
      });
    }
  }
  for (const kind of WALL_ORDER) {
    for (const level of [1, 2, 3] as const) {
      out.push({
        assetKey: getWallAssetKey(kind, level),
        assetId: `${kind}_lv${level}`,
        category: 'wall',
        kind,
        level
      });
    }
  }
  return out;
}

const CANONICAL = buildCanonicalVariants();

function expectedAnimatedParts(v: CanonicalAssetVariant): {
  required: string[];
  forbidden?: string[];
} {
  if (v.category === 'wall') return { required: [] };
  switch (v.kind as BuildingKind) {
    case 'water_purifier':
    case 'sea_purifier':
      return { required: ['spinner', 'pulse'] };
    case 'eel_generator':
    case 'respawn_beacon':
      return { required: ['pulse', 'arc'] };
    case 'crop_planter':
      return { required: ['sway'] };
    case 'storage_chest':
    case 'gear_bench':
    case 'puffer_oxygen':
      return { required: ['pulse'] };
    case 'defense_turret':
      if (v.level === 1) {
        return { required: ['throwArm', 'throwStone'], forbidden: ['turbine', 'arc'] };
      }
      if (v.level === 2) {
        return { required: ['turbine', 'spinner'], forbidden: ['throwArm', 'arc'] };
      }
      return { required: ['arc', 'pulse'], forbidden: ['throwArm', 'turbine'] };
    case 'pedal_generator':
      return v.worker
        ? { required: ['pedalWheel', 'pedalWheelR', 'rider'] }
        : { required: ['pedalWheel', 'pedalWheelR'], forbidden: ['rider'] };
    case 'lightning_rod':
      return { required: ['arc'] };
    case 'wok_radar':
      return { required: ['radar'] };
    case 'camp_core':
      return v.campStage === 5
        ? { required: ['pulse', 'sway', 'arc', 'radar', 'turbine'] }
        : { required: ['pulse', 'sway'] };
    case 'jellyfish_lamp':
      return { required: ['swing', 'vessel', 'tassel', 'bell', 'fringe', 'bubbles', 'halo', 'pool'], forbidden: ['arc', 'pulse'] };
    case 'fish_farm':
      // .glb omits baked fish; runtime attachFishFarmSpeciesVisuals adds `swim`.
      return { required: [], forbidden: ['swim'] };
    default:
      return { required: [] };
  }
}

interface GltfNode {
  name?: string;
  children?: number[];
  mesh?: number;
  matrix?: number[];
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
}

interface GltfJson {
  asset?: { version?: string };
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  nodes?: GltfNode[];
  meshes?: Array<{
    primitives: Array<{
      attributes?: Record<string, number>;
      indices?: number;
      extensions?: Record<string, unknown>;
    }>;
  }>;
  images?: Array<{
    mimeType?: string;
    bufferView?: number;
  }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType?: number;
    normalized?: boolean;
    type?: string;
    count: number;
    min?: number[];
    max?: number[];
  }>;
  bufferViews?: Array<{
    byteOffset?: number;
    byteLength?: number;
    byteStride?: number;
  }>;
  materials?: Array<{
    name?: string;
    normalTexture?: unknown;
    occlusionTexture?: unknown;
    emissiveTexture?: unknown;
    pbrMetallicRoughness?: { metallicRoughnessTexture?: unknown };
  }>;
}

function parseGlbChunks(glbPath: string): { gltf: GltfJson; bin: Buffer } {
  const buf = fs.readFileSync(glbPath);
  expect(buf.byteLength, `${glbPath} too short for GLB header`).toBeGreaterThanOrEqual(28);
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const totalLen = buf.readUInt32LE(8);
  expect(magic, `${glbPath} invalid GLB magic`).toBe(0x46546c67);
  expect(version, `${glbPath} invalid glTF version`).toBe(2);
  expect(totalLen, `${glbPath} truncated GLB`).toBeLessThanOrEqual(buf.byteLength);

  const chunk0Len = buf.readUInt32LE(12);
  const chunk0Type = buf.readUInt32LE(16);
  expect(chunk0Type, `${glbPath} chunk 0 must be JSON`).toBe(0x4e4f534a);
  expect(20 + chunk0Len, `${glbPath} JSON chunk out of bounds`).toBeLessThanOrEqual(buf.byteLength);

  const jsonStr = buf.subarray(20, 20 + chunk0Len).toString('utf8').replace(/\0+$/, '');
  const gltf = JSON.parse(jsonStr) as GltfJson;
  expect(gltf.asset?.version?.startsWith('2'), `${glbPath} glTF asset.version must be 2.x`).toBe(true);

  let bin = Buffer.alloc(0);
  const binOff = 20 + chunk0Len;
  if (binOff + 8 <= buf.byteLength) {
    const chunk1Len = buf.readUInt32LE(binOff);
    const chunk1Type = buf.readUInt32LE(binOff + 4);
    if (chunk1Type === 0x004e4942) {
      bin = buf.subarray(binOff + 8, binOff + 8 + chunk1Len);
    }
  }
  return { gltf, bin };
}

function parseGlbJsonChunk(glbPath: string): GltfJson {
  return parseGlbChunks(glbPath).gltf;
}

/** @param overWater nodes that reach past the raft edge by design; their subtree is left out of the box */
function computeGltfWorldBounds(gltf: GltfJson, overWater: readonly string[] = [], craneYaw = 0): {
  box: THREE.Box3;
  size: THREE.Vector3;
  tris: number;
} {
  const nodes = gltf.nodes ?? [];
  const objs = nodes.map((n) => {
    const o = new THREE.Object3D();
    o.name = n.name ?? '';
    if (n.matrix) {
      o.applyMatrix4(new THREE.Matrix4().fromArray(n.matrix));
    } else {
      if (n.translation) o.position.fromArray(n.translation);
      if (n.rotation) o.quaternion.fromArray(n.rotation);
      if (n.scale) o.scale.fromArray(n.scale);
    }
    return o;
  });

  const root = new THREE.Group();
  const hasParent = new Set<number>();
  nodes.forEach((n, idx) => {
    for (const c of n.children ?? []) {
      objs[idx].add(objs[c]);
      hasParent.add(c);
    }
  });
  nodes.forEach((_, idx) => {
    if (!hasParent.has(idx)) root.add(objs[idx]);
  });
  const crane = root.getObjectByName('crane');
  if (crane && craneYaw) crane.rotation.y = craneYaw;
  root.updateMatrixWorld(true);
  const outside = (o: THREE.Object3D | null): boolean => !!o && (overWater.includes(o.name) || outside(o.parent));

  const box = new THREE.Box3();
  let tris = 0;
  nodes.forEach((n, idx) => {
    if (n.mesh === undefined) return;
    const mesh = gltf.meshes?.[n.mesh];
    if (!mesh) return;
    for (const prim of mesh.primitives) {
      const posIdx = prim.attributes?.POSITION;
      if (posIdx === undefined) continue;
      const acc = gltf.accessors?.[posIdx];
      if (acc?.min && acc?.max && !outside(objs[idx])) {
        const localBox = new THREE.Box3(
          new THREE.Vector3(acc.min[0], acc.min[1], acc.min[2]),
          new THREE.Vector3(acc.max[0], acc.max[1], acc.max[2])
        );
        localBox.applyMatrix4(objs[idx].matrixWorld);
        box.union(localBox);
      }
      if (prim.indices !== undefined) {
        tris += (gltf.accessors?.[prim.indices]?.count ?? 0) / 3;
      } else if (acc) {
        tris += acc.count / 3;
      }
    }
  });

  const size = new THREE.Vector3();
  box.getSize(size);
  return { box, size, tris };
}

function recursiveDirBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += recursiveDirBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function makeMockKit(): MaterialKit {
  const toonGradient = new THREE.DataTexture(new Uint8Array([92, 165, 224, 255]), 4, 1, THREE.RedFormat);
  const makeToon = (color: number) => {
    const m = new THREE.MeshToonMaterial({ color, gradientMap: toonGradient });
    m.userData.sharedMat = true;
    return m;
  };
  const makeBasic = (color: number, side: THREE.Side = THREE.FrontSide) => {
    const m = new THREE.MeshBasicMaterial({ color, side });
    m.userData.sharedMat = true;
    return m;
  };
  return {
    textures: [],
    toonGradient,
    outlineMat: makeBasic(0x111827, THREE.BackSide),
    woodDeck: makeToon(0xc29563),
    woodTrim: makeToon(0x9a6d3f),
    rustIron: makeToon(0xb45309),
    steel: makeToon(0xcbd5e1),
    darkSteel: makeToon(0x475569),
    hullRed: makeToon(0xef4444),
    ceramicWhite: makeToon(0xf1f5f9),
    brassGold: makeToon(0xf59e0b),
    copper: makeToon(0xd97706),
    hazard: makeToon(0xfacc15),
    glassCyan: makeToon(0x67e8f9),
    glowCyan: makeBasic(0x22d3ee),
    glowYellow: makeBasic(0xfde047),
    barrelBlue: makeToon(0x3b82f6),
    barrelYellow: makeToon(0xeab308),
    ropeTan: makeToon(0xd6b88d),
    seabed: makeToon(0x475569),
    pirateHull: makeToon(0x3f2e24),
    portRed: makeBasic(0xef4444),
    portBlue: makeBasic(0x38bdf8),
    portYellow: makeBasic(0xfacc15),
    dispose: () => {
      toonGradient.dispose();
    }
  };
}

function collectKitMaterialSet(kit: MaterialKit): Set<THREE.Material> {
  const out = new Set<THREE.Material>();
  for (const val of Object.values(kit)) {
    if (val instanceof THREE.Material) out.add(val);
  }
  return out;
}

function recordDisposals<T>(fn: () => T): {
  result: T;
  disposedGeos: THREE.BufferGeometry[];
  disposedMats: THREE.Material[];
} {
  const disposedGeos: THREE.BufferGeometry[] = [];
  const disposedMats: THREE.Material[] = [];
  const origGeoDispose = THREE.BufferGeometry.prototype.dispose;
  const origMatDispose = THREE.Material.prototype.dispose;
  THREE.BufferGeometry.prototype.dispose = function patchedGeoDispose(this: THREE.BufferGeometry) {
    disposedGeos.push(this);
    return origGeoDispose.call(this);
  };
  THREE.Material.prototype.dispose = function patchedMatDispose(this: THREE.Material) {
    disposedMats.push(this);
    return origMatDispose.call(this);
  };
  try {
    return { result: fn(), disposedGeos, disposedMats };
  } finally {
    THREE.BufferGeometry.prototype.dispose = origGeoDispose;
    THREE.Material.prototype.dispose = origMatDispose;
  }
}

describe('Building & Wall Production Assets (93-variant contract)', () => {
  it('computes exactly 93 canonical variants from BUILDING_ORDER and WALL_ORDER', () => {
    expect(BUILDING_ORDER).toHaveLength(25);
    expect(WALL_ORDER).toHaveLength(5);
    expect(CANONICAL).toHaveLength(93);
    expect(new Set(CANONICAL.map((v) => v.assetKey)).size).toBe(93);
  });

  it('maps all 93 canonical keys in public/assets/models/manifest.json to valid .glb binaries', () => {
    expect(fs.existsSync(MANIFEST_PATH), 'manifest.json must exist').toBe(true);
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      models?: Record<string, string>;
    };
    const models = manifest.models ?? {};

    for (const v of CANONICAL) {
      const rel = models[v.assetKey];
      expect(rel, `manifest missing key ${v.assetKey}`).toBeTruthy();
      const glbPath = path.resolve(MODELS_DIR, rel);
      expect(fs.existsSync(glbPath), `missing .glb file for ${v.assetKey}: ${glbPath}`).toBe(true);

      const gltf = parseGlbJsonChunk(glbPath);
      const nodes = gltf.nodes ?? [];
      const nodeNames = new Set(nodes.map((n) => n.name).filter((x): x is string => Boolean(x)));

      // Verify required & forbidden animated sub-part nodes
      const spec = expectedAnimatedParts(v);
      for (const req of spec.required) {
        expect(nodeNames.has(req), `${v.assetKey} (${rel}) missing animated node "${req}"`).toBe(true);
      }
      for (const forb of spec.forbidden ?? []) {
        expect(nodeNames.has(forb), `${v.assetKey} (${rel}) must NOT contain "${forb}"`).toBe(false);
      }

      if (v.kind === 'defense_turret' && v.level === 1) {
        const armIdx = nodes.findIndex((n) => n.name === 'throwArm');
        const stoneIdx = nodes.findIndex((n) => n.name === 'throwStone');
        expect(armIdx).toBeGreaterThanOrEqual(0);
        expect(stoneIdx).toBeGreaterThanOrEqual(0);
        expect(nodes[armIdx].children ?? []).toContain(stoneIdx);
        // Check cocked quaternion (~ -1.8 rad around X)
        const armRot = nodes[armIdx].rotation;
        expect(armRot, 'throwArm must have initial cocked rotation').toBeDefined();
        const euler = new THREE.Euler().setFromQuaternion(
          new THREE.Quaternion(armRot![0], armRot![1], armRot![2], armRot![3])
        );
        expect(euler.x).toBeCloseTo(TURRET_ARM_COCKED, 2);
      }

      // Verify bounding box X/Z extents stay within tile/collision bounds
      // Only the boom with its trolley, rope and net may hang over the sea, above the walkway.
      const overWater = v.kind === 'fishing_net' ? ['boom', 'trolley', 'ropeRun', 'bait'] : [];
      // The oyster rack always faces open water: its beams and trays hang past the edge, never over deck.
      const pastEdge = v.kind === 'oyster_farm';
      // Two sheets of the lamp are light, not matter.
      const light = v.kind === 'jellyfish_lamp' ? ['halo', 'pool'] : [];
      const { box, size, tris } = computeGltfWorldBounds(gltf, [...overWater, ...light]);
      for (const yaw of overWater.length ? [Math.PI / 2, Math.PI, -Math.PI / 2] : []) {
        const turned = computeGltfWorldBounds(gltf, overWater, yaw).size;
        const footprint = getBuildingCollisionBox(v.kind as BuildingKind, v.level);
        expect(turned.x / 2, `${v.assetKey} halfX turned ${yaw}`).toBeLessThanOrEqual(footprint.halfX + 0.25);
        expect(turned.z / 2, `${v.assetKey} halfZ turned ${yaw}`).toBeLessThanOrEqual(footprint.halfZ + 0.25);
      }
      expect(tris, `${v.assetKey} tri count`).toBeGreaterThan(10);
      expect(
        tris,
        `${v.assetKey} looks like an undecimated export`
      ).toBeLessThanOrEqual(60_000);

      const halfX = size.x / 2;
      const halfZ = size.z / 2;
      if (v.kind === 'camp_core') {
        expect(halfX, `${v.assetKey} halfX <= 2.65`).toBeLessThanOrEqual(2.65);
        expect(halfZ, `${v.assetKey} halfZ <= 2.65`).toBeLessThanOrEqual(2.65);
        expect(size.x, `${v.assetKey} size.x >= 4.5`).toBeGreaterThanOrEqual(4.5);
        expect(size.z, `${v.assetKey} size.z >= 4.5`).toBeGreaterThanOrEqual(4.5);
      } else if (v.category === 'building') {
        const colBox = getBuildingCollisionBox(v.kind as BuildingKind, v.level);
        expect(halfX, `${v.assetKey} halfX`).toBeLessThanOrEqual(colBox.halfX + 0.25);
        if (pastEdge) expect(-box.min.z, `${v.assetKey} back edge`).toBeLessThanOrEqual(colBox.halfZ + 0.25);
        else expect(halfZ, `${v.assetKey} halfZ`).toBeLessThanOrEqual(colBox.halfZ + 0.25);
        const tileHalf = RAFT_GRID_CONFIG.tileSizeMeters * 0.5;
        expect(Math.max(Math.abs(box.min.x), Math.abs(box.max.x)), `${v.assetKey} stays inside tile X`).toBeLessThanOrEqual(tileHalf);
        expect(Math.max(Math.abs(box.min.z), pastEdge ? 0 : Math.abs(box.max.z)), `${v.assetKey} stays inside tile Z`).toBeLessThanOrEqual(tileHalf);
        if (pastEdge) expect(box.max.z, `${v.assetKey} reach over the sea`).toBeLessThanOrEqual(tileHalf + 0.7);
      } else {
        const wallCol = WALL_COLLISION[v.kind as WallKind];
        expect(halfX, `${v.assetKey} wall halfX`).toBeLessThanOrEqual(wallCol.halfX + 0.45);
        const maxHalfZ = v.kind === 'scrap_seawall' ? 1.55 : wallCol.halfZ + 0.55;
        expect(halfZ, `${v.assetKey} wall halfZ`).toBeLessThanOrEqual(maxHalfZ);
        if (wallCol.offset > 0) {
          expect(box.max.z, `${v.assetKey} wall maxZ`).toBeLessThanOrEqual(wallCol.offset + wallCol.halfZ + 0.55);
        }
      }
    }
  });

  it('keeps public/assets/models <= 16 MB and assets/mujoco <= 50 MB', () => {
    const glbBytes = recursiveDirBytes(MODELS_DIR);
    const mujocoBytes = recursiveDirBytes(MUJOCO_DIR);
    expect(glbBytes).toBeGreaterThan(0);
    expect(glbBytes, `public/assets/models = ${(glbBytes / (1024 * 1024)).toFixed(2)} MB`).toBeLessThanOrEqual(
      16 * 1024 * 1024
    );
    expect(mujocoBytes, `assets/mujoco = ${(mujocoBytes / (1024 * 1024)).toFixed(2)} MB`).toBeLessThanOrEqual(
      50 * 1024 * 1024
    );
  });

  it('builds synchronous fallback models for the variants drawn in code + fish_farm species with sharedGeo/sharedMat and collision bounds parity', () => {
    const kit = makeMockKit();
    const kitMats = collectKitMaterialSet(kit);
    try {
      const campHeights: number[] = [];

      for (const v of CANONICAL) {
        // These exist as GLBs only; until one has loaded the game shows its plain crate.
        if (['jellyfish_lamp', 'sponge_filter', 'crab_salvage', 'oyster_farm', 'otter_repair', 'snap_cannon', 'coral_wall'].includes(v.kind)) continue;
        const opts =
          v.kind === 'camp_core'
            ? { campStage: v.campStage }
            : v.kind === 'pedal_generator'
              ? { worker: v.worker }
              : undefined;

        const model =
          v.category === 'building'
            ? createShelterBuildingModel(kit, v.kind as BuildingKind, v.level, opts)
            : createRaftWallModel(kit, v.kind as WallKind, v.level);

        expect(model).toBeInstanceOf(THREE.Group);

        // Verify sharedGeo / sharedMat on every mesh
        let meshCount = 0;
        model.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          meshCount += 1;
          expect(isSharedGeometry(obj.geometry), `${v.assetKey} geometry must be sharedGeo`).toBe(true);
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            expect(
              kitMats.has(m) || m.userData?.sharedMat === true,
              `${v.assetKey} material must be kit or sharedMat`
            ).toBe(true);
          }
        });
        expect(meshCount, `${v.assetKey} meshCount`).toBeGreaterThan(0);

        if (v.kind === 'camp_core') {
          expect(meshCount).toBeGreaterThanOrEqual(5);
          expect(meshCount).toBeLessThanOrEqual(35);
        }

        // Verify expected animated sub-parts (fish_farm fallback already includes swim)
        const spec = expectedAnimatedParts(v);
        for (const req of spec.required) {
          expect(model.getObjectByName(req), `fallback ${v.assetKey} missing "${req}"`).toBeDefined();
        }
        if (v.kind !== 'fish_farm') {
          for (const forb of spec.forbidden ?? []) {
            expect(model.getObjectByName(forb), `fallback ${v.assetKey} must NOT contain "${forb}"`).toBeUndefined();
          }
        }
        if (v.kind === 'fish_farm') {
          const swims = model.children.filter((c) => c.name === 'swim');
          expect(swims.length).toBe(v.level === 1 ? 2 : v.level === 2 ? 3 : 4);
        }

        // Bounds check
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        box.getSize(size);
        expect(size.y).toBeGreaterThan(0.5);

        if (v.kind === 'camp_core') {
          expect(size.x / 2).toBeLessThanOrEqual(2.65);
          expect(size.z / 2).toBeLessThanOrEqual(2.65);
          campHeights.push(size.y);
        } else if (v.category === 'building') {
          const colBox = getBuildingCollisionBox(v.kind as BuildingKind, v.level);
          expect(size.x / 2).toBeLessThanOrEqual(colBox.halfX + 0.3);
          expect(size.z / 2).toBeLessThanOrEqual(colBox.halfZ + 0.3);
        } else {
          const wallCol = WALL_COLLISION[v.kind as WallKind];
          expect(size.x / 2, `fallback ${v.assetKey} wall halfX`).toBeLessThanOrEqual(wallCol.halfX + 0.6);
        }

        // Verify disposeObject3D frees 0 shared buffers/materials
        const { disposedGeos, disposedMats } = recordDisposals(() => disposeObject3D(model, kitMats));
        expect(disposedGeos, `disposeObject3D freed shared geo on ${v.assetKey}`).toHaveLength(0);
        expect(disposedMats, `disposeObject3D freed shared mat on ${v.assetKey}`).toHaveLength(0);
      }

      // Camp core progression across stages 1..5
      expect(campHeights).toHaveLength(5);
      for (let i = 1; i < campHeights.length; i++) {
        expect(campHeights[i]).toBeGreaterThan(campHeights[i - 1]);
      }
      expect(campHeights[4]).toBeGreaterThanOrEqual(campHeights[0] * 2.2);

      // Verify fish_farm fallback supports every catalog species
      for (const sp of FISH_SPECIES_ORDER) {
        const farm = createShelterBuildingModel(kit, 'fish_farm', 2, { fishSpecies: sp });
        const swims = farm.children.filter((c) => c.name === 'swim');
        expect(swims, `fish_farm species ${sp}`).toHaveLength(3);
        for (const s of swims) {
          expect(typeof s.userData.phase).toBe('number');
        }
        disposeObject3D(farm, kitMats);
      }
    } finally {
      disposeShelterBuildingPrototypes(kit);
      disposeRaftWallPrototypes(kit);
      kit.dispose();
    }
  }, 15_000);

  it('adaptToCelShaded preserves glass/glow/port roles, map untinting, shared flags, merged outlines, and throwArm pose', () => {
    const kit = makeMockKit();
    const kitMats = collectKitMaterialSet(kit);
    const manager = new ModelAssetManager('./');
    try {
      const root = new THREE.Group();

      // Static opaque textured mesh with extra glTF attributes (tangent, uv1, color) to exercise normalization
      const mapTex = new THREE.DataTexture(new Uint8Array([255, 180, 90, 255]), 1, 1, THREE.RGBAFormat);
      const staticGeo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
      staticGeo.setAttribute('tangent', new THREE.BufferAttribute(new Float32Array(staticGeo.attributes.position.count * 4), 4));
      staticGeo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(staticGeo.attributes.position.count * 2), 2));
      const staticMat = new THREE.MeshStandardMaterial({
        name: 'mat_cww_atlas',
        color: 0x334455,
        map: mapTex
      });
      const staticMesh = new THREE.Mesh(staticGeo, staticMat);
      staticMesh.name = 'body_atlas';
      root.add(staticMesh);

      // Glass mesh
      const glassMat = new THREE.MeshStandardMaterial({
        name: 'mat_glass_cyan',
        color: 0x38bdf8,
        transparent: false,
        opacity: 1
      });
      const glassMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.5, 8), glassMat);
      glassMesh.name = 'glass_tank';
      root.add(glassMesh);

      // Glow & port meshes
      const glowMat = new THREE.MeshStandardMaterial({ name: 'mat_glow_yellow', color: 0xfde047 });
      const glowMesh = new THREE.Mesh(new THREE.SphereGeometry(0.1, 6, 5), glowMat);
      glowMesh.name = 'lamp_glow';
      root.add(glowMesh);

      const portMat = new THREE.MeshStandardMaterial({ name: 'mat_port_red', color: 0xef4444 });
      const portMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), portMat);
      portMesh.name = 'wire_port';
      root.add(portMesh);

      // Animated throwArm + throwStone (started at wrong rotation to test restoration)
      const throwArm = new THREE.Group();
      throwArm.name = 'throwArm';
      throwArm.rotation.x = 0.25;
      const armMat = new THREE.MeshStandardMaterial({ name: 'mat_wood', color: 0xb9762f });
      const armMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.9, 0.1), armMat);
      const throwStone = new THREE.Mesh(
        new THREE.DodecahedronGeometry(0.12),
        new THREE.MeshStandardMaterial({ name: 'mat_stone', color: 0x94a3b8 })
      );
      throwStone.name = 'throwStone';
      throwArm.add(armMesh, throwStone);
      root.add(throwArm);

      manager.adaptToCelShaded(root, kit, 'defense_turret:lv1');

      expect(root.userData.isGlbAsset).toBe(true);

      // Check throwArm restoration
      const adaptedArm = root.getObjectByName('throwArm')!;
      expect(adaptedArm).toBeDefined();
      expect(adaptedArm.userData.cocked).toBe(TURRET_ARM_COCKED);
      expect(adaptedArm.userData.release).toBe(TURRET_ARM_RELEASE);
      expect(adaptedArm.rotation.x).toBeCloseTo(TURRET_ARM_COCKED, 5);
      expect(root.getObjectByName('throwStone')).toBeDefined();

      // Inspect adapted materials & shared flags
      let foundMapUntinted = false;
      let foundGlass = false;
      let foundGlowOrPortBasic = false;
      let foundOutline = false;
      let meshCount = 0;

      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        meshCount += 1;
        expect(isSharedGeometry(obj.geometry)).toBe(true);
        const mat = obj.material as THREE.Material;
        expect(kitMats.has(mat) || mat.userData?.sharedMat === true).toBe(true);

        if (obj.userData.isOutline) {
          foundOutline = true;
          return;
        }
        if (mat instanceof THREE.MeshToonMaterial && mat.map === mapTex) {
          foundMapUntinted = true;
          expect(mat.color.getHex()).toBe(0xffffff);
        }
        if (mat instanceof THREE.MeshToonMaterial && mat.transparent && mat.opacity <= 0.75) {
          foundGlass = true;
        }
        if (mat instanceof THREE.MeshBasicMaterial && mat.userData.noOutline === true) {
          foundGlowOrPortBasic = true;
          expect(obj.userData.noOutline).toBe(true);
        }
      });

      expect(foundMapUntinted).toBe(true);
      expect(foundGlass).toBe(true);
      expect(foundGlowOrPortBasic).toBe(true);
      expect(foundOutline).toBe(true);
      expect(meshCount).toBeLessThanOrEqual(35);

      // Instance teardown leaves shared materials/geometries intact
      const clone = root.clone(true);
      const { disposedGeos, disposedMats } = recordDisposals(() => disposeObject3D(clone, kitMats));
      expect(disposedGeos).toHaveLength(0);
      expect(disposedMats).toHaveLength(0);
    } finally {
      manager.dispose();
      kit.dispose();
    }
  });

  it('attachFishFarmSpeciesVisuals attaches species-correct swim nodes across FISH_CATALOG and cleans up on re-attach', () => {
    const kit = makeMockKit();
    const kitMats = collectKitMaterialSet(kit);
    try {
      const root = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.2, 1.4), kit.woodDeck);
      base.geometry.userData.sharedGeo = true;
      root.add(base);

      for (const species of FISH_SPECIES_ORDER as FishSpeciesId[]) {
        expect(FISH_CATALOG[species]).toBeDefined();
        for (const level of [1, 2, 3] as const) {
          attachFishFarmSpeciesVisuals(root, kit, level, species);
          const swims = root.children.filter((c) => c.name === 'swim');
          const expectedCount = level === 1 ? 2 : level === 2 ? 3 : 4;
          expect(swims, `${species} lv${level}`).toHaveLength(expectedCount);
          swims.forEach((s, idx) => {
            expect(s.userData.phase).toBeCloseTo(idx * 1.7, 5);
          });

          const rarityRings = root.children.filter((c) => c.userData?.fishRarityRing);
          const wantsRing =
            species === 'golden_koi_king' || species === 'bulb_angler' || species === 'volt_eel';
          expect(rarityRings).toHaveLength(wantsRing ? 1 : 0);
        }
      }

      // Re-attaching a non-ring species after a ring species removes the old ring and fish cleanly
      attachFishFarmSpeciesVisuals(root, kit, 3, 'golden_koi_king');
      expect(root.children.filter((c) => c.name === 'swim')).toHaveLength(4);
      expect(root.children.filter((c) => c.userData?.fishRarityRing)).toHaveLength(1);

      attachFishFarmSpeciesVisuals(root, kit, 1, 'striped_bream');
      expect(root.children.filter((c) => c.name === 'swim')).toHaveLength(2);
      expect(root.children.filter((c) => c.userData?.fishRarityRing)).toHaveLength(0);

      disposeObject3D(root, kitMats);
    } finally {
      kit.dispose();
    }
  });

  it('ModelAssetManager.loadOrFallback returns synchronous fallback immediately when not cached', () => {
    const kit = makeMockKit();
    const manager = new ModelAssetManager('./');
    try {
      const fallback = manager.loadOrFallback(
        'storage_chest:lv1',
        () => createShelterBuildingModel(kit, 'storage_chest', 1),
        kit
      );
      expect(fallback).toBeInstanceOf(THREE.Group);
      expect(fallback.getObjectByName('pulse')).toBeDefined();
      disposeObject3D(fallback, collectKitMaterialSet(kit));
    } finally {
      disposeShelterBuildingPrototypes(kit);
      manager.dispose();
      kit.dispose();
    }
  });

  it('verifies Draco mesh compression, WebP textures, finite bounds, and zero unused PBR textures across all 93 GLBs', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      models: Record<string, string>;
    };

    for (const v of CANONICAL) {
      const glbPath = path.resolve(MODELS_DIR, manifest.models[v.assetKey]);
      const { gltf, bin } = parseGlbChunks(glbPath);

      expect(gltf.extensionsUsed ?? []).toContain('KHR_draco_mesh_compression');
      expect(gltf.extensionsRequired ?? []).toContain('KHR_draco_mesh_compression');
      expect(gltf.extensionsUsed ?? []).toContain('EXT_texture_webp');
      expect(gltf.extensionsRequired ?? []).toContain('EXT_texture_webp');

      for (const mat of gltf.materials ?? []) {
        expect(mat.normalTexture, `${v.assetKey} unused normalTexture`).toBeUndefined();
        expect(mat.occlusionTexture, `${v.assetKey} unused occlusionTexture`).toBeUndefined();
        expect(mat.emissiveTexture, `${v.assetKey} unused emissiveTexture`).toBeUndefined();
        expect(mat.pbrMetallicRoughness?.metallicRoughnessTexture, `${v.assetKey} unused metallicRoughnessTexture`).toBeUndefined();
      }

      const accessors = gltf.accessors ?? [];
      const bvs = gltf.bufferViews ?? [];

      for (const mesh of gltf.meshes ?? []) {
        for (const prim of mesh.primitives) {
          expect(prim.extensions?.KHR_draco_mesh_compression, `${v.assetKey} primitive missing Draco`).toBeDefined();
          const pIdx = prim.attributes?.POSITION;
          expect(pIdx, `${v.assetKey} primitive missing POSITION`).toBeDefined();
          const pAcc = accessors[pIdx!];
          expect(pAcc.min).toHaveLength(3);
          expect(pAcc.max).toHaveLength(3);
          for (let k = 0; k < 3; k++) {
            expect(Number.isFinite(pAcc.min![k]), `${v.assetKey} non-finite min`).toBe(true);
            expect(Number.isFinite(pAcc.max![k]), `${v.assetKey} non-finite max`).toBe(true);
          }
          expect(prim.indices, `${v.assetKey} primitive missing indices`).toBeDefined();
          expect(accessors[prim.indices!].count, `${v.assetKey} empty indices`).toBeGreaterThanOrEqual(3);
        }
      }

      for (const img of gltf.images ?? []) {
        expect(img.mimeType, `${v.assetKey} image must be WebP`).toBe('image/webp');
        expect(img.bufferView, `${v.assetKey} WebP image must be embedded`).toBeDefined();
        const bv = bvs[img.bufferView!];
        const off = bv.byteOffset ?? 0;
        const len = bv.byteLength ?? 0;
        expect(len, `${v.assetKey} empty WebP image`).toBeGreaterThan(12);
        expect(bin.subarray(off, off + 4).toString('ascii'), `${v.assetKey} WebP RIFF magic`).toBe('RIFF');
        expect(bin.subarray(off + 8, off + 12).toString('ascii'), `${v.assetKey} WebP WEBP magic`).toBe('WEBP');
      }
    }
  });

  it('adaptToCelShaded handles quantized Int8/Uint16 InterleavedBufferAttributes without NaN or kit disposal leaks', () => {
    const kit = makeMockKit();
    const kitMats = collectKitMaterialSet(kit);
    const manager = new ModelAssetManager('./');
    try {
      const root = new THREE.Group();
      const posArr = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      // Quantized Int8 normals with byteStride=4 (simulating KHR_mesh_quantization InterleavedBuffer)
      const qNormBuf = new Int8Array([0, 0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0]);
      const qInterleaved = new THREE.InterleavedBuffer(qNormBuf, 4);
      const qNormAttr = new THREE.InterleavedBufferAttribute(qInterleaved, 3, 0, true);
      // Quantized Uint16 UVs
      const qUvArr = new Uint16Array([0, 0, 65535, 0, 0, 65535]);
      const qUvAttr = new THREE.BufferAttribute(qUvArr, 2, true);

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      geo.setAttribute('normal', qNormAttr);
      geo.setAttribute('uv', qUvAttr);
      const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
      const mat = new THREE.MeshStandardMaterial({ name: 'mat_cww_atlas', map: tex });
      root.add(new THREE.Mesh(geo, mat));

      manager.adaptToCelShaded(root, kit, 'storage_chest:lv1');

      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const p = obj.geometry.getAttribute('position');
        expect(p).toBeInstanceOf(THREE.BufferAttribute);
        for (let i = 0; i < p.count; i++) {
          expect(Number.isFinite(p.getX(i))).toBe(true);
          expect(Number.isFinite(p.getY(i))).toBe(true);
          expect(Number.isFinite(p.getZ(i))).toBe(true);
        }
        if (obj.userData.isOutline) return;
        const n = obj.geometry.getAttribute('normal');
        const u = obj.geometry.getAttribute('uv');
        expect(n).toBeInstanceOf(THREE.BufferAttribute);
        expect(u).toBeInstanceOf(THREE.BufferAttribute);
        for (let i = 0; i < p.count; i++) {
          expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1.0, 2);
        }
      });

      const disposedMats = new Set<THREE.Material>();
      const disposedTexs = new Set<THREE.Texture>();
      const origMatDispose = THREE.Material.prototype.dispose;
      const origTexDispose = THREE.Texture.prototype.dispose;
      THREE.Material.prototype.dispose = function (this: THREE.Material) {
        expect(disposedMats.has(this), 'material double-disposed').toBe(false);
        disposedMats.add(this);
        return origMatDispose.call(this);
      };
      THREE.Texture.prototype.dispose = function (this: THREE.Texture) {
        expect(disposedTexs.has(this), 'texture double-disposed').toBe(false);
        disposedTexs.add(this);
        return origTexDispose.call(this);
      };
      try {
        manager.dispose();
      } finally {
        THREE.Material.prototype.dispose = origMatDispose;
        THREE.Texture.prototype.dispose = origTexDispose;
      }

      for (const km of kitMats) {
        expect(disposedMats.has(km), 'ModelAssetManager.dispose() must not dispose kit material').toBe(false);
      }
      expect(disposedTexs.has(kit.toonGradient)).toBe(false);
      expect(disposedTexs.has(tex)).toBe(true);
    } finally {
      kit.dispose();
    }
  });

  it('shelterRenderer race guards reject stale upgrades/demolitions/disposal/ghost switches and support fish_farm species switching', async () => {
    const kit = makeMockKit();
    const kitMats = collectKitMaterialSet(kit);
    const manager = new ModelAssetManager('./');
    const deferreds: Array<{ assetKey: string; resolve: (tpl: THREE.Group | null) => void }> = [];
    manager.tryLoadGlb = (assetKey: string) =>
      new Promise((resolve) => {
        deferreds.push({
          assetKey,
          resolve: (tpl) => {
            if (tpl && !(manager as unknown as { disposed: boolean }).disposed) {
              (manager as unknown as { templateCache: Map<string, THREE.Group> }).templateCache.set(assetKey, tpl);
            }
            resolve(tpl);
          }
        });
      });

    const host = {
      adjacencyFx: new Map(),
      adjacencyHitsByCell: new Map(),
      adjacencyHover: null,
      adjacencyPreview: { setCandidates: () => {}, setHover: () => {}, clearHover: () => {} },
      adjacencyPreviewSig: '',
      aimMarkerGroup: new THREE.Group(),
      aimReticleMesh: new THREE.Mesh(),
      animTime: 0,
      attackRangeGroup: null,
      buildingFxNext: new Map(),
      buildingMeshes: new Map(),
      captiveActors: new Map(),
      captiveRafts: new Map(),
      focusMarker: null,
      clearAdjacencyPreview: () => {},
      clearBuildingAttackRange: () => {},
      createConstructionFrame: () => new THREE.Group(),
      disposeObject3D: (root: THREE.Object3D) => disposeObject3D(root, kitMats),
      disposeWallGroup: (root: THREE.Object3D) => disposeObject3D(root, kitMats),
      ensurePlayerActor: () => {
        throw new Error('unexpected player');
      },
      ghostWallKind: null,
      hitFlash: new HitFlashMaterials(),
      hitReact: new HitReactState(),
      hitSample: { flash: 0, offX: 0, offZ: 0, punch: 0 },
      ghostWallMat: new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.45 }),
      ghostWallMesh: null,
      hostileFishActors: new Map(),
      hostileFishFxAt: new Map(),
      hostileFishLastPos: new Map(),
      isDisposed: false,
      kit,
      kitMaterials: kitMats,
      lastRenderDt: 1 / 60,
      lastWireLinkSig: '',
      lastWirePortSig: '',
      microWeatherActors: new Map(),
      modelLoader: manager,
      npcActors: new Map(),
      npcWander: new Map(),
      oceanMat: { uniforms: { uRaftBounds: { value: new THREE.Vector4() } } } as unknown as THREE.ShaderMaterial,
      playerActors: new Map(),
      playerVisual: new THREE.Vector3(),
      pools: {
        syncShelterTiles: () => {},
        syncBarricades: () => {},
        syncBuildHints: () => {},
        spawnBurst: () => {},
        spawnRing: () => {}
      },
      powerCableMat: new THREE.MeshToonMaterial(),
      raidGroup: new THREE.Group(),
      salvageReticle: new THREE.Group(),
      scaffoldMat: null,
      shelterBoat: new THREE.Group(),
      shelterBoatLevel: 1 as const,
      shelterBoatPopSec: 0,
      shelterGroup: new THREE.Group(),
      shelterWorkshop: new THREE.Group(),
      smoothedSelfSpeed: 0,
      syncAdjacencyPreview: () => {},
      syncNpcActors: () => {},
      syncUtilityLinks: () => {},
      syncWalls: (sh: ReturnType<typeof createInitialShelterState>) => syncWalls(host, sh),
      turretThrow: new Map(),
      utilityPreview: { setPlan: () => {}, clear: () => {} },
      utilityPreviewSig: '',
      utilityReachHint: '',
      wallHitSeen: new Map(),
      wallMeshes: new Map(),
      waterPipeMat: new THREE.MeshToonMaterial(),
      wireLinksGroup: new THREE.Group(),
      wirePortsGroup: new THREE.Group()
    } as unknown as ShelterRendererHost;

    const interp = new SnapshotInterpolator();
    const makeGlbMock = (label: string) => {
      const g = new THREE.Group();
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), kit.woodDeck);
      m.name = label;
      g.add(m);
      manager.adaptToCelShaded(g, kit, label);
      return g;
    };
    const makeSnap = (
      buildings: ReturnType<typeof createInitialShelterState>['buildings']
    ): AuthoritativeWorldSnapshot => ({
      protocolVersion: 1,
      tick: 1,
      serverTimeMs: 0,
      lastAckInputSeq: 0,
      mode: 'SHELTER',
      roomCode: 'TEST',
      youPlayerId: 'p1',
      youTeamId: 'TEST',
      selfPos: { x: 0, y: 0.5, z: 0, vx: 0, vz: 0, facingAngle: 0 },
      selfVitals: {
        hp: 100,
        maxHp: 100,
        hunger: 100,
        maxHunger: 100,
        thirst: 100,
        maxThirst: 100,
        stamina: 100,
        maxStamina: 100,
        oxygen: 100,
        maxOxygen: 100
      },
      selfGear: {
        hookLevel: 1,
        oxygenLevel: 1,
        weaponLevel: 1,
        securePodSlots: 0,
        boatLevel: 1,
        durability: 100,
        maxDurability: 100
      },
      selfInventory: { maxSlots: 8, maxWeightKg: 50, backpack: [], securePod: [] },
      members: [],
      shelter: { ...createInitialShelterState('TEST', false), buildings, captives: [] },
      raid: null,
      unlockedHookLv2: false,
      sleepingInCamp: false
    });

    const resolveDeferred = (key: string, tpl: THREE.Group | null) => {
      const hit = deferreds.find((d) => d.assetKey === key);
      expect(hit, `deferred for ${key}`).toBeDefined();
      hit!.resolve(tpl);
    };

    try {
      // 1. Upgrade Lv1 -> Lv2 while Lv1 fetch is in-flight
      const pur1 = { uid: 'u1', kind: 'water_purifier' as const, level: 1 as const, gx: 0, gz: 0, rotation: 0 as const, progressSec: 0, readyQty: 0, hp: 100, maxHp: 100 };
      syncShelterScene(host, makeSnap([pur1]), interp, 0, { x: 0, y: 0, z: 0, facingAngle: 0 }, 0.016, false, false, null, false);
      const pur2 = { ...pur1, level: 2 as const };
      syncShelterScene(host, makeSnap([pur2]), interp, 0, { x: 0, y: 0, z: 0, facingAngle: 0 }, 0.016, false, false, null, false);
      const entry2 = host.buildingMeshes.get('u1')!;
      expect(entry2.mesh.userData.isGlbAsset).not.toBe(true);

      resolveDeferred('water_purifier:lv1', makeGlbMock('pur_lv1'));
      await Promise.resolve();
      await Promise.resolve();
      expect(host.buildingMeshes.get('u1')).toBe(entry2);
      expect(entry2.mesh.userData.isGlbAsset).not.toBe(true);

      resolveDeferred('water_purifier:lv2', makeGlbMock('pur_lv2'));
      await Promise.resolve();
      await Promise.resolve();
      expect(entry2.mesh.userData.isGlbAsset).toBe(true);

      // 2. Demolish while fetch is in-flight
      const chest = { uid: 'u2', kind: 'storage_chest' as const, level: 1 as const, gx: 1, gz: 0, rotation: 0 as const, progressSec: 0, readyQty: 0, hp: 100, maxHp: 100 };
      syncShelterScene(host, makeSnap([pur2, chest]), interp, 0, { x: 0, y: 0, z: 0, facingAngle: 0 }, 0.016, false, false, null, false);
      syncShelterScene(host, makeSnap([pur2]), interp, 0, { x: 0, y: 0, z: 0, facingAngle: 0 }, 0.016, false, false, null, false);
      expect(host.buildingMeshes.has('u2')).toBe(false);
      resolveDeferred('storage_chest:lv1', makeGlbMock('chest_lv1'));
      await Promise.resolve();
      await Promise.resolve();
      expect(host.buildingMeshes.has('u2')).toBe(false);

      // 3. Fish farm species switching on GLB-upgraded instance
      const ff = { uid: 'u_ff', kind: 'fish_farm' as const, level: 2 as const, gx: 0, gz: -1, rotation: 0 as const, progressSec: 0, readyQty: 0, hp: 100, maxHp: 100 };
      syncShelterScene(host, makeSnap([pur2, ff]), interp, 0, { x: 0, y: 0, z: 0, facingAngle: 0 }, 0.016, false, false, null, false);
      resolveDeferred('fish_farm:lv2', makeGlbMock('fish_farm_lv2'));
      await Promise.resolve();
      await Promise.resolve();
      const ffEntry = host.buildingMeshes.get('u_ff')!;
      expect(ffEntry.mesh.userData.isGlbAsset).toBe(true);
      expect(ffEntry.anim.swims).toHaveLength(3);
      expect(ffEntry.mesh.children.filter((c) => c.userData?.fishRarityRing)).toHaveLength(0);

      // Switch to golden_koi_king (adjacent golden_toilet)
      const gt = { uid: 'u_gt', kind: 'golden_toilet' as const, level: 1 as const, gx: 1, gz: -1, rotation: 0 as const, progressSec: 0, readyQty: 0, hp: 100, maxHp: 100 };
      syncShelterScene(host, makeSnap([pur2, ff, gt]), interp, 0, { x: 0, y: 0, z: 0, facingAngle: 0 }, 0.016, false, false, null, false);
      expect(host.buildingMeshes.get('u_ff')!.sig).toContain('golden_koi_king');
      expect(host.buildingMeshes.get('u_ff')!.mesh.children.filter((c) => c.userData?.fishRarityRing)).toHaveLength(1);

      // Switch to volt_eel (STORM_ACTIVE, no golden_toilet)
      const stormSnap = makeSnap([pur2, ff]);
      stormSnap.shelter.weatherPhase = 'STORM_ACTIVE';
      syncShelterScene(host, stormSnap, interp, 0, { x: 0, y: 0, z: 0, facingAngle: 0 }, 0.016, false, false, null, false);
      expect(host.buildingMeshes.get('u_ff')!.sig).toContain('volt_eel');
      expect(host.buildingMeshes.get('u_ff')!.mesh.children.filter((c) => c.userData?.fishRarityRing)).toHaveLength(1);

      // 4. setWallGhost switch & clear while in-flight
      setWallGhost(host, 'scrap_seawall', 0, 1, 'S', true);
      setWallGhost(host, null);
      deferreds[deferreds.length - 1].resolve(makeGlbMock('scrap_seawall_lv1'));
      await Promise.resolve();
      await Promise.resolve();
      expect(host.ghostWallMesh).toBeNull();

      // 5. isDisposed guard rejects late GLB after teardown
      setWallGhost(host, 'barrel_wall', 0, 1, 'S', true);
      host.isDisposed = true;
      deferreds[deferreds.length - 1].resolve(makeGlbMock('barrel_wall_lv1'));
      await Promise.resolve();
      await Promise.resolve();
      expect(host.ghostWallMesh?.userData.isGlbAsset).not.toBe(true);
    } finally {
      for (const [, entry] of host.buildingMeshes) disposeObject3D(entry.mesh, kitMats);
      if (host.ghostWallMesh) disposeObject3D(host.ghostWallMesh, kitMats);
      host.ghostWallMat.dispose();
      disposeShelterBuildingPrototypes(kit);
      disposeRaftWallPrototypes(kit);
      manager.dispose();
      kit.dispose();
    }
  });
});
