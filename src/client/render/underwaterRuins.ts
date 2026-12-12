import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MaterialKit } from './proceduralTextures.ts';
import { toonColor } from './primitiveHelpers.ts';

function hash(n: number): number {
  const x = Math.sin(n * 91.7 + 17.3) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * A drifting field of sunken city blocks for the dive view. The group follows the player
 * horizontally so a small, merged asset set can suggest a continuous drowned district
 * without filling the whole map with draw calls.
 */
export function createUnderwaterRuins(kit: MaterialKit): THREE.Group {
  const root = new THREE.Group();
  root.name = 'underwater-ruins';
  const concrete = toonColor(kit, 0x2b5960);
  const darkConcrete = toonColor(kit, 0x183d45);
  const rust = toonColor(kit, 0x6f4634);
  const glass = toonColor(kit, 0x0b2a33);
  const road = toonColor(kit, 0x1d454d);
  const weed = toonColor(kit, 0x2f5b3d);
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 7);

  const put = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rx = 0,
    ry = 0,
    rz = 0
  ): void => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    mesh.scale.set(sx, sy, sz);
    mesh.updateMatrix();
    const copy = geo.clone();
    copy.applyMatrix4(mesh.matrix);
    const list = buckets.get(mat) ?? [];
    list.push(copy);
    buckets.set(mat, list);
  };

  const clusters: Array<[number, number, number]> = [
    [-27, -25, -17],
    [25, -26, -23],
    [-36, -27, -31],
    [34, -24, -13],
    [5, -28, -42],
    [-15, -26, -39]
  ];

  // Drowned street bed: a dark shelf beneath the towers, with broken road strips so the city
  // reads as a place rather than isolated boxes suspended in the water column.
  put(unitBox, road, 0, -29, 0, 110, 0.35, 110, 0, 0, 0);
  put(unitBox, darkConcrete, -8, -28.7, 6, 70, 0.18, 5.5, 0, 0.12, 0);
  put(unitBox, darkConcrete, 10, -28.7, -8, 5.5, 0.18, 64, 0, -0.08, 0);
  for (let i = 0; i < 10; i++) {
    put(unitBox, darkConcrete, -40 + i * 9, -28.65, 6, 0.35, 0.1, 5.5, 0, 0.12, 0);
  }

  for (let c = 0; c < clusters.length; c++) {    const [cx, cy, cz] = clusters[c];
    const rot = (hash(c + 1) - 0.5) * 0.18;
    const s = 0.7 + hash(c + 21) * 0.45;
    // Tall ruined office blocks: stacked slabs with missing floors and black window bands.
    const floors = 3 + Math.floor(hash(c + 5) * 4);
    const towerW = 4.8 * s;
    const floorH = 2.0 * s;
    for (let f = 0; f < floors; f++) {
      const w = towerW - f * 0.18;
      put(unitBox, f % 2 === 0 ? concrete : darkConcrete, cx, cy + f * floorH, cz, w, floorH * 0.8, 4.0 * s, 0, rot, 0.02 * (f - 1));
      if (f < floors - 1) {
        for (let wi = 0; wi < 4; wi++) {
          const wx = cx - w * 0.34 + wi * (w * 0.68 / 3);
          put(unitBox, glass, wx, cy + f * floorH + floorH * 0.55, cz + 2.01 * s, w * 0.11, floorH * 0.24, 0.055, 0, rot, 0);
          put(unitBox, glass, wx, cy + f * floorH + floorH * 0.55, cz - 2.01 * s, w * 0.11, floorH * 0.24, 0.055, 0, rot, 0);
        }
      }
    }
    for (const sx of [-1, 1]) {
      put(unitBox, darkConcrete, cx + sx * towerW * 0.46, cy + floors * floorH * 0.48, cz + 2.0 * s, 0.14, floors * floorH, 0.14, 0, rot, 0);
      put(unitBox, darkConcrete, cx + sx * towerW * 0.46, cy + floors * floorH * 0.48, cz - 2.0 * s, 0.14, floors * floorH, 0.14, 0, rot, 0);
    }
    // Ground slab and rubble skirt so the tower reads as a building, not a floating void.
    put(unitBox, road, cx, cy - 1.35, cz, towerW + 4.5, 0.35, 6.4 * s, 0, rot, 0.01);
    for (let i = 0; i < 4; i++) {
      put(
        unitBox,
        i % 2 === 0 ? concrete : darkConcrete,
        cx + (hash(c * 11 + i) - 0.5) * towerW,
        cy - 1.0,
        cz + (hash(c * 13 + i) - 0.5) * 5,
        .7 + hash(i) * 1.4,
        .25 + hash(i + 3) * .5,
        .7 + hash(i + 5) * 1.2,
        hash(i) * .3,
        rot,
        hash(i + 9) * .3
      );
    }
    // Broken rooftop with a bent water tank / antenna.
    put(unitBox, rust, cx + 1.2 * s, cy + floors * floorH + 0.3, cz, 1.4 * s, 0.6, 1.4, 0, rot + 0.4, 0.1);
    put(unitCyl, rust, cx - 1.4 * s, cy + floors * floorH + 0.8, cz - 0.4, 0.25, 1.7, 0.25, 0, rot, 0.22);
    // Adjacent collapsed shop / slab.
    put(unitBox, road, cx + 5.5 * s, cy - 0.7, cz - 1.5, 7.5, 0.35, 4.5, 0.06, rot + 0.2, 0.02);
    for (let i = 0; i < 3; i++) {
      put(unitBox, darkConcrete, cx + 2.5 + i * 2.1, cy - 0.15, cz + 1.1, 0.4, 2.4, 0.4, 0, rot, 0.12);
    }
    // Bent street lamp.
    put(unitCyl, rust, cx - 4.2 * s, cy + 1.5, cz + 2, 0.08, 4.6, 0.08, 0, 0, 0.25);
    put(unitBox, darkConcrete, cx - 5.0 * s, cy + 3.6, cz + 2, 1.4, 0.14, 0.22, 0, 0, 0.08);
    // Weeds / coral tufts breaking up hard silhouettes.
    for (let i = 0; i < 5; i++) {
      const a = hash(c * 7 + i) * Math.PI * 2;
      put(
        unitCyl,
        weed,
        cx + Math.cos(a) * (5 + hash(i + c) * 5),
        cy - 0.2,
        cz + Math.sin(a) * (4 + hash(i + c + 4) * 4),
        0.12,
        0.6 + hash(i) * 1.2,
        0.12,
        0,
        0,
        (hash(i + 8) - 0.5) * 0.5
      );
    }
    // A sunken bus / container half-buried in the road.
    put(unitBox, c % 2 === 0 ? rust : concrete, cx + 7 * s, cy + 0.1, cz + 4.5, 4.8, 1.4, 1.8, 0, rot + 0.8, 0.04);
    put(unitBox, glass, cx + 7 * s, cy + 0.45, cz + 5.02, 3.2, 0.4, 0.06, 0, rot + 0.8, 0);
    for (const wx of [-1.6, 1.6]) {
      put(unitCyl, darkConcrete, cx + 7 * s + wx, cy - 0.55, cz + 4.5, 0.32, 0.32, 0.32, Math.PI / 2, 0, 0);
    }
    // Exposed pipes and a chunk of a raised road.
    put(unitBox, road, cx - 6.5 * s, cy - 1.1, cz + 4, 8, 0.4, 3.2, 0, rot - 0.2, 0.04);
    for (let i = 0; i < 3; i++) {
      put(unitCyl, i === 1 ? rust : concrete, cx - 8 + i * 1.3, cy - 0.7, cz + 4.8, 0.18, 3.2, 0.18, 0, 0, 0.08);
    }
  }

  for (const [mat, geos] of buckets) {
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.frustumCulled = false;
    root.add(mesh);
  }
  root.visible = false;
  return root;
}
