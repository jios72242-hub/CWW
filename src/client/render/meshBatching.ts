import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  bakeGeometry,
  isSharedGeometry,
  markModelGeometryShared,
  ownGeometry,
  releaseMergeInputs
} from './geometryOwnership.ts';
import type { MaterialKit } from './proceduralTextures.ts';

const vertexToonCache = new WeakMap<MaterialKit, THREE.MeshToonMaterial>();
const vertexBasicCache = new WeakMap<MaterialKit, THREE.MeshBasicMaterial>();
const structureOutlineCache = new WeakMap<MaterialKit, THREE.MeshBasicMaterial>();

/**
 * Shared vertex-colored MeshToonMaterial keyed per MaterialKit so untextured
 * opaque toon parts can merge into one draw call.
 */
export function getSharedVertexToonMat(kit: MaterialKit): THREE.MeshToonMaterial {
  const hit = vertexToonCache.get(kit);
  if (hit) return hit;
  const mat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    vertexColors: true,
    gradientMap: kit.toonGradient
  });
  mat.userData.sharedMat = true;
  vertexToonCache.set(kit, mat);
  return mat;
}

/**
 * Shared vertex-colored MeshBasicMaterial keyed per MaterialKit so untextured
 * opaque basic parts (ports, glows, eye highlights) can merge into one draw call.
 */
export function getSharedVertexBasicMat(kit: MaterialKit): THREE.MeshBasicMaterial {
  const hit = vertexBasicCache.get(kit);
  if (hit) return hit;
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true
  });
  mat.userData.sharedMat = true;
  vertexBasicCache.set(kit, mat);
  return mat;
}

/**
 * Shared comic outline material for shelter structures (buildings, walls, fish farm)
 * so Smooth / auto-degraded modes can toggle structure outlines without touching kit.outlineMat.
 */
export function getSharedStructureOutlineMat(kit: MaterialKit): THREE.MeshBasicMaterial {
  const hit = structureOutlineCache.get(kit);
  if (hit) return hit;
  const mat = new THREE.MeshBasicMaterial({
    color: kit.outlineMat.color.clone(),
    side: THREE.BackSide
  });
  mat.userData.sharedMat = true;
  structureOutlineCache.set(kit, mat);
  return mat;
}

/**
 * Disposes any cached shared materials associated with `kit`.
 */
