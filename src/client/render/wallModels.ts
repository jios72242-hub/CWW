import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { WallKind } from '../../shared/types.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import {
  bakeGeometry,
  cloneSharedModel,
  markModelGeometryShared,
  markSharedGeometry,
  releaseMergeInputs
} from './geometryOwnership.ts';
import { getSharedStructureOutlineMat } from './meshBatching.ts';
import {
  add,
  addDirected,
  box,
  cone,
  cyl,
  expandNormals,
  sphere,
  toonColor,
  torus
} from './primitiveHelpers.ts';

/**
 * Art-directed modular defensive walls, built to match the four assets of the fence sheet:
 *
 *  1. 废木防波围墙  —— 木托板 + 绑扎浮木 + 尖木刺 + 废轮胎，整格占地
 *  2. 废铁油桶加固墙 —— 波纹锈铁皮 + 拼贴铁板 + 黄黑警戒条 + 顶部铁丝网 + 蓝油桶，占半格
 *  3. 重装尖刺堡垒墙 —— 充气浮筒 + 铆钉重甲 + 工业格栅/管道 + 密集尖刺，占半格
 *  4. 水面尖刺拒马  —— 交叉削尖木桩 + 铁丝网 + 橙色浮漂 + 铁链抓钩，漂在水格上
 *
 * Model space: origin at the anchor cell centre, Y=0 on the deck surface, wall front faces +Z
 * (the direction the wall guards). The scene renderer rotates the group by the wall's `side`.
 *
 * Performance: all static meshes are merged per material and every outline shell is merged into a
 * single ink mesh, so a very detailed wall still costs only ~one draw call per material plus one.
 * Each (kind, level) is assembled once per material kit and kept as a read-only prototype; every
 * further wall is a cheap clone that shares the merged buffers.
 */

const OUTLINE_THICKNESS = 0.02;

const wallGeoCache = new Map<string, THREE.BufferGeometry>();

/** Watertight sine-corrugated iron sheet geometry spanning X/Y with Z corrugations. */
function corrugatedSheetGeo(
  width: number,
  height: number,
  thickness: number,
  waves: number,
  amp: number
): THREE.BufferGeometry {
  const key = `corr:${width}:${height}:${thickness}:${waves}:${amp}`;
  const hit = wallGeoCache.get(key);
  if (hit) return hit;

  const cols = Math.max(8, waves * 4);
  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = thickness * 0.5;
  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    ax: number, ay: number, az: number, au: number, av: number,
    bx: number, by: number, bz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cu: number, cv: number
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    uvs.push(au, av, bu, bv, cu, cv);
  };
  const pushQuad = (
    ax: number, ay: number, az: number, au: number, av: number,
    bx: number, by: number, bz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cu: number, cv: number,
    dx: number, dy: number, dz: number, du: number, dv: number
  ) => {
    pushTri(ax, ay, az, au, av, bx, by, bz, bu, bv, cx, cy, cz, cu, cv);
    pushTri(ax, ay, az, au, av, cx, cy, cz, cu, cv, dx, dy, dz, du, dv);
  };

  for (let i = 0; i < cols; i++) {
    const t0 = i / cols;
    const t1 = (i + 1) / cols;
    const x0 = -hx + t0 * width;
    const x1 = -hx + t1 * width;
    const z0 = amp * Math.sin(t0 * waves * Math.PI * 2);
    const z1 = amp * Math.sin(t1 * waves * Math.PI * 2);

    // Front (+Z) & Back (-Z)
    pushQuad(x0, -hy, z0 + hz, t0, 0, x1, -hy, z1 + hz, t1, 0, x1, hy, z1 + hz, t1, 1, x0, hy, z0 + hz, t0, 1);
    pushQuad(x1, -hy, z1 - hz, t1, 0, x0, -hy, z0 - hz, t0, 0, x0, hy, z0 - hz, t0, 1, x1, hy, z1 - hz, t1, 1);
    // Top (+Y) & Bottom (-Y)
    pushQuad(x0, hy, z0 + hz, t0, 0, x1, hy, z1 + hz, t1, 0, x1, hy, z1 - hz, t1, 1, x0, hy, z0 - hz, t0, 1);
    pushQuad(x0, -hy, z0 - hz, t0, 0, x1, -hy, z1 - hz, t1, 0, x1, -hy, z1 + hz, t1, 1, x0, -hy, z0 + hz, t0, 1);
  }
  // Left & Right end caps
  const zL = 0;
  const zR = amp * Math.sin(waves * Math.PI * 2);
  pushQuad(-hx, -hy, zL - hz, 0, 0, -hx, -hy, zL + hz, 1, 0, -hx, hy, zL + hz, 1, 1, -hx, hy, zL - hz, 0, 1);
  pushQuad(hx, -hy, zR + hz, 0, 0, hx, -hy, zR - hz, 1, 0, hx, hy, zR - hz, 1, 1, hx, hy, zR + hz, 0, 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  markSharedGeometry(geo);
  wallGeoCache.set(key, geo);
  return geo;
}

/** Rope band wrapping a log that runs along X (hole axis = X). */
function ropeBandX(root: THREE.Group, kit: MaterialKit, x: number, y: number, z: number, r: number): void {
  add(root, torus(r, 0.03, 5, 10), kit.ropeTan, x, y, z, 0, Math.PI / 2, 0);
}

/** Rope band wrapping the whole bundle (hole axis = Y). */
function ropeBandY(root: THREE.Group, kit: MaterialKit, x: number, y: number, z: number, r: number): void {
  add(root, torus(r, 0.032, 5, 12), kit.ropeTan, x, y, z, Math.PI / 2, 0, 0);
}

/** Steel strap around a pontoon/barrel that runs along X. */
function steelBandX(root: THREE.Group, kit: MaterialKit, x: number, y: number, z: number, r: number): void {
  add(root, torus(r, 0.035, 5, 12), kit.darkSteel, x, y, z, 0, Math.PI / 2, 0);
}

