import * as THREE from 'three';
import { markSharedGeometry, ownGeometry } from './geometryOwnership.ts';
import type { MaterialKit } from './proceduralTextures.ts';

const geometryCache = new Map<string, THREE.BufferGeometry>();
const toonCache = new WeakMap<MaterialKit, Map<number, THREE.MeshToonMaterial>>();
const UP = new THREE.Vector3(0, 1, 0);
const TMP_DIR = new THREE.Vector3();

function cachedGeo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  const hit = geometryCache.get(key);
  if (hit) return hit;
  // Cached primitives are reused by every model (including named animated sub-parts), so they
  // must be flagged shared: teardown of one facility may never free them.
  const geo = markSharedGeometry(make());
  geometryCache.set(key, geo);
  return geo;
}

export const box = (w: number, h: number, d: number) =>
  cachedGeo(`box:${w}:${h}:${d}`, () => new THREE.BoxGeometry(w, h, d));
export const cyl = (rt: number, rb: number, h: number, seg = 10) =>
  cachedGeo(`cyl:${rt}:${rb}:${h}:${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg));
export const sphere = (r: number, ws = 10, hs = 8) =>
  cachedGeo(`sph:${r}:${ws}:${hs}`, () => new THREE.SphereGeometry(r, ws, hs));
export const cone = (r: number, h: number, seg = 6) =>
  cachedGeo(`cone:${r}:${h}:${seg}`, () => new THREE.ConeGeometry(r, h, seg));
export const torus = (r: number, t: number, rs = 6, ts = 12, arc = Math.PI * 2) =>
  cachedGeo(`tor:${r}:${t}:${rs}:${ts}:${arc}`, () => new THREE.TorusGeometry(r, t, rs, ts, arc));
export const dodeca = (r: number, detail = 0) =>
  cachedGeo(`dod:${r}:${detail}`, () => new THREE.DodecahedronGeometry(r, detail));
export const octa = (r: number, detail = 0) =>
  cachedGeo(`oct:${r}:${detail}`, () => new THREE.OctahedronGeometry(r, detail));

export function toonColor(kit: MaterialKit, color: number): THREE.MeshToonMaterial {
  let byColor = toonCache.get(kit);
  if (!byColor) {
    byColor = new Map();
    toonCache.set(kit, byColor);
  }
  const hit = byColor.get(color);
  if (hit) return hit;
  const mat = new THREE.MeshToonMaterial({ color, gradientMap: kit.toonGradient });
  mat.userData.sharedMat = true;
  byColor.set(color, mat);
  return mat;
}

export interface PartOpts {
  name?: string;
  noOutline?: boolean;
}

export function add(
  root: THREE.Group,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  opts: PartOpts = {}
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  if (opts.name) mesh.name = opts.name;
  if (opts.noOutline) mesh.userData.noOutline = true;
  root.add(mesh);
  return mesh;
}

export function addDirected(
  root: THREE.Group,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  center: THREE.Vector3,
  dir: THREE.Vector3,
  opts: PartOpts = {}
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(center);
  TMP_DIR.copy(dir).normalize();
  mesh.quaternion.setFromUnitVectors(UP, TMP_DIR);
  if (opts.name) mesh.name = opts.name;
  if (opts.noOutline) mesh.userData.noOutline = true;
  root.add(mesh);
  return mesh;
}

export function expandNormals(geo: THREE.BufferGeometry, thickness: number): THREE.BufferGeometry {
  // The expanded shell belongs to the model being built, never to the shared source primitive.
  const out = ownGeometry(geo.clone());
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
