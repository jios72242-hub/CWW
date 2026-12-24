import * as THREE from 'three';

/**
 * Layer the camera (and the shadow camera) never renders. A source mesh that is drawn through a
 * batch is moved here, so its scene-graph node keeps animating, toggling `visible` and updating
 * `matrixWorld` exactly as before, but only the batch issues a draw call.
 */
export const BATCHED_SOURCE_LAYER = 31;

interface Batch {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  inst: THREE.InstancedMesh;
  capacity: number;
  count: number;
  lastCount: number;
  prevMatrices: Float32Array;
  dirty: boolean;
}

interface Part {
  mesh: THREE.Mesh;
  batch: Batch;
}

const tmpSphere = new THREE.Sphere();

/**
 * Whether a mesh of a building model can share an instanced draw with identical parts of other
 * buildings. Only marine GLB parts qualify: their geometry and material are shared between all
 * clones of a template (`sharedGeo` / `sharedMat`), and their materials are built-in standard
 * materials whose shader patches handle `USE_INSTANCING`. Transparent parts stay individual so
 * three.js can still sort them back to front, unless their material says it copes with any order
 * (`batchable`: faint sheets that write no depth and carry a fixed render order).
 */
export function isBatchablePart(obj: THREE.Object3D): obj is THREE.Mesh {
  const mesh = obj as THREE.Mesh;
  if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) {
    return false;
  }
  const mat = mesh.material;
  if (Array.isArray(mat) || mat.userData.sharedMat !== true) return false;
  if (mat.userData.batchable !== true && (!(mat instanceof THREE.MeshStandardMaterial) || mat.transparent)) return false;
  return mesh.geometry.userData.sharedGeo === true && mesh.morphTargetInfluences === undefined;
}

/**
 * Draws identical parts of many building models with one InstancedMesh per geometry+material pair.
 * A late-game raft has ~400 building meshes but only ~110 distinct pairs, so this cuts the shelter
 * draw calls (the main CPU cost of a frame on phones) by more than half.
 *
 * Usage per frame: update world matrices, then `sync(roots, camera)`, then render.
 */
export class PartBatcher {
  public readonly group = new THREE.Group();
  private batches = new Map<string, Batch>();
  private partsByRoot = new WeakMap<THREE.Object3D, Part[]>();
  private frustum = new THREE.Frustum();
  private projView = new THREE.Matrix4();

  constructor() {
    this.group.name = 'partBatches';
  }

  /** Number of batches that drew at least one instance in the last sync. */
  public get activeBatchCount(): number {
    let n = 0;
    for (const b of this.batches.values()) if (b.count > 0) n++;
    return n;
  }

  private partsFor(root: THREE.Object3D, rootIsMarine: boolean): Part[] {
    let parts = this.partsByRoot.get(root);
    if (parts) return parts;
    parts = [];
    if (rootIsMarine) {
      root.traverse((obj) => {
        if (!isBatchablePart(obj)) return;
        obj.layers.set(BATCHED_SOURCE_LAYER);
        parts!.push({ mesh: obj, batch: this.batchFor(obj) });
      });
    }
    this.partsByRoot.set(root, parts);
    return parts;
  }

  private batchFor(mesh: THREE.Mesh): Batch {
    const material = mesh.material as THREE.Material;
    const key = `${mesh.geometry.uuid}|${material.uuid}`;
    let batch = this.batches.get(key);
    if (!batch) {
      batch = {
        geometry: mesh.geometry,
        material,
        inst: this.makeInst(mesh.geometry, material, 8, mesh),
        capacity: 8,
        count: 0,
        lastCount: -1,
        prevMatrices: new Float32Array(8 * 16),
        dirty: true
      };
      this.batches.set(key, batch);
    }
    return batch;
  }

  private makeInst(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    capacity: number,
    like: THREE.Mesh
  ): THREE.InstancedMesh {
    const inst = new THREE.InstancedMesh(geometry, material, capacity);
    inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    inst.count = 0;
    inst.visible = false;
    // Instances are culled one by one in sync(); a stale whole-batch bounding sphere must not.
    inst.frustumCulled = false;
    inst.castShadow = like.castShadow;
    inst.receiveShadow = like.receiveShadow;
    inst.renderOrder = like.renderOrder;
    inst.name = `batch:${like.name}`;
    this.group.add(inst);
    return inst;
  }

