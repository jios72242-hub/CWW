import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { HostileFishId } from '../../shared/types.ts';
import { HOSTILE_FISH } from '../../shared/config/hostileFish.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import {
  add,
  box,
  cone,
  cyl,
  expandNormals,
  sphere,
  toonColor,
  torus
} from './primitiveHelpers.ts';
import { markSharedGeometry, ownGeometry, releaseMergeInputs } from './geometryOwnership.ts';
import { attachEntityGlbUpgrade, getHostileFishEntityKey } from './entityGlb.ts';
import { getActiveModelAssetManager, type ModelAssetManager } from './modelLoader.ts';

const templates = new Map<HostileFishId, THREE.Group>();

function mergeByMaterial(root: THREE.Group, kit: MaterialKit): void {
  root.updateMatrixWorld(true);
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const all: THREE.BufferGeometry[] = [];
  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) meshes.push(obj);
  });
  for (const mesh of meshes) {
    const geo = ownGeometry(mesh.geometry.clone());
    geo.applyMatrix4(mesh.matrixWorld);
    all.push(geo);
    const list = buckets.get(mesh.material as THREE.Material) ?? [];
    list.push(geo);
    buckets.set(mesh.material as THREE.Material, list);
  }
  root.clear();
  for (const [mat, geos] of buckets) {
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.frustumCulled = false;
    root.add(mesh);
  }
  // One back-face shell expanded along normals gives the fish the same bold ink
  // outline as the rest of the comic art without detaching on elongated silhouettes.
  const mergedAll = mergeGeometries(all, false);
  if (mergedAll) {
    const expanded = expandNormals(mergedAll, 0.032);
    mergedAll.dispose();
    const outline = new THREE.Mesh(expanded, kit.outlineMat);
    outline.frustumCulled = false;
    outline.userData.isOutline = true;
    outline.userData.sharedMat = true;
    root.add(outline);
  }
  // The per-material merges copied every input, so the temporary clones can go now.
  releaseMergeInputs(all, null);
}

function addGills(
  root: THREE.Group,
  kit: MaterialKit,
  color: number,
  sideY: number,
  z: number
): void {
  const mat = toonColor(kit, color);
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      add(root, box(0.018, 0.11, 0.028), mat, sx * 0.47, sideY - 0.04 + i * 0.1, z - i * 0.035, 0, 0, 0, {
        noOutline: true
      });
    }
  }
}

function addTeeth(root: THREE.Group, kit: MaterialKit, z: number, y: number, spread: number): void {
  const mat = toonColor(kit, 0xf8fafc);
  for (let i = 0; i < 4; i++) {
    add(root, cone(0.035, 0.09, 4), mat, -spread + i * (spread * 0.66), y, z, Math.PI, 0, 0);
    add(root, cone(0.03, 0.07, 4), mat, -spread + 0.06 + i * (spread * 0.66), y + 0.08, z, 0, 0, 0);
  }
}

function eyes(root: THREE.Group, kit: MaterialKit, y: number, z: number, spread = 0.28, size = 0.12): void {
  for (const sx of [-1, 1]) {
    add(root, sphere(size, 6, 5), toonColor(kit, 0xf8fafc), sx * spread, y, z, 0, 0, 0, {
      noOutline: true
    });
    add(root, sphere(size * 0.48, 5, 4), kit.darkSteel, sx * spread, y, z + size * 0.78);
  }
}

function buildSawfish(root: THREE.Group, kit: MaterialKit): void {
  const slate = toonColor(kit, 0x64748b);
  const rust = toonColor(kit, 0xb45309);
  const body = new THREE.Mesh(sphere(0.6, 10, 7), slate);
  body.scale.set(0.68, 0.56, 1.78);
  body.position.set(0, 0.08, -0.05);
  root.add(body);
  add(root, box(0.28, 0.09, 1.35), slate, 0, 0.08, 1.05);
  add(root, cyl(0.46, 0.46, 0.07, 16), rust, 0, 0.08, 1.55, Math.PI / 2, 0, Math.PI / 2);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    add(root, box(0.1, 0.12, 0.12), kit.hazard, 0, 0.08 + Math.sin(a) * 0.47, 1.55 + Math.cos(a) * 0.47);
  }
  add(root, torus(0.22, 0.025, 5, 10), kit.darkSteel, 0, 0.12, 1.12, Math.PI / 2);
  add(root, torus(0.2, 0.025, 5, 10), kit.darkSteel, 0, 0.12, 0.92, Math.PI / 2);
  add(root, cone(0.34, 0.9, 4), slate, 0, 0.24, -1.2, -Math.PI / 2, 0, 0);
  add(root, cone(0.22, 0.55, 3), rust, 0, 0.58, -0.15);
  add(root, cone(0.22, 0.65, 4), slate, 0.56, -0.08, 0.12, 0, 0, -Math.PI / 2);
  add(root, cone(0.22, 0.65, 4), slate, -0.56, -0.08, 0.12, 0, 0, Math.PI / 2);
  addGills(root, kit, 0x334155, 0.05, 0.24);
  addTeeth(root, kit, 1.14, 0.02, 0.12);
  eyes(root, kit, 0.22, 0.58, 0.24, 0.12);
}