/** Wooden spike with a forged steel ferrule and tip. `base` is the anchor point, `dir` points outwards. */
function addSpike(
  root: THREE.Group,
  kit: MaterialKit,
  base: THREE.Vector3,
  dir: THREE.Vector3,
  length: number,
  radius: number,
  wood: THREE.Material = kit.woodTrim
): void {
  const d = dir.clone().normalize();
  const bodyLen = length * 0.56;
  const tipLen = length * 0.44;
  addDirected(root, cyl(radius * 0.72, radius, bodyLen, 6), wood, base.clone().addScaledVector(d, bodyLen / 2), d);
  addDirected(
    root,
    cyl(radius * 0.78, radius * 0.82, 0.055, 7),
    kit.darkSteel,
    base.clone().addScaledVector(d, bodyLen),
    d
  );
  addDirected(
    root,
    cone(radius * 0.74, tipLen, 6),
    kit.steel,
    base.clone().addScaledVector(d, bodyLen + tipLen / 2),
    d
  );
}

/** Pure metal spike (armor rows, hooks, top crowns). */
function addMetalSpike(
  root: THREE.Group,
  kit: MaterialKit,
  base: THREE.Vector3,
  dir: THREE.Vector3,
  length: number,
  radius: number
): void {
  const d = dir.clone().normalize();
  addDirected(root, cone(radius, length, 6), kit.steel, base.clone().addScaledVector(d, length / 2), d);
  add(root, cyl(radius * 0.55, radius * 0.7, 0.06, 6), kit.darkSteel, base.x, base.y, base.z);
}

/** Barbed / razor wire strand along X with little twisted barbs. */
function addWireStrand(
  root: THREE.Group,
  kit: MaterialKit,
  x0: number,
  x1: number,
  y: number,
  z: number,
  barbs: number
): void {
  const len = Math.abs(x1 - x0);
  add(root, cyl(0.009, 0.009, len, 4), kit.darkSteel, (x0 + x1) / 2, y, z, 0, 0, Math.PI / 2);
  for (let i = 0; i < barbs; i++) {
    const t = (i + 0.5) / barbs;
    const x = x0 + (x1 - x0) * t;
    add(root, torus(0.045, 0.008, 4, 5), kit.darkSteel, x, y + (i % 2 === 0 ? 0.012 : -0.012), z, i * 0.7, 0, 0);
  }
}

/** Razor-wire coil around the X axis (used on top of the barrel wall). */
function addWireCoil(
  root: THREE.Group,
  kit: MaterialKit,
  x0: number,
  x1: number,
  y: number,
  z: number,
  rings: number
): void {
  for (let i = 0; i < rings; i++) {
    const t = rings <= 1 ? 0.5 : i / (rings - 1);
    const x = x0 + (x1 - x0) * t;
    add(root, torus(0.13, 0.008, 4, 9), kit.darkSteel, x, y, z, 0, Math.PI / 2, i * 0.5);
  }
  add(root, cyl(0.011, 0.011, Math.abs(x1 - x0), 4), kit.darkSteel, (x0 + x1) / 2, y, z, 0, 0, Math.PI / 2);
}

/** Rusted chain of torus links hanging down from an anchor shackle, with a grappling hook. */
function addChainHook(
  root: THREE.Group,
  kit: MaterialKit,
  x: number,
  y: number,
  z: number,
  links: number,
  scale = 1
): void {
  // Top clevis anchor shackle & pin
  add(root, torus(0.052 * scale, 0.018 * scale, 4, 8), kit.steel, x, y + 0.04 * scale, z, 0, Math.PI / 2, 0);
  add(root, cyl(0.016 * scale, 0.016 * scale, 0.11 * scale, 6), kit.darkSteel, x, y + 0.02 * scale, z, 0, 0, Math.PI / 2);

  for (let i = 0; i < links; i++) {
    const ly = y - i * 0.115 * scale;
    add(
      root,
      torus(0.062 * scale, 0.02 * scale, 4, 8),
      kit.darkSteel,
      x,
      ly,
      z,
      i % 2 === 0 ? 0 : Math.PI / 2,
      0,
      i % 2 === 0 ? 0.15 : -0.15
    );
  }
  const hookY = y - links * 0.115 * scale - 0.04;
  add(root, cyl(0.028 * scale, 0.028 * scale, 0.16 * scale, 5), kit.darkSteel, x, hookY, z);
  add(root, torus(0.042 * scale, 0.015 * scale, 4, 8), kit.steel, x, hookY + 0.02 * scale, z, Math.PI / 2, 0, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.4;
    const dir = new THREE.Vector3(Math.cos(a) * 0.85, -0.5, Math.sin(a) * 0.85);
    addDirected(
      root,
      cone(0.045 * scale, 0.26 * scale, 5),
      kit.steel,
      new THREE.Vector3(x + Math.cos(a) * 0.1 * scale, hookY - 0.08 * scale, z + Math.sin(a) * 0.1 * scale),
      dir
    );
  }
  add(root, sphere(0.05 * scale, 6, 5), kit.rustIron, x, hookY + 0.08 * scale, z);
}

/** Ribbed oil barrel used as impact cushion. */
function addBarrel(
  root: THREE.Group,
  kit: MaterialKit,
  x: number,
  z: number,
  baseY: number,
  height: number,
  radius: number,
  body: THREE.Material,
  tilt = 0
): void {
  add(root, cyl(radius, radius, height, 12), body, x, baseY + height / 2, z, 0, 0, tilt);
  for (const f of [0.18, 0.5, 0.82]) {
    add(root, torus(radius, 0.026, 5, 14), kit.steel, x, baseY + height * f, z, Math.PI / 2, 0, tilt);
  }
  add(root, torus(radius * 0.98, 0.022, 5, 14), kit.darkSteel, x, baseY + height, z, Math.PI / 2, 0, tilt);
  add(root, cyl(radius * 0.94, radius * 0.94, 0.045, 12), kit.darkSteel, x, baseY + height + 0.01, z);
  add(root, cyl(0.042, 0.042, 0.035, 8), kit.brassGold, x + radius * 0.35, baseY + height + 0.03, z + radius * 0.2);
  // Rope lashing that ties the barrel to the wall frame.
  add(root, torus(radius + 0.012, 0.033, 5, 14), kit.ropeTan, x, baseY + height * 0.62, z, Math.PI / 2, 0, tilt);
  add(root, box(0.055, height * 0.62, 0.055), kit.ropeTan, x + radius * 0.72, baseY + height * 0.32, z + radius * 0.7);
}