  private grow(batch: Batch): void {
    const old = batch.inst;
    const capacity = batch.capacity * 2;
    const inst = this.makeInst(batch.geometry, batch.material, capacity, old as unknown as THREE.Mesh);
    inst.castShadow = old.castShadow;
    inst.receiveShadow = old.receiveShadow;
    (inst.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    this.group.remove(old);
    old.dispose();
    const nextPrev = new Float32Array(capacity * 16);
    nextPrev.set(batch.prevMatrices);
    batch.prevMatrices = nextPrev;
    batch.inst = inst;
    batch.capacity = capacity;
    batch.dirty = true;
  }

  /**
   * Rebuilds every batch from the current building roots. World matrices must already be up to date.
   * Skips GPU `instanceMatrix` uploads for batches whose visible instance count and matrices are
   * unchanged from the previous frame.
   * @param roots  building model roots currently in the scene
   * @param camera when given, instances outside its frustum are skipped; pass null on frames that
   *               re-render the cached shadow map so off-screen casters still land in it
   */
  public sync(roots: Iterable<THREE.Object3D>, camera: THREE.Camera | null): void {
    for (const b of this.batches.values()) {
      b.count = 0;
      b.dirty = false;
    }
    if (camera) {
      this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projView);
    }
    for (const root of roots) {
      const parts = this.partsFor(root, root.userData.marineRevision === 1);
      if (parts.length === 0 || !isShown(root)) continue;
      for (const { mesh, batch } of parts) {
        if (!isShownWithin(mesh, root)) continue;
        if (camera) {
          const geo = mesh.geometry;
          if (!geo.boundingSphere) geo.computeBoundingSphere();
          tmpSphere.copy(geo.boundingSphere!).applyMatrix4(mesh.matrixWorld);
          if (!this.frustum.intersectsSphere(tmpSphere)) continue;
        }
        if (batch.count >= batch.capacity) this.grow(batch);
        const idx = batch.count++;
        const offset = idx * 16;
        const elems = mesh.matrixWorld.elements;
        const prev = batch.prevMatrices;
        if (!batch.dirty && idx < batch.lastCount) {
          for (let i = 0; i < 16; i++) {
            if (Math.abs(prev[offset + i] - elems[i]) > 1e-6) {
              batch.dirty = true;
              break;
            }
          }
        } else {
          batch.dirty = true;
        }
        if (batch.dirty) {
          batch.inst.setMatrixAt(idx, mesh.matrixWorld);
          for (let i = 0; i < 16; i++) prev[offset + i] = elems[i];
        }
      }
    }
    for (const b of this.batches.values()) {
      if (b.count !== b.lastCount) b.dirty = true;
      b.inst.count = b.count;
      b.inst.visible = b.count > 0;
      if (b.dirty && b.count > 0) {
        b.inst.instanceMatrix.clearUpdateRanges();
        b.inst.instanceMatrix.addUpdateRange(0, b.count * 16);
        b.inst.instanceMatrix.needsUpdate = true;
      }
      b.lastCount = b.count;
    }
  }

  /** Disposes the instance buffers only: geometries and materials belong to the model cache. */
  public dispose(): void {
    for (const b of this.batches.values()) {
      this.group.remove(b.inst);
      b.inst.dispose();
    }
    this.batches.clear();
    this.partsByRoot = new WeakMap();
  }
}

/** The object and every ancestor up to the scene are visible (and it is attached at all). */
function isShown(obj: THREE.Object3D): boolean {
  let o: THREE.Object3D | null = obj;
  while (o) {
    if (!o.visible) return false;
    if (!o.parent) return (o as THREE.Scene).isScene === true;
    o = o.parent;
  }
  return false;
}

function isShownWithin(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o && o !== root; o = o.parent) {
    if (!o.visible) return false;
  }
  return true;
}
