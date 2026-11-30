import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MaterialKit } from './proceduralTextures.ts';
import { toonColor } from './buildingModels.ts';

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Flotsam left by the flood: planks, barrels, bottles and tyres drifting outside the raft.
 * All pieces are merged by material so the whole field costs a handful of draw calls.
 */
export function createFloodDebris(kit: MaterialKit): THREE.Group {
  const root = new THREE.Group();
  root.name = 'flood-debris';
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const box = new THREE.BoxGeometry(1, 1, 1);
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 7);
  const torus = new THREE.TorusGeometry(1, 0.32, 5, 12);
  const foamRing = new THREE.RingGeometry(0.55, 0.78, 12);
  const foamMat = new THREE.MeshBasicMaterial({
    color: 0xc7ddd4,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide
  });

  const push = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rx: number,
    ry: number,
    rz: number
  ): void => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    mesh.scale.set(sx, sy, sz);
    mesh.updateMatrix();
    const list = buckets.get(mat) ?? [];
    const copy = geo.clone();
    copy.applyMatrix4(mesh.matrix);
    list.push(copy);
    buckets.set(mat, list);
  };

  const foam = (x: number, z: number, scale: number): void => {
    push(foamRing, foamMat, x, 0.012, z, scale, 1, scale, -Math.PI / 2, 0, 0);
  };

  const wood = toonColor(kit, 0x745b45);
  const darkWood = toonColor(kit, 0x514437);
  const fadedWood = toonColor(kit, 0x8b7254);
  const plastic = toonColor(kit, 0x7f948a);
  const rust = toonColor(kit, 0x9a6543);
  const bone = toonColor(kit, 0xd5dfd8);

  for (let i = 0; i < 18; i++) {
    const a = hash(i + 1) * Math.PI * 2;
    const r = 8 + hash(i + 41) * 14;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (Math.abs(x) < 6.4 && Math.abs(z) < 6.4) continue;
    const len = 0.6 + hash(i + 91) * 1.1;
    const mat = i % 3 === 0 ? darkWood : i % 3 === 1 ? wood : fadedWood;
    push(
      box,
      mat,
      x,
      0.03 + hash(i + 17) * 0.02,
      z,
      len,
      0.06,
      0.14 + hash(i + 33) * 0.14,
      (hash(i + 51) - 0.5) * 0.12,
      (hash(i + 61) * Math.PI),
      (hash(i + 71) - 0.5) * 0.1
    );
    foam(x, z, len * 0.72);
  }

  for (let i = 0; i < 6; i++) {
    const a = hash(i + 201) * Math.PI * 2;
    const r = 7.5 + hash(i + 211) * 13;
    push(
      cylinder,
      i % 2 === 0 ? rust : plastic,
      Math.cos(a) * r,
      0.13,
      Math.sin(a) * r,
      0.18,
      0.42,
      0.18,
      Math.PI / 2,
      hash(i + 221) * Math.PI,
      0
    );
    push(
      cylinder,
      darkWood,
      Math.cos(a) * r,
      0.16,
      Math.sin(a) * r,
      0.04,
      0.46,
      0.26,
      Math.PI / 2,
      hash(i + 221) * Math.PI,
      0
    );
    foam(Math.cos(a) * r, Math.sin(a) * r, 0.48);
  }

  for (let i = 0; i < 10; i++) {
    const a = hash(i + 301) * Math.PI * 2;
    const r = 7 + hash(i + 311) * 15;
    push(
      cylinder,
      i % 3 === 0 ? rust : bone,
      Math.cos(a) * r,
      0.08,
      Math.sin(a) * r,
      0.06,
      0.16,
      0.06,
      Math.PI / 2,
      hash(i + 321) * Math.PI,
      0
    );
    foam(Math.cos(a) * r, Math.sin(a) * r, 0.24);
  }

  for (let i = 0; i < 5; i++) {
    const a = hash(i + 401) * Math.PI * 2;
    const r = 8 + hash(i + 411) * 12;
    push(
      torus,
      darkWood,
      Math.cos(a) * r,
      0.09,
      Math.sin(a) * r,
      0.26,
      0.12,
      0.26,
      Math.PI / 2,
      hash(i + 421) * Math.PI,
      0
    );
    foam(Math.cos(a) * r, Math.sin(a) * r, 0.55);
  }

  for (const [mat, geos] of buckets) {
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.frustumCulled = false;
    root.add(mesh);
  }
  return root;
}
