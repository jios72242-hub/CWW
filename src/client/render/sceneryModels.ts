import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MaterialKit } from './proceduralTextures.ts';

/** Static comic scenery is batched by material, including one merged ink-outline shell. */
function finalizeStatic(root: THREE.Group, kit: MaterialKit): THREE.Group {
  root.updateMatrixWorld(true);
  const inverseRoot = root.matrixWorld.clone().invert();
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const outlines: THREE.BufferGeometry[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geo = (obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone()) as THREE.BufferGeometry;
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverseRoot, obj.matrixWorld));
    const list = buckets.get(obj.material as THREE.Material) ?? [];
    list.push(geo);
    buckets.set(obj.material as THREE.Material, list);
    if (obj.userData.noOutline) return;
    const ink = geo.clone();
    const pos = ink.getAttribute('position');
    const nrm = ink.getAttribute('normal');
    if (pos && nrm) {
      for (let i = 0; i < pos.count; i++) {
        pos.setXYZ(i, pos.getX(i) + nrm.getX(i) * 0.026, pos.getY(i) + nrm.getY(i) * 0.026, pos.getZ(i) + nrm.getZ(i) * 0.026);
      }
      outlines.push(ink);
    }
  });

  const baked = new THREE.Group();
  for (const [mat, geos] of buckets) {
    const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    if (merged) baked.add(new THREE.Mesh(merged, mat));
  }
  if (outlines.length) {
    const mergedInk = mergeGeometries(outlines, false);
    if (mergedInk) baked.add(new THREE.Mesh(mergedInk, kit.outlineMat));
  }
  return baked;
}

function toon(kit: MaterialKit, color: number): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({ color, gradientMap: kit.toonGradient });
}

function part(
  root: THREE.Group,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  root.add(m);
  return m;
}

/**
 * The shelter's silhouette follows the supplied concept: patchwork timber hut, pitched scrap
 * roof, blue roof tank, exposed pipework, drying fish and a tiny working dock.
 */