function buildMinePuffer(root: THREE.Group, kit: MaterialKit): void {
  const body = new THREE.Mesh(sphere(0.72, 10, 8), toonColor(kit, 0x7f1d1d));
  body.scale.set(1, 0.95, 1);
  root.add(body);
  add(root, sphere(0.62, 10, 7), toonColor(kit, 0x111827), 0, 0.02, -0.04);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const y = i % 2 === 0 ? 0.34 : -0.28;
    add(
      root,
      cone(0.12, 0.55, 5),
      toonColor(kit, 0x991b1b),
      Math.cos(a) * 0.68,
      y,
      Math.sin(a) * 0.68,
      Math.PI / 2,
      0,
      -a
    );
  }
  for (let i = 0; i < 3; i++) {
    add(root, torus(0.68 - i * 0.03, 0.035, 5, 14), kit.rustIron, 0, -0.1 + i * 0.22, 0, Math.PI / 2);
  }
  add(root, sphere(0.46, 8, 6), toonColor(kit, 0xf97316), 0, -0.3, 0.15);
  add(root, cyl(0.1, 0.14, 0.35, 8), kit.darkSteel, 0, 0.72, 0.1);
  add(root, cyl(0.18, 0.18, 0.12, 8), kit.portRed, 0, 0.9, 0.1);
  add(root, cone(0.24, 0.55, 4), toonColor(kit, 0x991b1b), 0, 0.05, -0.8, -Math.PI / 2);
  add(root, cone(0.18, 0.5, 4), toonColor(kit, 0x991b1b), 0.58, -0.05, 0.05, 0, 0, -Math.PI / 2);
  add(root, cone(0.18, 0.5, 4), toonColor(kit, 0x991b1b), -0.58, -0.05, 0.05, 0, 0, Math.PI / 2);
  addTeeth(root, kit, 0.62, -0.02, 0.14);
  eyes(root, kit, 0.28, 0.58, 0.24, 0.14);
}

function buildAcidArcher(root: THREE.Group, kit: MaterialKit): void {
  const green = toonColor(kit, 0x65a30d);
  const acid = toonColor(kit, 0xa3e635);
  const body = new THREE.Mesh(sphere(0.58, 10, 7), green);
  body.scale.set(0.72, 0.72, 1.52);
  root.add(body);
  add(root, sphere(0.26, 8, 6), acid, -0.26, 0.18, 0.36);
  add(root, sphere(0.26, 8, 6), acid, 0.26, 0.18, 0.36);
  add(root, cyl(0.1, 0.15, 0.75, 8), kit.rustIron, 0, 0.0, 0.85, Math.PI / 2);
  add(root, cyl(0.18, 0.18, 0.08, 8), acid, 0, 0.0, 1.22, Math.PI / 2);
  add(root, sphere(0.1, 6, 5), acid, 0.18, -0.05, 1.25, 0, 0, 0, { noOutline: true });
  add(root, cone(0.16, 0.45, 3), green, 0, 0.52, -0.12);
  add(root, cone(0.14, 0.4, 3), green, 0, 0.48, -0.45);
  add(root, cone(0.25, 0.7, 4), green, 0, 0.0, -1.04, -Math.PI / 2);
  add(root, cone(0.2, 0.56, 4), green, 0.52, 0.0, 0.05, 0, 0, -Math.PI / 2);
  add(root, cone(0.2, 0.56, 4), green, -0.52, 0.0, 0.05, 0, 0, Math.PI / 2);
  addGills(root, kit, 0x3f6212, 0.06, 0.18);
  addTeeth(root, kit, 0.9, -0.02, 0.1);
  eyes(root, kit, 0.2, 0.52, 0.2, 0.1);
}

