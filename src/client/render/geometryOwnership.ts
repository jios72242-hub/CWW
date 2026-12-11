import * as THREE from 'three';

/**
 * Ownership rules for procedural model geometry.
 *
 * Model builders reuse a process-wide cache of primitive geometries (boxes, cylinders, tubes, …)
 * and hand those very instances to meshes, including named animated sub-parts such as
 * `spinner`, `pulse`, `jaw`, `radar` or `turbine`. Teardown therefore has to tell a shared
 * primitive apart from geometry that a single model owns; otherwise demolishing or upgrading one
 * facility frees buffers that every other facility still renders with.
 *
 * The canonical flag is `geometry.userData.sharedGeo`. `disposeObject3D` additionally honours a
 * legacy mesh-level `userData.sharedGeo` so older call sites keep working.
 */

/** Flags a geometry as a process-wide shared primitive that must survive model teardown. */
export function markSharedGeometry<T extends THREE.BufferGeometry>(geo: T): T {
  geo.userData = { ...(geo.userData ?? {}), sharedGeo: true };
  return geo;
}

export function isSharedGeometry(geo: THREE.BufferGeometry | null | undefined): boolean {
  return !!geo && geo.userData?.sharedGeo === true;
}

/**
 * Gives a derived geometry its own `userData` bag without the shared flag.
 *
 * `BufferGeometry.clone()` copies `userData` from the source, so a clone of a shared primitive
 * would otherwise inherit `sharedGeo` and never be released by teardown.
 */
export function ownGeometry<T extends THREE.BufferGeometry>(geo: T): T {
  if (geo.userData?.sharedGeo) {
    const { sharedGeo: _shared, ...rest } = geo.userData;
    geo.userData = { ...rest };
  }
  return geo;
}

/** Non-indexed private copy of `geo`, ready to be baked into one specific model. */
export function bakeGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  return ownGeometry(geo.index ? geo.toNonIndexed() : geo.clone());
}

/**
 * Releases the temporary inputs of a merge: everything except the geometry that ended up on a
 * mesh (`merged`) and anything flagged as shared. Pass `null` when the merge failed so every
 * input is released.
 */
export function releaseMergeInputs(
  geos: readonly THREE.BufferGeometry[],
  merged: THREE.BufferGeometry | null
): void {
  for (const g of geos) {
    if (g === merged || isSharedGeometry(g)) continue;
    g.dispose();
  }
}

/**
 * Flags every geometry of a finished model as shared and returns the ones that were not shared
 * before.
 *
 * Finished models are kept as read-only prototypes (see buildingModels.ts / wallModels.ts) and
 * every further instance is a clone that references the very same buffers, so teardown of one
 * instance must never free them. The returned list is what the prototype itself owns and what a
 * cache release has to dispose.
 */
export function markModelGeometryShared(root: THREE.Object3D): THREE.BufferGeometry[] {
  const newlyShared: THREE.BufferGeometry[] = [];
  root.traverse((obj) => {
    const geo = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!geo || isSharedGeometry(geo)) return;
    markSharedGeometry(geo);
    newlyShared.push(geo);
  });
  return newlyShared;
}

/**
 * Deep clone of a prototype model: every node (and therefore every animated sub-part) is a new
 * object, while geometry and materials stay shared with the prototype and all other instances.
 */
export function cloneSharedModel<T extends THREE.Object3D>(prototype: T): T {
  return prototype.clone(true) as T;
}

/**
 * Frees the GPU resources of a detached model subtree.
 * Shared primitives, prototype geometry, kit materials and `sharedMat` materials are left untouched.
 */
export function disposeObject3D(
  root: THREE.Object3D,
  kitMaterials?: ReadonlySet<THREE.Material>
): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    const geo = mesh.geometry as THREE.BufferGeometry | undefined;
    if (geo && !isSharedGeometry(geo) && mesh.userData?.sharedGeo !== true) {
      geo.dispose();
    }
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (!mat || mesh.userData?.sharedMat) return;
    if (Array.isArray(mat)) {
      for (const m of mat) {
        if (m && !kitMaterials?.has(m) && !m.userData?.sharedMat) m.dispose();
      }
    } else if (!kitMaterials?.has(mat) && !mat.userData?.sharedMat) {
      mat.dispose();
    }
  });
}