export function createShelterWorkshopModel(kit: MaterialKit): THREE.Group {
  const g = new THREE.Group();
  const woodLight = toon(kit, 0xdca45f);
  const woodDark = toon(kit, 0x7c4826);
  const teal = toon(kit, 0x287d83);
  const cloth = toon(kit, 0xe7c98e);
  const dark = toon(kit, 0x172b33);
  const fishMat = toon(kit, 0x9ac6c4);

  // Small rear dock: it is scenery, never a hidden gameplay tile.
  for (let i = 0; i < 8; i++) {
    part(g, new THREE.BoxGeometry(0.54, 0.18, 3.8), i % 3 === 0 ? kit.woodTrim : kit.woodDeck, -1.9 + i * 0.54, 0.18, 0.1);
  }
  for (const x of [-1.8, 1.8]) for (const z of [-1.35, 1.35]) {
    part(g, new THREE.CylinderGeometry(0.36, 0.36, 1.25, 10), x < 0 ? kit.barrelBlue : kit.hullRed, x, -0.42, z, Math.PI / 2);
    part(g, new THREE.TorusGeometry(0.36, 0.035, 5, 10), kit.darkSteel, x, -0.42, z + 0.38);
  }

  // Timber cabin with individually readable wall planks and a deep doorway.
  part(g, new THREE.BoxGeometry(3.65, 2.35, 2.7), woodDark, 0, 1.55, -0.18);
  for (let i = 0; i < 9; i++) {
    const x = -1.6 + i * 0.4;
    if (i !== 3 && i !== 4) part(g, new THREE.BoxGeometry(0.36, 2.12, 0.12), i % 2 ? woodLight : kit.woodDeck, x, 1.55, 1.22);
  }
  for (let i = 0; i < 7; i++) {
    part(g, new THREE.BoxGeometry(0.1, 2.05, 0.34), i % 2 ? kit.woodDeck : woodLight, -1.83, 1.54, -1.18 + i * 0.39);
    part(g, new THREE.BoxGeometry(0.1, 2.05, 0.34), i % 2 ? woodLight : kit.woodDeck, 1.83, 1.54, -1.18 + i * 0.39);
  }
  part(g, new THREE.BoxGeometry(0.83, 1.75, 0.12), dark, -0.42, 1.18, 1.31);
  part(g, new THREE.BoxGeometry(0.68, 1.55, 0.1), teal, -0.42, 1.13, 1.39);
  part(g, new THREE.SphereGeometry(0.055, 8, 6), kit.brassGold, -0.17, 1.18, 1.48);
  for (const x of [-0.91, 0.07]) part(g, new THREE.BoxGeometry(0.12, 1.98, 0.18), woodLight, x, 1.3, 1.39);
  part(g, new THREE.BoxGeometry(1.12, 0.14, 0.2), woodLight, -0.42, 2.26, 1.39);

  // Window, frame, shutters and cloth awning.
  part(g, new THREE.BoxGeometry(0.92, 0.78, 0.12), dark, 0.95, 1.72, 1.33);
  part(g, new THREE.BoxGeometry(0.68, 0.55, 0.08), kit.glassCyan, 0.95, 1.72, 1.41);
  for (const x of [0.42, 1.48]) part(g, new THREE.BoxGeometry(0.16, 0.9, 0.12), woodLight, x, 1.72, 1.43, 0, 0, x < 1 ? -0.16 : 0.16);
  part(g, new THREE.BoxGeometry(1.28, 0.12, 0.12), woodLight, 0.95, 1.28, 1.43);
  part(g, new THREE.BoxGeometry(1.5, 0.09, 0.9), cloth, 0.88, 2.35, 1.66, -0.18);
  for (const x of [0.22, 1.54]) part(g, new THREE.CylinderGeometry(0.035, 0.045, 1.15, 7), kit.woodTrim, x, 1.77, 1.98, 0.12);

  // Two oversized pitched roof slabs with scrap-metal repairs and ridge cap.
  part(g, new THREE.BoxGeometry(2.48, 0.16, 3.55), kit.woodDeck, -0.94, 3.05, -0.12, 0, 0, -0.55);
  part(g, new THREE.BoxGeometry(2.48, 0.16, 3.55), woodLight, 0.94, 3.05, -0.12, 0, 0, 0.55);
  part(g, new THREE.CylinderGeometry(0.12, 0.12, 3.65, 8), kit.woodTrim, 0, 3.72, -0.12, Math.PI / 2);
  part(g, new THREE.BoxGeometry(1.12, 0.05, 1.1), kit.rustIron, -1.0, 3.19, 0.45, 0, 0, -0.55);
  part(g, new THREE.BoxGeometry(0.82, 0.055, 0.72), teal, 1.18, 3.03, -0.65, 0, 0, 0.55);
  for (const z of [-1.5, 1.3]) part(g, new THREE.BoxGeometry(4.35, 0.14, 0.14), kit.woodTrim, 0, 2.47, z);

  // Blue water tank, chimney, antenna and visible pipe network.
  part(g, new THREE.CylinderGeometry(0.48, 0.48, 1.05, 12), kit.barrelBlue, 1.2, 4.02, -0.65);
  for (const y of [3.65, 4.34]) part(g, new THREE.TorusGeometry(0.49, 0.035, 6, 12), kit.darkSteel, 1.2, y, -0.65, Math.PI / 2);
  part(g, new THREE.CylinderGeometry(0.1, 0.1, 1.45, 8), kit.rustIron, -1.35, 3.8, -0.9);
  part(g, new THREE.CylinderGeometry(0.16, 0.16, 0.22, 8), kit.darkSteel, -1.35, 4.52, -0.9);
  part(g, new THREE.CylinderGeometry(0.035, 0.045, 2.1, 7), kit.darkSteel, -0.2, 4.65, -0.85);
  part(g, new THREE.BoxGeometry(1.25, 0.045, 0.045), kit.darkSteel, -0.2, 5.3, -0.85, 0, 0, -0.12);
  part(g, new THREE.BoxGeometry(0.75, 0.04, 0.04), kit.darkSteel, -0.2, 4.93, -0.85, 0, 0, 0.15);
  part(g, new THREE.CylinderGeometry(0.07, 0.07, 2.7, 8), kit.steel, 2.03, 2.15, -0.7);
  part(g, new THREE.CylinderGeometry(0.07, 0.07, 1.8, 8), kit.steel, 2.03, 3.46, 0.15, Math.PI / 2);
  part(g, new THREE.TorusGeometry(0.18, 0.035, 6, 12), kit.copper, 2.03, 2.2, 0.15, 0, Math.PI / 2);

  // Drying rack, three fish, rope, crates and a life ring make the dock feel inhabited.
  for (const z of [-0.8, 1.05]) part(g, new THREE.CylinderGeometry(0.055, 0.075, 2.05, 7), kit.woodTrim, -2.42, 1.3, z);
  part(g, new THREE.CylinderGeometry(0.035, 0.035, 1.9, 7), kit.ropeTan, -2.42, 2.12, 0.12, Math.PI / 2);
  for (let i = 0; i < 3; i++) {
    part(g, new THREE.CylinderGeometry(0.012, 0.012, 0.35, 5), kit.ropeTan, -2.42, 1.92, -0.5 + i * 0.58);
    part(g, new THREE.ConeGeometry(0.15, 0.58, 7), fishMat, -2.42, 1.52, -0.5 + i * 0.58, 0, 0, Math.PI);
    part(g, new THREE.ConeGeometry(0.13, 0.22, 3), fishMat, -2.42, 1.86, -0.5 + i * 0.58, 0, 0, Math.PI);
  }
  part(g, new THREE.BoxGeometry(0.72, 0.62, 0.72), kit.woodTrim, 2.25, 0.63, 0.85, 0, 0.18);
  part(g, new THREE.TorusGeometry(0.38, 0.11, 7, 16), kit.hullRed, -1.45, 1.55, 1.5);
  part(g, new THREE.TorusGeometry(0.39, 0.025, 5, 16), kit.ceramicWhite, -1.45, 1.55, 1.52);

  return finalizeStatic(g, kit);
}