/* ------------------------------------------------------------------ */
/* 1. 废木防波围墙（占满 1 个甲板格）                                  */
/* ------------------------------------------------------------------ */
function buildScrapSeawall(root: THREE.Group, kit: MaterialKit, level: 1 | 2 | 3): void {
  const tire = toonColor(kit, 0x343a41);
  const tireTread = toonColor(kit, 0x59626c);
  const logLight = toonColor(kit, 0xc08a52);
  const logMid = toonColor(kit, 0xa06f3e);
  const logDark = toonColor(kit, 0x7d552f);

  // --- Wooden pallet platform (the whole 1x1 cell) ---
  for (let i = 0; i < 6; i++) {
    const z = -1.0 + i * 0.4;
    add(root, box(2.4, 0.12, 0.34), kit.woodDeck, 0, 0.14, z, 0, 0, i % 2 === 0 ? 0.004 : -0.005);
  }
  for (const z of [-0.94, 0, 0.94]) {
    add(root, box(2.44, 0.13, 0.16), kit.woodTrim, 0, 0.04, z);
  }
  for (const x of [-1.14, 1.14]) {
    add(root, box(0.07, 0.17, 2.28), kit.darkSteel, x, 0.2, 0);
    add(root, box(0.07, 0.05, 2.32), kit.steel, x, 0.29, 0);
  }
  for (const sx of [-1.16, 1.16]) {
    for (const sz of [-1.16, 1.16]) {
      add(root, box(0.16, 0.2, 0.16), kit.darkSteel, sx, 0.16, sz);
      add(root, sphere(0.036, 6, 5), kit.steel, sx, 0.27, sz, 0, 0, 0, { noOutline: true });
    }
  }

  // --- Lashed driftwood log stack ---
  const logs: Array<[number, number, number, number]> = [
    // y, z, tilt, radius
    [0.5, -0.5, 0.04, 0.15],
    [0.54, 0.16, -0.03, 0.14],
    [0.52, 0.78, 0.02, 0.13],
    [0.82, -0.3, -0.05, 0.15],
    [0.86, 0.48, 0.04, 0.14],
    [1.12, -0.02, 0.03, 0.13],
    [1.16, 0.62, -0.04, 0.12],
    [1.34, 0.24, -0.02, 0.12],
    [1.44, -0.36, 0.03, 0.11]
  ];
  for (let i = 0; i < logs.length; i++) {
    const [y, z, tilt, r] = logs[i];
    add(root, cyl(r, r * 1.06, 2.34, 8), i % 2 === 0 ? logLight : logMid, 0, y, z, 0, 0, Math.PI / 2 + tilt);
    for (const x of [-0.78, 0, 0.78]) ropeBandX(root, kit, x, y, z, r + 0.03);
    // beveled bark end caps so the logs read as cut timber, not clean pipes
    add(root, cyl(r * 0.88, r * 0.95, 0.05, 8), logDark, 1.18, y, z, 0, 0, Math.PI / 2);
    add(root, cyl(r * 0.88, r * 0.95, 0.05, 8), logDark, -1.18, y, z, 0, 0, Math.PI / 2);
    add(root, torus(r * 0.96, 0.018, 4, 9), logDark, 1.16, y, z, 0, Math.PI / 2, 0);
    add(root, torus(r * 0.96, 0.018, 4, 9), logDark, -1.16, y, z, 0, Math.PI / 2, 0);
  }

  // Diagonal leaning posts that pin the stack to the pallet.
  const posts: Array<[number, number, number, number]> = [
    [-1.0, -0.16, 0.14, 0.11],
    [1.0, -0.16, -0.12, 0.11],
    [-0.86, 0.62, 0.2, 0.095],
    [0.86, 0.62, -0.17, 0.095]
  ];
  for (const [x, z, rz, r] of posts) {
    add(root, cyl(r, r * 1.12, 1.45, 7), logDark, x, 0.88, z, 0.06, 0, rz);
    // Sharpened post top + a rope lashing where the cross logs meet the post.
    add(root, cone(r * 0.82, 0.3, 6), logMid, x, 1.74, z, 0.06, 0, rz);
    add(root, torus(r + 0.035, 0.032, 5, 10), kit.ropeTan, x, 1.12, z, Math.PI / 2, 0, rz);
  }
  // Long diagonal brace across the front.
  add(root, cyl(0.1, 0.1, 2.6, 7), logMid, 0, 1.0, 0.42, 0, 0, Math.PI / 2 + 0.62);
  ropeBandX(root, kit, -0.5, 1.0, 0.42, 0.14);
  ropeBandX(root, kit, 0.5, 1.0, 0.42, 0.14);

  // --- Sharpened wooden stakes jutting out of the seaward face ---
  const frontStakes: Array<[number, number, number, number, number, number]> = [
    // x, y, z, dirX, dirY, length
    [-0.85, 1.12, 0.7, -0.15, 0.18, 0.9],
    [-0.32, 1.3, 0.72, -0.05, 0.3, 1.0],
    [0.3, 1.26, 0.7, 0.05, 0.2, 0.95],
    [0.86, 1.08, 0.68, 0.16, 0.12, 0.86],
    [-0.55, 0.78, 0.94, -0.1, 0.02, 0.8],
    [0.55, 0.8, 0.96, 0.12, 0.02, 0.78]
  ];
  for (const [x, y, z, dx, dy, len] of frontStakes) {
    addSpike(root, kit, new THREE.Vector3(x, y, z), new THREE.Vector3(dx, dy, 1), len, 0.085, logLight);
  }
  // Side stakes so the flank also hurts attackers.
  for (const s of [-1, 1]) {
    addSpike(root, kit, new THREE.Vector3(1.02 * s, 1.0, -0.1), new THREE.Vector3(s, 0.12, 0.25), 0.72, 0.07, logMid);
    addSpike(root, kit, new THREE.Vector3(1.02 * s, 0.74, 0.45), new THREE.Vector3(s, 0.05, 0.5), 0.62, 0.062, logMid);
  }

  // Upward spike crown so the silhouette reads as a barricade, not a wood pile.
  for (const [x, y, z, dx, len] of [
    [-0.86, 1.4, 0.5, -0.25, 0.78],
    [-0.3, 1.56, 0.35, -0.05, 0.9],
    [0.28, 1.5, 0.4, 0.1, 0.84],
    [0.86, 1.42, 0.5, 0.3, 0.76]
  ]) {
    addSpike(root, kit, new THREE.Vector3(x, y, z), new THREE.Vector3(dx, 1, 0.45), len, 0.08, logLight);
  }

  // --- Old rubber tires as shock absorbers, lashed with rope ---
  const tires: Array<[number, number, number]> = [
    [-0.56, 0.98, 0.06],
    [0.6, 0.94, -0.05]
  ];
  for (const [x, z, tilt] of tires) {
    add(root, torus(0.37, 0.15, 6, 14), tire, x, 0.62, z, 0, 0, tilt);
    add(root, torus(0.29, 0.016, 5, 14), tireTread, x, 0.62, z, 0, 0, tilt);
    add(root, torus(0.22, 0.035, 5, 12), kit.darkSteel, x, 0.62, z, 0, 0, tilt);
    // Tread highlights + steel hub so the tires read as rubber, not holes.
    for (let t = 0; t < 8; t++) {
      const a = (t / 8) * Math.PI * 2;
      add(root, box(0.055, 0.09, 0.08), tireTread, x + Math.cos(a) * 0.37, 0.62 + Math.sin(a) * 0.37, z + 0.06, 0, 0, a);
    }
    add(root, cyl(0.13, 0.13, 0.07, 10), kit.darkSteel, x, 0.62, z - 0.01, Math.PI / 2);
    for (let h = 0; h < 4; h++) {
      const ha = (h / 4) * Math.PI * 2 + 0.4;
      add(root, sphere(0.022, 5, 4), kit.steel, x + Math.cos(ha) * 0.08, 0.62 + Math.sin(ha) * 0.08, z + 0.03, 0, 0, 0, {
        noOutline: true
      });
    }
    add(root, box(0.05, 0.86, 0.05), kit.ropeTan, x, 0.62, z + 0.17, 0.62);
    add(root, box(0.05, 0.86, 0.05), kit.ropeTan, x, 0.62, z + 0.17, -0.62);
    add(root, sphere(0.045, 6, 5), kit.rustIron, x + 0.22, 0.7, z + 0.15, 0, 0, 0, { noOutline: true });
  }
  // Rope lashings that bind each tire to the front log bundle.
  for (const x of [-0.56, 0.6]) {
    add(root, box(0.9, 0.055, 0.055), kit.ropeTan, x, 0.92, 1.15, 0, 0, 0.05);
    add(root, box(0.9, 0.055, 0.055), kit.ropeTan, x, 0.36, 1.12, 0, 0, -0.06);
  }

  if (level >= 2) {
    // Extra bolted plank armor + second tire.
    add(root, box(2.3, 0.34, 0.09), kit.rustIron, 0, 0.42, 1.12);
    add(root, box(2.32, 0.06, 0.11), kit.darkSteel, 0, 0.6, 1.12);
    for (const x of [-0.9, -0.3, 0.3, 0.9]) {
      add(root, sphere(0.032, 6, 5), kit.brassGold, x, 0.42, 1.17, 0, 0, 0, { noOutline: true });
    }
    add(root, torus(0.34, 0.14, 6, 12), tire, 0.02, 0.56, 1.08, 0, 0, 0.1);
    add(root, cyl(0.15, 0.15, 0.04, 10), kit.darkSteel, 0.02, 0.56, 1.08, Math.PI / 2, 0, 0);
    for (const x of [-0.45, 0.45]) {
      addSpike(root, kit, new THREE.Vector3(x, 1.4, 0.55), new THREE.Vector3(x * 0.4, 0.5, 1), 0.8, 0.075, logMid);
    }
  }
  if (level >= 3) {
    // Salvaged steel bracing and a warning board.
    add(root, box(2.34, 0.16, 0.12), kit.darkSteel, 0, 1.36, 1.02);
    add(root, box(0.12, 0.85, 0.12), kit.steel, -1.05, 1.0, 1.02, 0, 0, 0.2);
    add(root, box(0.12, 0.85, 0.12), kit.steel, 1.05, 1.0, 1.02, 0, 0, -0.2);
    add(root, box(0.8, 0.24, 0.06), kit.hazard, -0.3, 1.52, 1.06, 0.05);
    for (const x of [-0.8, -0.4, 0, 0.4, 0.8]) {
      addMetalSpike(root, kit, new THREE.Vector3(x, 1.48, 0.72), new THREE.Vector3(x * 0.25, 0.35, 1), 0.52, 0.08);
    }
    add(root, sphere(0.07, 8, 6), kit.glowYellow, 0.92, 1.6, 1.08, 0, 0, 0, { noOutline: true });
  }
}

