import type * as THREE from 'three';

/** Folds one number into a 32-bit FNV-style hash. Quantised to millimetres so float jitter is ignored. */
function mix(h: number, v: number): number {
  return Math.imul(h ^ (Math.round(v * 1000) | 0), 16777619) >>> 0;
}

/**
 * Allocation-free fingerprint of everything that casts into the cached static shadow map:
 * which building/wall meshes exist (by id, so a GLB swap counts), where they stand, wall yaw,
 * and whether a building is still under scaffolding. It runs every frame, so it must not build
 * strings or arrays the way the first version did.
 */
export function shelterShadowSignature(
  buildings: Iterable<{ mesh: THREE.Object3D; constructionFrame: THREE.Object3D }>,
  walls: Iterable<{ mesh: THREE.Object3D }>
): number {
  let h = 2166136261;
  let n = 0;
  for (const { mesh, constructionFrame } of buildings) {
    h = mix(h, mesh.id);
    h = mix(h, mesh.position.x);
    h = mix(h, mesh.position.z);
    h = mix(h, constructionFrame.visible ? 1 : 0);
    // A fishing net's crane turns towards the water; it re-casts once it has arrived.
    h = mix(h, Number(mesh.userData.shadowTurn ?? 0));
    n++;
  }
  h = mix(h, -1);
  for (const { mesh } of walls) {
    h = mix(h, mesh.id);
    h = mix(h, mesh.position.x);
    h = mix(h, mesh.position.z);
    h = mix(h, mesh.rotation.y);
    n++;
  }
  return mix(h, n);
}
