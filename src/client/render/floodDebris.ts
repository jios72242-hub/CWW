import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MaterialKit } from './proceduralTextures.ts';
import { getSharedVertexToonMat } from './meshBatching.ts';

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function bakeVertexColor(geo: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  if (nonIdx !== geo) geo.dispose();
  const pos = nonIdx.getAttribute('position');
  if (pos) {
    const arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      arr[i * 3] = color.r;
      arr[i * 3 + 1] = color.g;
      arr[i * 3 + 2] = color.b;
    }
    nonIdx.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3));
  }
  return nonIdx;
}

/**
 * Flotsam left by the flood: planks, barrels, bottles and tyres drifting outside the raft.
 * Opaque pieces are batched into a single vertex-colored mesh and foam into one translucent mesh.
 */
export function createFloodDebris(kit: MaterialKit): THREE.Group {
  const root = new THREE.Group();
  root.name = 'flood-debris';
  const opaqueGeos: THREE.BufferGeometry[] = [];
  const foamGeos: THREE.BufferGeometry[] = [];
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

  const dummy = new THREE.Object3D();
  const pushOpaque = (
    geo: THREE.BufferGeometry,
    hex: number,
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
    dummy.position.set(x, y, z);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    const copy = bakeVertexColor(geo.clone().applyMatrix4(dummy.matrix), new THREE.Color(hex));
    opaqueGeos.push(copy);
  };

  const foam = (x: number, z: number, scale: number): void => {
    dummy.position.set(x, 0.012, z);
    dummy.rotation.set(-Math.PI / 2, 0, 0);
    dummy.scale.set(scale, 1, scale);
    dummy.updateMatrix();
    foamGeos.push(foamRing.clone().applyMatrix4(dummy.matrix));
  };

  const woodHex = 0x745b45;
  const darkWoodHex = 0x514437;
  const fadedWoodHex = 0x8b7254;
  const plasticHex = 0x7f948a;
  const rustHex = 0x9a6543;
  const boneHex = 0xd5dfd8;

  for (let i = 0; i < 18; i++) {
    const a = hash(i + 1) * Math.PI * 2;
    const r = 8 + hash(i + 41) * 14;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (Math.abs(x) < 6.4 && Math.abs(z) < 6.4) continue;
    const len = 0.6 + hash(i + 91) * 1.1;
    const mat = i % 3 === 0 ? darkWoodHex : i % 3 === 1 ? woodHex : fadedWoodHex;
    pushOpaque(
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
    pushOpaque(
      cylinder,
      i % 2 === 0 ? rustHex : plasticHex,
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
    pushOpaque(
      cylinder,
      darkWoodHex,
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
    pushOpaque(
      cylinder,
      i % 3 === 0 ? rustHex : boneHex,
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
    pushOpaque(
      torus,
      darkWoodHex,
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

  box.dispose();
  cylinder.dispose();
  torus.dispose();
  foamRing.dispose();

  if (opaqueGeos.length > 0) {
    const mergedOpaque = opaqueGeos.length === 1 ? opaqueGeos[0] : mergeGeometries(opaqueGeos, false);
    if (mergedOpaque) {
      const mesh = new THREE.Mesh(mergedOpaque, getSharedVertexToonMat(kit));
      mesh.frustumCulled = false;
      root.add(mesh);
    }
    for (const g of opaqueGeos) {
      if (g !== mergedOpaque) g.dispose();
    }
  }

  if (foamGeos.length > 0) {
    const mergedFoam = foamGeos.length === 1 ? foamGeos[0] : mergeGeometries(foamGeos, false);
    if (mergedFoam) {
      const mesh = new THREE.Mesh(mergedFoam, foamMat);
      mesh.frustumCulled = false;
      root.add(mesh);
    } else {
      foamMat.dispose();
    }
    for (const g of foamGeos) {
      if (g !== mergedFoam) g.dispose();
    }
  } else {
    foamMat.dispose();
  }
  return root;
}