/* ------------------------------------------------------------------ */
/* 2. 废铁油桶加固墙（占半个甲板格）                                   */
/* ------------------------------------------------------------------ */
function buildBarrelWall(root: THREE.Group, kit: MaterialKit, level: 1 | 2 | 3): void {
  const barrelBlue = kit.barrelBlue;
  const barrelBlueDark = toonColor(kit, 0x2b6da8);
  const barrelRust = toonColor(kit, 0xa85b38);

  // --- Base skid only in the outer half of the cell ---
  add(root, box(2.34, 0.09, 1.22), kit.darkSteel, 0, 0.045, 0.63);
  for (let i = 0; i < 3; i++) {
    add(root, box(2.3, 0.1, 0.34), kit.woodDeck, 0, 0.13, 0.22 + i * 0.4);
  }
  add(root, box(2.36, 0.12, 0.1), kit.steel, 0, 0.19, 1.22);
  add(root, box(2.36, 0.1, 0.1), kit.darkSteel, 0, 0.19, 0.06);

  // --- Upright frame ---
  for (const x of [-1.08, 1.08]) {
    add(root, box(0.13, 1.98, 0.15), kit.darkSteel, x, 1.06, 0.98);
    add(root, box(0.055, 1.94, 0.055), kit.steel, x, 1.06, 1.06);
    add(root, box(0.2, 0.1, 0.5), kit.darkSteel, x * 0.97, 0.23, 0.5);
    add(root, box(0.06, 0.62, 0.06), kit.darkSteel, x, 0.6, 0.62, 0.5, 0, 0);
  }

  // --- Corrugated rusted iron sheet (true sine-corrugation geometry) ---
  const rustWarm = toonColor(kit, 0xb06b3e);
  add(root, corrugatedSheetGeo(2.12, 1.74, 0.055, 8, 0.032), rustWarm, 0, 1.06, 1.015);
  add(root, box(2.16, 0.08, 0.11), kit.darkSteel, 0, 1.96, 1.0);

  // --- Mismatched scrap plates ---
  const patches: Array<[number, number, number, number, number, THREE.Material]> = [
    [-0.58, 1.3, 0.72, 0.52, 0.03, kit.rustIron],
    [0.38, 1.02, 0.64, 0.44, -0.04, kit.steel],
    [0.06, 1.62, 0.5, 0.3, 0.02, kit.darkSteel],
    [0.78, 1.4, 0.34, 0.4, 0.05, kit.rustIron]
  ];
  for (const [x, y, w, h, rz, mat] of patches) {
    add(root, box(w, h, 0.05), mat, x, y, 1.075, 0, 0, rz);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        add(root, sphere(0.026, 6, 5), kit.brassGold, x + sx * w * 0.4, y + sy * h * 0.34, 1.105, 0, 0, 0, {
          noOutline: true
        });
      }
    }
  }

  // --- Yellow/black hazard band + electrical junction box ---
  add(root, box(2.14, 0.22, 0.05), kit.hazard, 0, 1.82, 1.06);
  add(root, box(0.24, 0.3, 0.14), kit.darkSteel, 0.86, 0.5, 1.12);
  add(root, box(0.12, 0.09, 0.035), kit.portYellow, 0.86, 0.52, 1.2, 0, 0, 0, { noOutline: true });
  add(root, cyl(0.032, 0.032, 0.04, 6), kit.brassGold, 0.8, 0.36, 1.14);
  add(root, cyl(0.02, 0.02, 0.34, 5), kit.darkSteel, 0.78, 0.35, 1.18, 0.35, 0, 0.3);
  add(root, cyl(0.02, 0.02, 0.3, 5), kit.darkSteel, 0.68, 0.22, 1.2, -0.4, 0, 0.2);

  // --- Barbed wire crown ---
  for (const x of [-1.03, 1.03]) {
    add(root, box(0.05, 0.6, 0.05), kit.darkSteel, x, 2.2, 0.98);
    add(root, box(0.05, 0.06, 0.34), kit.darkSteel, x, 2.5, 0.98);
  }
  addWireStrand(root, kit, -1.04, 1.04, 2.34, 0.98, 6);
  addWireStrand(root, kit, -1.0, 1.0, 2.46, 0.92, 5);
  addWireCoil(root, kit, -0.98, 0.98, 2.46, 0.98, 4);
  for (let i = 0; i < 3; i++) {
    add(root, torus(0.075, 0.008, 4, 7), kit.darkSteel, -0.72 + i * 0.72, 2.54, 0.92, i * 0.7, 0, 0.45);
  }

  // --- Blue oil barrels strapped to the base ---
  addBarrel(root, kit, -0.62, 1.24, 0.18, 0.88, 0.32, barrelBlue, 0.03);
  addBarrel(root, kit, 0.28, 1.28, 0.18, 0.84, 0.31, barrelBlueDark, -0.04);
  const barrelHighlight = toonColor(kit, 0x74c7ff);
  for (const [bx, bz, br] of [
    [-0.62, 1.24, 0.322],
    [0.28, 1.28, 0.312]
  ]) {
    add(root, torus(br, 0.018, 5, 14), barrelHighlight, bx, 0.74, bz, Math.PI / 2, 0, 0);
    add(root, torus(br, 0.018, 5, 14), barrelHighlight, bx, 0.46, bz, Math.PI / 2, 0, 0);
  }
  if (level >= 2) {
    addBarrel(root, kit, 0.96, 1.0, 0.18, 0.7, 0.26, barrelRust, 0.05);
  }

  // --- Top spikes ---
  for (const x of [-0.72, -0.24, 0.24, 0.72]) {
    addMetalSpike(root, kit, new THREE.Vector3(x, 2.56, 0.92), new THREE.Vector3(x * 0.2, 1, 0.18), 0.3, 0.075);
  }

  if (level >= 2) {
    // Additional armor plate, extra wire and a warning lamp.
    add(root, box(1.1, 0.4, 0.06), kit.rustIron, 0.52, 0.72, 1.06);
    add(root, box(1.14, 0.07, 0.08), kit.darkSteel, 0.52, 0.94, 1.06);
    addWireStrand(root, kit, -1.0, 1.0, 2.12, 0.86, 6);
    add(root, sphere(0.07, 8, 6), kit.glowYellow, -0.96, 1.62, 1.12, 0, 0, 0, { noOutline: true });
    add(root, cyl(0.055, 0.055, 0.16, 6), kit.darkSteel, -0.96, 1.54, 1.1);
  }
  if (level >= 3) {
    // Live electric grid welded onto the barbed wire (design sheet upgrade).
    for (const ix of [-0.98, 0.98]) {
      add(root, cyl(0.05, 0.06, 0.2, 6), kit.ceramicWhite, ix, 2.42, 0.98);
      add(root, torus(0.062, 0.015, 4, 10), kit.ceramicWhite, ix, 2.38, 0.98, Math.PI / 2);
      add(root, torus(0.058, 0.015, 4, 10), kit.ceramicWhite, ix, 2.46, 0.98, Math.PI / 2);
    }
    add(root, cyl(0.018, 0.018, 1.96, 4), kit.glowCyan, 0, 2.46, 0.95, 0, 0, Math.PI / 2, {
      noOutline: true
    });
    for (let i = 0; i < 7; i++) {
      add(root, sphere(0.032, 6, 5), kit.glowCyan, -0.84 + i * 0.28, 2.46, 0.95, 0, 0, 0, {
        noOutline: true
      });
    }
    add(root, box(0.9, 0.26, 0.05), kit.hazard, -0.6, 0.62, 1.09);
    add(root, box(0.3, 0.42, 0.06), kit.darkSteel, 0.62, 1.58, 1.1);
    for (const x of [-0.5, 0, 0.5]) {
      addMetalSpike(root, kit, new THREE.Vector3(x, 2.3, 1.05), new THREE.Vector3(x, 0.35, 1), 0.5, 0.09);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 3. 重装尖刺堡垒墙（占半个甲板格）                                   */
/* ------------------------------------------------------------------ */
function buildSpikeFortress(root: THREE.Group, kit: MaterialKit, level: 1 | 2 | 3): void {
  // --- Inflatable buoyancy pontoons ---
  for (const z of [0.34, 1.02]) {
    add(root, cyl(0.33, 0.33, 2.16, 12), kit.barrelBlue, 0, 0.2, z, 0, 0, Math.PI / 2);
    for (const x of [-0.98, 0.98]) {
      steelBandX(root, kit, x, 0.2, z, 0.35);
      add(root, box(0.08, 0.1, 0.08), kit.steel, x, 0.52, z);
    }
    for (const x of [-1.13, 1.13]) {
      add(root, sphere(0.33, 10, 8), kit.barrelBlue, x, 0.2, z).scale.set(0.45, 1, 1);
    }
  }
  // Rope lashings that tie the platform to the floats.
  for (const x of [-1.0, -0.34, 0.34, 1.0]) {
    add(root, box(0.06, 0.46, 0.06), kit.ropeTan, x, 0.4, 0.34, 0.35, 0, 0);
    add(root, box(0.06, 0.46, 0.06), kit.ropeTan, x, 0.4, 1.02, 0.35, 0, 0);
  }

  // --- Steel platform deck ---
  add(root, box(2.28, 0.14, 1.2), kit.darkSteel, 0, 0.56, 0.66);
  for (let i = 0; i < 3; i++) {
    add(root, box(2.2, 0.05, 0.34), kit.steel, 0, 0.65, 0.28 + i * 0.36);
  }
  for (const x of [-1.12, 1.12]) {
    add(root, box(0.07, 0.3, 1.16), kit.darkSteel, x, 0.64, 0.66);
  }

  // --- Riveted armor walls ---
  add(root, box(2.24, 0.92, 0.16), kit.rustIron, 0, 1.12, 1.0);
  add(root, box(2.26, 0.1, 0.22), kit.darkSteel, 0, 1.6, 1.0);
  add(root, box(2.14, 0.82, 0.15), kit.rustIron, 0, 1.96, 0.93, -0.06);
  add(root, box(2.18, 0.09, 0.22), kit.steel, 0, 2.39, 0.9);
  for (const x of [-1.1, 1.1]) {
    add(root, box(0.14, 1.92, 0.18), kit.darkSteel, x, 1.42, 0.97);
    for (const y of [0.75, 1.1, 1.45, 1.8, 2.15]) {
      add(root, sphere(0.033, 6, 5), kit.steel, x, y, 1.07, 0, 0, 0, { noOutline: true });
    }
  }
  for (const x of [-0.85, -0.45, -0.05, 0.35, 0.75]) {
    for (const y of [0.74, 2.36]) {
      add(root, sphere(0.03, 6, 5), kit.brassGold, x, y, 1.1, 0, 0, 0, { noOutline: true });
    }
  }

  // --- Industrial grating window ---
  add(root, box(0.66, 0.54, 0.06), kit.darkSteel, -0.52, 1.36, 1.09);
  for (let i = 0; i < 5; i++) {
    add(root, box(0.6, 0.035, 0.035), kit.steel, -0.52, 1.16 + i * 0.1, 1.13);
  }
  for (const x of [-0.82, -0.22]) {
    add(root, box(0.035, 0.54, 0.035), kit.steel, x, 1.36, 1.13);
  }

  // --- Industrial pipes and vent stack ---
  for (const x of [0.42, 0.62]) {
    add(root, cyl(0.062, 0.062, 1.3, 8), kit.steel, x, 1.32, 1.07);
    add(root, cyl(0.075, 0.075, 0.07, 8), kit.darkSteel, x, 0.74, 1.07);
    add(root, cyl(0.075, 0.075, 0.07, 8), kit.darkSteel, x, 1.2, 1.07);
    add(root, torus(0.072, 0.016, 4, 10), kit.brassGold, x, 1.66, 1.07, Math.PI / 2);
  }
  add(root, cyl(0.05, 0.05, 0.34, 8), kit.steel, 0.52, 1.94, 1.07, 0, 0, Math.PI / 2);
  add(root, cyl(0.13, 0.16, 0.46, 8), kit.darkSteel, 0.82, 2.55, 0.9);
  add(root, torus(0.148, 0.022, 4, 10), kit.brassGold, 0.82, 2.42, 0.9, Math.PI / 2);
  add(root, cyl(0.17, 0.17, 0.06, 8), kit.steel, 0.82, 2.8, 0.9);
  add(root, box(0.28, 0.3, 0.16), kit.darkSteel, -0.98, 0.78, 1.06);
  add(root, box(0.14, 0.12, 0.05), kit.portRed, -0.98, 0.82, 1.15, 0, 0, 0, { noOutline: true });
  add(root, box(0.9, 0.24, 0.05), kit.hazard, -0.58, 0.72, 1.1);
  add(root, box(2.24, 0.05, 0.1), kit.darkSteel, 0, 0.62, 1.11);

  // --- Dense outward spikes ---
  const spikeRows: Array<[number, number, number]> = [
    [0.94, 0.5, 0.1],
    [1.4, 0.54, 0.1],
    [1.86, 0.5, 0.09],
    [2.3, 0.44, 0.08]
  ];
  for (let row = 0; row < spikeRows.length; row++) {
    const [y, len, r] = spikeRows[row];
    for (let i = 0; i < 5; i++) {
      const x = -0.9 + i * 0.45;
      const stagger = row % 2 === 0 ? 0 : 0.12;
      addMetalSpike(
        root,
        kit,
        new THREE.Vector3(x + stagger, y, 1.1),
        new THREE.Vector3((x + stagger) * 0.18, 0.12, 1),
        len,
        r
      );
    }
  }
  // Top crown + flanks.
  for (const x of [-0.8, -0.27, 0.27, 0.8]) {
    addMetalSpike(root, kit, new THREE.Vector3(x, 2.42, 0.9), new THREE.Vector3(x * 0.3, 1, 0.2), 0.46, 0.1);
  }
  for (const s of [-1, 1]) {
    for (const [y, z] of [
      [1.15, 0.6],
      [1.6, 0.85]
    ]) {
      addMetalSpike(root, kit, new THREE.Vector3(1.12 * s, y, z), new THREE.Vector3(s, 0.05, 0.4), 0.42, 0.08);
    }
  }

  if (level >= 2) {
    // Second armor layer + more spikes + hazard plate.
    add(root, box(1.9, 0.5, 0.08), kit.steel, 0, 0.62, 1.08);
    add(root, box(0.7, 0.34, 0.06), kit.hazard, 0.55, 2.16, 1.09);
    for (const x of [-0.68, -0.22, 0.22, 0.68]) {
      addMetalSpike(root, kit, new THREE.Vector3(x, 1.12, 1.2), new THREE.Vector3(x * 0.3, -0.05, 1), 0.4, 0.07);
    }
    add(root, box(0.5, 0.16, 0.34), kit.darkSteel, -0.5, 0.78, 0.32);
  }
  if (level >= 3) {
    // Heavy bolted bastion plates, danger lamp, extra top spikes.
    add(root, box(2.0, 0.58, 0.1), kit.rustIron, 0, 2.02, 1.1);
    for (const x of [-0.86, -0.42, 0.02, 0.46, 0.9]) {
      add(root, sphere(0.038, 6, 5), kit.steel, x, 1.78, 1.16, 0, 0, 0, { noOutline: true });
      add(root, sphere(0.038, 6, 5), kit.steel, x, 2.26, 1.16, 0, 0, 0, { noOutline: true });
    }
    add(root, box(0.16, 0.16, 0.16), kit.darkSteel, 0.96, 2.46, 1.02);
    add(root, sphere(0.075, 8, 6), kit.portRed, 0.96, 2.56, 1.02, 0, 0, 0, { noOutline: true });
    for (const s of [-1, 1]) {
      addMetalSpike(
        root,
        kit,
        new THREE.Vector3(0.9 * s, 2.52, 0.92),
        new THREE.Vector3(s * 0.5, 1, 0.1),
        0.54,
        0.105
      );
    }
    for (const x of [-0.9, -0.45, 0, 0.45, 0.9]) {
      addMetalSpike(root, kit, new THREE.Vector3(x, 0.94, 1.24), new THREE.Vector3(x * 0.2, -0.1, 1), 0.36, 0.07);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 4. 水面尖刺拒马 / 抓钩浮障（漂在水格上）                             */
/* ------------------------------------------------------------------ */
function buildWaterBoom(root: THREE.Group, kit: MaterialKit, level: 1 | 2 | 3): void {
  const buoyOrange = toonColor(kit, 0xf97316);
  const buoyYellow = toonColor(kit, 0xfbbf24);
  const woodLight = toonColor(kit, 0xc08a52);
  const woodMid = toonColor(kit, 0xa06f3e);
  const woodDark = toonColor(kit, 0x7d552f);

  // --- Floats under the raft with chamfered endcaps ---
  for (const z of [-0.72, 0.72]) {
    add(root, cyl(0.19, 0.19, 0.6, 10), buoyOrange, -0.7, 0.02, z, 0, 0, Math.PI / 2);
    add(root, cyl(0.12, 0.19, 0.08, 10), buoyOrange, -1.04, 0.02, z, 0, 0, Math.PI / 2);
    add(root, cyl(0.19, 0.12, 0.08, 10), buoyOrange, -0.36, 0.02, z, 0, 0, Math.PI / 2);
    add(root, cyl(0.19, 0.19, 0.6, 10), buoyYellow, 0.7, 0.02, z, 0, 0, Math.PI / 2);
    add(root, cyl(0.19, 0.12, 0.08, 10), buoyYellow, 1.04, 0.02, z, 0, 0, Math.PI / 2);
    add(root, cyl(0.12, 0.19, 0.08, 10), buoyYellow, 0.36, 0.02, z, 0, 0, Math.PI / 2);
  }
  for (const x of [-0.72, 0.72]) {
    add(root, cyl(0.17, 0.17, 0.5, 10), buoyOrange, x, -0.01, 0, Math.PI / 2, 0, 0);
    add(root, cyl(0.17, 0.11, 0.07, 10), buoyOrange, x, -0.01, 0.285, Math.PI / 2, 0, 0);
    add(root, cyl(0.11, 0.17, 0.07, 10), buoyOrange, x, -0.01, -0.285, Math.PI / 2, 0, 0);
  }
  // --- Wooden frame logs ---
  for (const z of [-0.78, 0.78]) {
    add(root, cyl(0.13, 0.14, 2.3, 8), kit.woodTrim, 0, 0.14, z, 0, 0, Math.PI / 2);
    for (const x of [-0.88, 0, 0.88]) ropeBandX(root, kit, x, 0.14, z, 0.17);
  }
  for (const x of [-0.78, 0.78]) {
    add(root, cyl(0.12, 0.13, 2.16, 8), kit.woodTrim, x, 0.2, 0, Math.PI / 2, 0, 0);
  }

  // --- Crossed sharpened logs ---
  const crossLogs: Array<[number, number, number, number, THREE.Material]> = [
    [0.34, 0.55, 2.86, 0.14, woodLight],
    [0.46, -0.5, 2.8, 0.13, woodMid],
    [0.6, 0.28, 2.5, 0.115, woodMid],
    [0.72, -0.78, 2.3, 0.1, woodDark]
  ];
  for (const [y, ang, len, r, mat] of crossLogs) {
    add(root, cyl(r, r * 1.05, len, 8), mat, 0, y, 0, 0, ang, Math.PI / 2);
    const dir = new THREE.Vector3(Math.cos(ang), 0, -Math.sin(ang));
    for (const s of [-1, 1]) {
      const end = new THREE.Vector3(0, y, 0).addScaledVector(dir, s * (len / 2 - 0.05));
      addDirected(root, cone(r * 0.9, 0.36, 6), kit.woodTrim, end.clone().addScaledVector(dir, s * 0.2), dir.clone().multiplyScalar(s));
      add(root, cyl(r * 0.36, r * 0.05, 0.14, 5), kit.steel, end.x + dir.x * s * 0.42, end.y, end.z + dir.z * s * 0.42, 0, ang, Math.PI / 2);
    }
  }
  ropeBandY(root, kit, 0, 0.46, 0, 0.62);
  ropeBandY(root, kit, 0, 0.62, 0, 0.5);

  // --- Tangled barbed wire: thin coils + short snarls, not clean hoops ---
  const wireRings: Array<[number, number, number, number, number]> = [
    [0.24, 0.55, 0.62, 0.008, 0.5],
    [0.36, -0.5, 0.54, 0.007, -0.6],
    [0.52, 0.3, 0.46, 0.007, 0.35],
    [0.64, -0.15, 0.4, 0.006, 0.9]
  ];
  for (const [y, ang, r, tube, tilt] of wireRings) {
    add(root, torus(r, tube, 4, 16, Math.PI * 1.7), kit.darkSteel, 0, y, 0, Math.PI / 2 + tilt, ang, 0);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + ang;
      add(
        root,
        torus(0.045, 0.009, 4, 5),
        kit.darkSteel,
        Math.cos(a) * r,
        y + Math.sin(a) * r * 0.35,
        Math.sin(a) * r * 0.8,
        i * 0.8,
        ang,
        0
      );
    }
  }
  for (const [x, z, len, ang, y] of [
    [-0.4, 0.4, 0.9, 0.6, 0.72],
    [0.45, -0.35, 0.8, -0.4, 0.66],
    [0.1, 0.65, 0.7, 1.1, 0.8],
    [-0.6, -0.45, 0.7, 0.25, 0.58],
    [0.55, 0.55, 0.6, -0.9, 0.84],
    [-0.15, -0.7, 0.75, 1.4, 0.5]
  ]) {
    add(root, cyl(0.009, 0.009, len, 4), kit.darkSteel, x, y, z, 0.5, ang, 0.4);
  }

  // --- Hanging chains & grappling hooks, kept above the waterline so they read in-game ---
  addChainHook(root, kit, -0.98, 0.42, 0.9, 4, 1.25);
  addChainHook(root, kit, 0.98, 0.4, -0.86, 3, 1.15);
  addChainHook(root, kit, 0.92, 0.38, 0.86, 3, 1.05);
  if (level >= 2) {
    addChainHook(root, kit, -0.9, 0.36, -0.88, 3, 1.1);
    addChainHook(root, kit, 0.2, 0.34, 0.98, 2, 0.95);
  }

  // --- Buoys on the frame ---
  for (const [x, z, mat] of [
    [-0.95, 0.55, buoyOrange],
    [0.95, 0.5, buoyYellow],
    [0.6, -0.9, buoyOrange]
  ] as Array<[number, number, THREE.Material]>) {
    add(root, cyl(0.16, 0.16, 0.36, 8), mat, x, 0.28, z);
    add(root, torus(0.16, 0.026, 5, 10), kit.ropeTan, x, 0.28, z, Math.PI / 2);
    add(root, sphere(0.12, 8, 6), mat, x, 0.47, z);
  }

  if (level >= 2) {
    add(root, cyl(0.11, 0.12, 2.6, 7), woodLight, 0, 0.86, 0.1, 0, -0.9, Math.PI / 2);
    add(root, torus(0.5, 0.015, 4, 12), kit.darkSteel, 0, 0.8, 0, Math.PI / 2 + 0.4, -0.5, 0);
    add(root, box(0.55, 0.06, 0.5), kit.rustIron, 0.3, 0.24, -0.4, 0, 0.4, 0);
  }
  if (level >= 3) {
    // Spike crown of extra logs + steel-tipped stakes pointing at approaching boats.
    add(root, cyl(0.09, 0.1, 2.2, 6), woodMid, 0, 0.98, -0.1, 0, 1.25, Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.3;
      addMetalSpike(
        root,
        kit,
        new THREE.Vector3(Math.cos(a) * 0.45, 0.55, Math.sin(a) * 0.45),
        new THREE.Vector3(Math.cos(a) * 0.6, 0.75, Math.sin(a) * 0.6),
        0.55,
        0.08
      );
    }
    addChainHook(root, kit, -0.3, 0.6, 0.95, 5, 1.1);
    add(root, torus(0.55, 0.017, 4, 12), kit.darkSteel, 0, 0.9, 0, 0, 0.7, 0.4);
    add(root, box(0.4, 0.3, 0.06), kit.hazard, -0.35, 0.34, 0.62, 0.3, 0.2, 0);
  }
}

/** Merges the wall into a handful of material batches plus exactly one ink outline mesh. */
function finalizeWall(root: THREE.Group, kit: MaterialKit): void {
  root.updateMatrixWorld(true);
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const outlineParts: THREE.BufferGeometry[] = [];
  for (const child of [...root.children]) {
    if (!(child instanceof THREE.Mesh)) continue;
    const src = bakeGeometry(child.geometry);
    src.applyMatrix4(child.matrix);
    const list = buckets.get(child.material as THREE.Material) ?? [];
    list.push(src);
    buckets.set(child.material as THREE.Material, list);
    root.remove(child);
    if (!child.userData.noOutline) outlineParts.push(expandNormals(src, OUTLINE_THICKNESS));
  }
  for (const [mat, geos] of buckets) {
    const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    if (merged) root.add(new THREE.Mesh(merged, mat));
    releaseMergeInputs(geos, merged);
  }
  const outline = outlineParts.length === 1 ? outlineParts[0] : mergeGeometries(outlineParts, false);
  if (outline) {
    const shell = new THREE.Mesh(outline, getSharedStructureOutlineMat(kit));
    shell.userData.isOutline = true;
    shell.userData.sharedMat = true;
    root.add(shell);
  }
  releaseMergeInputs(outlineParts, outline);
}

function buildRaftWallModel(kit: MaterialKit, kind: WallKind, level: 1 | 2 | 3): THREE.Group {
  const root = new THREE.Group();
  switch (kind) {
    case 'scrap_seawall':
      buildScrapSeawall(root, kit, level);
      break;
    case 'barrel_wall':
      buildBarrelWall(root, kit, level);
      break;
    case 'spike_fortress':
      buildSpikeFortress(root, kit, level);
      break;
    case 'water_boom':
      buildWaterBoom(root, kit, level);
      break;
    default:
      buildScrapSeawall(root, kit, level);
      break;
  }
  finalizeWall(root, kit);
  return root;
}

interface WallPrototype {
  group: THREE.Group;
  /** Geometry the prototype owns (merged batches and the ink shell), freed on cache release. */
  geos: THREE.BufferGeometry[];
}

/** Read-only wall prototypes per material kit, keyed by kind and level. */
const wallPrototypes = new WeakMap<MaterialKit, Map<string, WallPrototype>>();

export function createRaftWallModel(kit: MaterialKit, kind: WallKind, level: 1 | 2 | 3): THREE.Group {
  const key = `${kind}:${level}`;
  let byKey = wallPrototypes.get(kit);
  if (!byKey) {
    byKey = new Map();
    wallPrototypes.set(kit, byKey);
  }
  let prototype = byKey.get(key);
  if (!prototype) {
    const group = buildRaftWallModel(kit, kind, level);
    prototype = { group, geos: markModelGeometryShared(group) };
    byKey.set(key, prototype);
  }
  // Always hand out a clone: the prototype must stay untouched by per-wall state.
  return cloneSharedModel(prototype.group);
}

/** Releases every cached wall prototype of a kit (call when its renderer is disposed). */
export function disposeRaftWallPrototypes(kit: MaterialKit): void {
  const byKey = wallPrototypes.get(kit);
  if (!byKey) return;
  for (const prototype of byKey.values()) {
    for (const geo of prototype.geos) geo.dispose();
  }
  byKey.clear();
  wallPrototypes.delete(kit);
}