export function disposeMeshBatchingMaterials(kit: MaterialKit): void {
  for (const cache of [vertexToonCache, vertexBasicCache, structureOutlineCache]) {
    const mat = cache.get(kit);
    if (mat) {
      mat.dispose();
      cache.delete(kit);
    }
  }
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

function normalizeGeometry(geo: THREE.BufferGeometry, matrix?: THREE.Matrix4): THREE.BufferGeometry {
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

function setVertexColor(geo: THREE.BufferGeometry, color: THREE.Color): void {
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
 * Builds a position-only outline geometry expanded along vertex normals.
 * Preserves index buffer when `geo.index` is present and drops unused `normal`/`uv` attributes.
 */
export function buildPositionOnlyOutline(
  geo: THREE.BufferGeometry,
  thickness: number,
  matrix?: THREE.Matrix4
): THREE.BufferGeometry | null {
  const pos = geo.getAttribute('position');
  if (!pos || pos.count === 0) return null;

  let nrm = geo.getAttribute('normal');
  let tempNormGeo: THREE.BufferGeometry | null = null;
  if (!nrm) {
    tempNormGeo = geo.clone();
    tempNormGeo.computeVertexNormals();
    nrm = tempNormGeo.getAttribute('normal');
  }
  if (!nrm) {
    tempNormGeo?.dispose();
    return null;
  }

  const outArr = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMatrix = matrix ? new THREE.Matrix3().getNormalMatrix(matrix) : null;

  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    n.set(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    if (matrix && normalMatrix) {
      v.applyMatrix4(matrix);
      n.applyMatrix3(normalMatrix);
    }
    const lenSq = n.lengthSq();
    if (lenSq > 1e-12) {
      n.multiplyScalar(thickness / Math.sqrt(lenSq));
      v.add(n);
    }
    outArr[i * 3] = v.x;
    outArr[i * 3 + 1] = v.y;
    outArr[i * 3 + 2] = v.z;
  }

  tempNormGeo?.dispose();

  const out = ownGeometry(new THREE.BufferGeometry());
  out.setAttribute('position', new THREE.Float32BufferAttribute(outArr, 3));
  if (geo.index) {
    out.setIndex(geo.index.clone());
  }
  out.computeBoundingSphere();
  return out;
}

export interface MergeStaticSubtreeOptions {
  outlineThickness?: number;
  outlineMat?: THREE.Material;
  skipSubtree?: (obj: THREE.Object3D) => boolean;
  shareGeometry?: boolean;
  skipOutline?: boolean;
}

/**
 * Merges static meshes inside `root` by material (baking opaque untextured MeshToonMaterial
 * and MeshBasicMaterial colors into vertex colors) and emits one merged position-only
 * comic outline mesh, skipping any subtree matched by `opts.skipSubtree`.
 */
export function mergeStaticSubtree(
  root: THREE.Group,
  kit: MaterialKit,
  opts: MergeStaticSubtreeOptions = {}
): void {
  const thickness = opts.outlineThickness ?? 0.018;
  const kitMaterialSet = new Set<THREE.Material>();
  for (const val of Object.values(kit)) {
    if (val instanceof THREE.Material) kitMaterialSet.add(val);
  }

  const meshes: THREE.Mesh[] = [];
  const visit = (obj: THREE.Object3D): void => {
    if (obj !== root && opts.skipSubtree?.(obj)) return;
    if (obj instanceof THREE.Mesh && !obj.userData.isOutline) {
      meshes.push(obj);
    }
    for (const child of obj.children) {
      visit(child);
    }
  };
  visit(root);

  if (meshes.length === 0) return;

  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMatrix = new THREE.Matrix4();

  const vertexToon = getSharedVertexToonMat(kit);
  const vertexBasic = getSharedVertexBasicMat(kit);

  const buckets = new Map<
    THREE.Material,
    { entries: Array<{ src: THREE.BufferGeometry; color: THREE.Color | null }>; needsVertexColor: boolean }
  >();
  const outlineParts: THREE.BufferGeometry[] = [];
  const disposableGeos = new Set<THREE.BufferGeometry>();
  const disposableMats = new Set<THREE.Material>();

  for (const mesh of meshes) {
    const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const geo = mesh.geometry;
    mesh.parent?.remove(mesh);
    if (!geo) continue;

    const pos = geo.getAttribute('position');
    if (!pos || pos.count === 0) continue;

    if (!isSharedGeometry(geo)) disposableGeos.add(geo);

    relMatrix.multiplyMatrices(invRoot, mesh.matrixWorld);

    const isTransparentBasic =
      srcMat instanceof THREE.MeshBasicMaterial && Boolean(srcMat.transparent);
    if (!opts.skipOutline && !mesh.userData.noOutline && !isTransparentBasic) {
      const outlineGeo = buildPositionOnlyOutline(geo, thickness, relMatrix);
      if (outlineGeo) outlineParts.push(outlineGeo);
    }

    let bucketMat: THREE.Material = srcMat;
    let bakeColor: THREE.Color | null = null;
    if (
      srcMat instanceof THREE.MeshToonMaterial &&
      !srcMat.map &&
      !srcMat.transparent &&
      srcMat.emissive.getHex() === 0 &&
      srcMat.side === THREE.FrontSide
    ) {
      bucketMat = vertexToon;
      bakeColor = srcMat.color;
    } else if (
      srcMat instanceof THREE.MeshBasicMaterial &&
      !srcMat.map &&
      !srcMat.transparent &&
      srcMat.side === THREE.FrontSide
    ) {
      bucketMat = vertexBasic;
      bakeColor = srcMat.color;
    }

    if (bucketMat !== srcMat) {
      if (srcMat && !kitMaterialSet.has(srcMat) && !srcMat.userData?.sharedMat) {
        disposableMats.add(srcMat);
      }
    } else if (opts.shareGeometry && srcMat && !kitMaterialSet.has(srcMat)) {
      srcMat.userData.sharedMat = true;
    }

    const baked = normalizeGeometry(geo, relMatrix);
    let bucket = buckets.get(bucketMat);
    if (!bucket) {
      bucket = { entries: [], needsVertexColor: false };
      buckets.set(bucketMat, bucket);
    }
    if (bakeColor) bucket.needsVertexColor = true;
    bucket.entries.push({ src: baked, color: bakeColor });
  }

  for (const g of disposableGeos) g.dispose();
  for (const m of disposableMats) m.dispose();

  // Prune empty non-skipped wrapper nodes left over after extracting static meshes.
  const pruneEmpty = (node: THREE.Object3D): void => {
    for (const child of [...node.children]) {
      if (opts.skipSubtree?.(child)) continue;
      pruneEmpty(child);
      if (
        !(child instanceof THREE.Mesh) &&
        !(child instanceof THREE.Line) &&
        !(child instanceof THREE.Sprite) &&
        !(child instanceof THREE.Points) &&
        child.children.length === 0
      ) {
        node.remove(child);
      }
    }
  };
  pruneEmpty(root);

  for (const [mat, bucket] of buckets) {
    const geos = bucket.entries.map((entry) => {
      if (bucket.needsVertexColor) {
        setVertexColor(entry.src, entry.color ?? new THREE.Color(0xffffff));
      }
      return entry.src;
    });
    const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    if (merged) {
      const m = new THREE.Mesh(merged, mat);
      m.userData.hasMergedOutline = true;
      if (mat === vertexBasic) m.userData.noOutline = true;
      root.add(m);
      releaseMergeInputs(geos, merged);
    } else {
      for (const g of geos) {
        const m = new THREE.Mesh(g, mat);
        m.userData.hasMergedOutline = true;
        if (mat === vertexBasic) m.userData.noOutline = true;
        root.add(m);
      }
    }
  }

  if (outlineParts.length > 0) {
    let mergedInk: THREE.BufferGeometry | null;
    if (outlineParts.length === 1) {
      mergedInk = outlineParts[0];
    } else {
      const nonIndexed = outlineParts.map((part) => {
        if (!part.index) return part;
        const ni = ownGeometry(part.toNonIndexed());
        part.dispose();
        return ni;
      });
      mergedInk = mergeGeometries(nonIndexed, false);
      releaseMergeInputs(nonIndexed, mergedInk);
    }
    if (mergedInk) {
      const inkMesh = new THREE.Mesh(mergedInk, opts.outlineMat ?? kit.outlineMat);
      inkMesh.userData.isOutline = true;
      inkMesh.userData.sharedMat = true;
      root.add(inkMesh);
    }
  }

  if (opts.shareGeometry) {
    markModelGeometryShared(root);
  }
}