function buildStormManta(root: THREE.Group, kit: MaterialKit): void {
  const purple = toonColor(kit, 0x5b21b6);
  const navy = toonColor(kit, 0x1e1b4b);
  const body = new THREE.Mesh(sphere(0.62, 10, 7), purple);
  body.scale.set(2.25, 0.18, 1.3);
  root.add(body);
  for (const sx of [-1, 1]) {
    add(root, box(1.15, 0.16, 1.05), navy, sx * 1.15, 0.02, -0.05, 0, 0, sx * 0.2);
    add(root, box(0.75, 0.04, 0.1), kit.hazard, sx * 0.9, 0.14, 0.3, 0, sx * 0.3, 0);
    add(root, box(0.12, 0.04, 0.4), kit.hazard, sx * 0.55, 0.14, 0.15, 0, 0, sx * 0.5);
  }
  add(root, cone(0.1, 1.5, 4), navy, 0, 0.02, -1.4, -Math.PI / 2);
  for (const sx of [-1, 1]) {
    add(root, cone(0.13, 0.5, 4), purple, sx * 0.3, -0.06, 0.92, Math.PI / 2, 0, sx * 0.25);
    for (let i = 0; i < 3; i++) {
      add(
        root,
        box(0.025, 0.03, 0.32),
        navy,
        sx * 0.75,
        -0.08,
        0.2 - i * 0.18,
        0,
        0,
        0,
        { noOutline: true }
      );
    }
    add(root, box(0.5, 0.04, 0.08), kit.hazard, sx * 1.25, 0.12, 0.02, 0, sx * 0.35, 0);
    add(root, box(0.08, 0.04, 0.35), kit.hazard, sx * 1.05, 0.12, 0.2, 0, 0, sx * 0.6);
  }
  for (let i = 0; i < 3; i++) {
    add(root, cone(0.05, 0.3 - i * 0.05, 4), kit.copper, -0.3 + i * 0.3, 0.68, 0.58, 0, 0, 0);
  }
  for (const x of [-0.45, 0, 0.45]) {
    add(root, cyl(0.045, 0.045, 0.6, 6), kit.copper, x, 0.34, 0.35);
    add(root, torus(0.13, 0.025, 5, 10), kit.copper, x, 0.58, 0.35, Math.PI / 2);
  }
  add(root, sphere(0.12, 6, 5), kit.portRed, 0, 0.35, -0.25, 0, 0, 0, { noOutline: true });
  eyes(root, kit, 0.14, 0.62, 0.25, 0.1);
}

function buildVortexSwordfish(root: THREE.Group, kit: MaterialKit): void {
  const cyan = toonColor(kit, 0x22d3ee);
  const white = toonColor(kit, 0xe0f2fe);
  const body = new THREE.Mesh(sphere(0.52, 10, 7), cyan);
  body.scale.set(0.64, 0.58, 1.65);
  root.add(body);
  add(root, cyl(0.09, 0.24, 1.35, 8), white, 0, 0.02, 1.1, Math.PI / 2);
  for (let i = 0; i < 4; i++) {
    add(root, torus(0.17 - i * 0.02, 0.02, 5, 10), cyan, 0, 0.02, 0.65 + i * 0.28, Math.PI / 2);
  }
  add(root, box(0.16, 0.55, 0.5), white, 0, 0.48, -0.1);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    add(root, box(0.6, 0.09, 0.16), white, Math.cos(a) * 0.28, 0.55, -0.1 + Math.sin(a) * 0.2, 0, a, 0);
  }
  add(root, cone(0.3, 0.8, 3), white, 0, 0.0, -1.04, -Math.PI / 2);
  add(root, cone(0.22, 0.56, 4), cyan, 0.48, -0.02, 0.05, 0, 0, -Math.PI / 2);
  add(root, cone(0.22, 0.56, 4), cyan, -0.48, -0.02, 0.05, 0, 0, Math.PI / 2);
  addGills(root, kit, 0x0e7490, 0.08, 0.18);
  addTeeth(root, kit, 0.72, -0.02, 0.1);
  eyes(root, kit, 0.16, 0.52, 0.2, 0.1);
}