/** A moored red utility boat echoes the hero image and makes the shelter readable at a glance. */
export function createMooredBoatModel(kit: MaterialKit): THREE.Group {
  const g = new THREE.Group();
  const hullGeo = new THREE.CylinderGeometry(1.42, 1.08, 0.82, 20, 1, true);
  hullGeo.scale(0.82, 1, 1.35);
  part(g, hullGeo, kit.hullRed, 0, 0.05, 0);

  const innerCeramic = new THREE.MeshToonMaterial({
    color: 0xf7efe1,
    gradientMap: kit.toonGradient,
    side: THREE.BackSide
  });
  const innerGeo = new THREE.CylinderGeometry(1.34, 1.01, 0.78, 20, 1, true);
  innerGeo.scale(0.82, 1, 1.35);
  const inner = part(g, innerGeo, innerCeramic, 0, 0.06, 0);
  inner.userData.noOutline = true;

  const bottomGeo = new THREE.CircleGeometry(1.06, 18);
  bottomGeo.rotateX(-Math.PI / 2);
  bottomGeo.scale(0.82, 1, 1.35);
  const bottom = part(g, bottomGeo, innerCeramic, 0, -0.32, 0);
  bottom.userData.noOutline = true;

  const rim = part(g, new THREE.TorusGeometry(1.39, 0.14, 7, 22), kit.ceramicWhite, 0, 0.48, 0, Math.PI / 2);
  rim.scale.set(0.82, 1.35, 1);

  for (let i = -2; i <= 2; i++) {
    const len = i === 0 ? 2.3 : Math.abs(i) === 1 ? 2.1 : 1.72;
    part(g, new THREE.BoxGeometry(0.3, 0.07, len), kit.woodDeck, i * 0.34, 0.14, 0.03);
  }
  part(g, new THREE.BoxGeometry(1.35, 0.09, 0.36), kit.woodTrim, 0, 0.32, -0.74);
  part(g, new THREE.BoxGeometry(0.82, 0.46, 0.5), kit.rustIron, 0, 0.46, -0.82);
  part(g, new THREE.TorusGeometry(0.16, 0.035, 6, 12), kit.brassGold, 0.2, 0.78, -0.88);
  part(g, new THREE.CylinderGeometry(0.28, 0.28, 0.72, 12), kit.ropeTan, 0, 0.74, 0.68, 0, 0, Math.PI / 2);
  for (const x of [-0.42, 0.42]) part(g, new THREE.CylinderGeometry(0.36, 0.36, 0.08, 12), kit.steel, x, 0.74, 0.68, 0, 0, Math.PI / 2);
  part(g, new THREE.BoxGeometry(0.46, 0.58, 0.45), kit.darkSteel, 0, 0.54, -1.78);
  for (const x of [-1.18, 1.18]) part(g, new THREE.CapsuleGeometry(0.13, 0.42, 3, 7), kit.darkSteel, x, 0.12, 0.05);
  part(g, new THREE.TorusGeometry(0.3, 0.07, 6, 14, Math.PI), kit.darkSteel, -1.08, -0.12, 0.95, 0, 0, Math.PI);
  return finalizeStatic(g, kit);
}