function buildFrostWhale(root: THREE.Group, kit: MaterialKit): void {
  const white = toonColor(kit, 0xe0f2fe);
  const ice = toonColor(kit, 0x7dd3fc);
  const body = new THREE.Mesh(sphere(0.72, 12, 8), white);
  body.scale.set(1.25, 0.85, 2.05);
  root.add(body);
  for (let i = 0; i < 5; i++) {
    add(root, cone(0.2, 0.65, 5), ice, 0, 0.72, -0.9 + i * 0.35);
  }
  add(root, cyl(0.2, 0.26, 0.35, 8), kit.rustIron, 0, 0.7, 0.9);
  add(root, cyl(0.28, 0.28, 0.08, 8), kit.darkSteel, 0, 0.9, 0.9);
  add(root, cone(0.3, 0.8, 4), ice, 0.85, -0.05, 0.25, 0, 0, -Math.PI / 2);
  add(root, cone(0.3, 0.8, 4), ice, -0.85, -0.05, 0.25, 0, 0, Math.PI / 2);
  add(root, box(0.9, 0.1, 0.6), ice, 0, -0.35, 0.55);
  add(root, sphere(0.48, 8, 6), ice, 0, 0.38, 0.35, 0, 0, 0, { noOutline: true });
  add(root, box(0.5, 0.1, 0.08), kit.darkSteel, 0, 0.02, 1.08);
  add(root, cone(0.42, 0.9, 3), white, 0, 0.0, -1.55, -Math.PI / 2);
  for (let i = 0; i < 4; i++) {
    add(root, cone(0.1, 0.3, 4), ice, -0.35 + i * 0.23, -0.3, 0.85, Math.PI, 0, 0);
  }
  addGills(root, kit, 0x0369a1, 0.18, 0.45);
  addTeeth(root, kit, 1.02, -0.02, 0.16);
  eyes(root, kit, 0.3, 0.95, 0.4, 0.15);
}

const BUILDERS: Record<HostileFishId, (root: THREE.Group, kit: MaterialKit) => void> = {
  chainsaw_sawfish: buildSawfish,
  mine_puffer: buildMinePuffer,
  acid_archerfish: buildAcidArcher,
  storm_manta: buildStormManta,
  vortex_swordfish: buildVortexSwordfish,
  frost_hail_whale: buildFrostWhale
};

const HOSTILE_ATTACK_ANCHORS: Record<HostileFishId, { x: number; y: number; z: number }> = {
  chainsaw_sawfish: { x: 0, y: 0.08, z: 1.55 },
  mine_puffer: { x: 0, y: 0.1, z: 0 },
  acid_archerfish: { x: 0, y: 0.05, z: 1.25 },
  storm_manta: { x: 0, y: 0.35, z: 0.58 },
  vortex_swordfish: { x: 0, y: 0.05, z: 1.35 },
  frost_hail_whale: { x: 0, y: 0.15, z: 1.15 }
};

/** Distinct low-poly hostile-fish model, cached and merged per material, upgraded from GLB when available. */
export function createHostileFishModel(
  kit: MaterialKit,
  kind: HostileFishId,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): THREE.Group {
  const key = getHostileFishEntityKey(kind);
  const wrapper = new THREE.Group();
  wrapper.userData.attackKind = HOSTILE_FISH[kind].attack;
  wrapper.userData.attackAnchor = HOSTILE_ATTACK_ANCHORS[kind];

  const cachedGlb = modelLoader?.getCachedTemplate(key);
  if (cachedGlb) {
    attachEntityGlbUpgrade(wrapper, key, kit, modelLoader, { preserveFrustumCulledFalse: true });
    return wrapper;
  }

  let cached = templates.get(kind);
  if (!cached) {
    const root = new THREE.Group();
    BUILDERS[kind](root, kit);
    mergeByMaterial(root, kit);
    // Instances are clones that share this template's geometry: teardown of one fish must not
    // free the buffers every other fish of the same species still renders with.
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) markSharedGeometry(obj.geometry);
    });
    root.userData.attackKind = HOSTILE_FISH[kind].attack;
    root.userData.attackAnchor = HOSTILE_ATTACK_ANCHORS[kind];
    templates.set(kind, root);
    cached = root;
  }
  const fallback = cached.clone(true);
  for (const child of [...fallback.children]) {
    wrapper.add(child);
  }
  if (modelLoader) {
    attachEntityGlbUpgrade(wrapper, key, kit, modelLoader, { preserveFrustumCulledFalse: true });
  }
  return wrapper;
}
