import { afterEach, describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { bindBuildingAnim, syncFacilityMotion } from '../src/client/render/facilityMotion.ts';
import { eelFx, eelOffset, readEelGrid } from '../src/client/render/eelRig.ts';
import { syncLanternHalos } from '../src/client/render/fxManager.ts';
import { assetVersionQuery } from '../src/client/render/modelLoader.ts';
import { disposeObject3D } from '../src/client/render/geometryOwnership.ts';
import { generatorOutputs, stepPowerGrid, toggleOverload } from '../src/shared/sim/powerSystem.ts';
import { computeAdjacency } from '../src/shared/config/adjacency.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { BUILDINGS, RAFT_GRID_CONFIG, buildingCenter } from '../src/shared/config/buildings.ts';
import { BUILDING_COLLISION_BOXES } from '../src/shared/config/buildingCollision.ts';
import type { PlacedBuilding } from '../src/shared/types.ts';

type Level = 1 | 2 | 3;
interface Gltf {
  scenes: { extras: Record<string, number> }[];
  nodes: { name: string; mesh?: number; translation?: number[]; children?: number[] }[];
  meshes: { primitives: { indices: number; attributes: Record<string, number> }[] }[];
  accessors: { count: number; min: number[]; max: number[] }[];
}
function shipped(level: number): { gltf: Gltf; bytes: number } {
  const file = readFileSync(`public/assets/models/eel_generator_lv${level}.glb`);
  return { gltf: JSON.parse(file.toString('utf8', 20, 20 + file.readUInt32LE(12))), bytes: file.length };
}
const GRID = { charge: 60, overload: false };
const PARTS = ['needle', 'turbine', 'flag', 'sign', 'flux', 'hot0', 'hot1', 'hot2', 'lampCap', 'lampOut', 'padL', 'padR', 'arc', 'charge'];

function machine(level: Level = 1, uid = 'eel'): PlacedBuilding {
  const { maxHp } = BUILDINGS.eel_generator.levels[level];
  return { uid, gx: 0, gz: 0, kind: 'eel_generator', level, rotation: 0, hp: maxHp, maxHp, progressSec: 0, readyQty: 0 };
}

/** The shipped tank and node names around a plain straight eel (the real one is Draco packed). */
function tank(level: Level = 1, uid = 'eel') {
  const { gltf } = shipped(level);
  const { extras } = gltf.scenes[0];
  const root = new THREE.Group();
  root.userData = { ...extras };
  for (const name of PARTS) {
    const part = new THREE.Group();
    part.name = name;
    root.add(part);
  }
  const fat = 0.075 * (extras.eelLength / 0.8);
  const geo = new THREE.CylinderGeometry(fat, fat * 0.2, extras.eelLength, 8, 30);
  geo.rotateZ(-Math.PI / 2).translate(-extras.eelLength / 2, 0, 0);
  // Every other ring is a light stripe, marked the way the model marks it.
  const uv = geo.getAttribute('uv'), pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) uv.setXY(i, Math.round(-pos.getX(i) * 20) % 2, 0);
  // Give it the shipped fins: the first ring behind the shoulders reaches as far as the real outline.
  const real = gltf.accessors[gltf.meshes[gltf.nodes.find(n => n.name === 'pulse')!.mesh!].primitives[0].attributes.POSITION];
  const reach = [Math.max(-real.min[1], real.max[1]), Math.max(-real.min[2], real.max[2])];
  expect(reach[1]).toBeGreaterThan(fat);
  for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) + extras.eelLength * 0.3) < 0.01)
    pos.setXYZ(i, pos.getX(i), pos.getY(i) / Math.hypot(pos.getY(i), pos.getZ(i)) * reach[0], pos.getZ(i) / Math.hypot(pos.getY(i), pos.getZ(i)) * reach[1]);
  geo.userData.sharedGeo = true;
  const eel = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  eel.name = 'pulse';
  root.add(eel);
  const anim = bindBuildingAnim('eel_generator', root);
  const b = machine(level, uid);
  const rig = anim.eel!;
  const power = { ...GRID };
  const run = (seconds: number, each?: () => void) => {
    let running = false;
    for (let i = 0; i < Math.round(seconds * 30); i++) {
      running = syncFacilityMotion(anim, b, power, 0, 1 / 30);
      each?.();
    }
    return running;
  };
  return { root, anim, rig, eel, source: geo, b, power, run };
}
const shown = (node: THREE.Object3D | undefined) => !!node?.visible;

afterEach(() => {
  eelFx.arcs = true;
});

describe('Eel generator | what the display may claim', () => {
  it('shows exactly the output the simulation adds to the grid', () => {
    for (const level of [1, 2, 3] as const) for (const overload of [false, true]) {
      const shelter = createInitialShelterState('EEL', false);
      const b = machine(level);
      shelter.buildings = [b];
      shelter.power.charge = 40;
      if (overload) expect(toggleOverload(shelter).ok).toBe(true);
      const adjacency = computeAdjacency(shelter.buildings);
      const shownOutput = readEelGrid(b, shelter.power, adjacency.powerMult.get(b.uid) ?? 1);
      stepPowerGrid(shelter, 0.5, adjacency);
      expect(shelter.power.charge - 40).toBeCloseTo(shownOutput.output * 0.5, 6);
      expect(generatorOutputs(shelter, adjacency).get(b.uid)).toBeCloseTo(BUILDINGS.eel_generator.levels[level].powerPerSec!);
    }
  });
  it('rests on a full grid, and the simulation really takes nothing then', () => {
    const shelter = createInitialShelterState('EEL', false);
    const b = machine(2);
    shelter.buildings = [b];
    shelter.power.charge = 100;
    stepPowerGrid(shelter, 1, computeAdjacency(shelter.buildings));
    expect(shelter.power.charge).toBe(100);
    expect(readEelGrid(b, shelter.power, 1).resting).toBe(true);
    shelter.power.overload = true;
    expect(readEelGrid(b, shelter.power, 1).resting).toBe(false);
  });
  it('claims no output without a grid reading, while building or after breaking down', () => {
    const b = machine();
    expect(readEelGrid(b, undefined, 1).output).toBe(0);
    expect(readEelGrid({ ...b, constructionSec: 3 }, GRID, 1).output).toBe(0);
    expect(readEelGrid({ ...b, hp: 0 }, { charge: 50, overload: true }, 1)).toMatchObject({ output: 0, overload: false });
  });
  it('never writes to the snapshot', () => {
    const { b, power, run } = tank();
    const before = JSON.stringify([b, power]);
    run(12);
    expect(JSON.stringify([b, power])).toBe(before);
  });
});

describe('Eel generator | the eel', () => {
  it.each([1, 2, 3] as const)('stays inside the glass of level %s in every state', level => {
    const { rig, eel, b, power, run } = tank(level);
    const half = rig.half, limit = rig.radius;
    const check = () => {
      const p = eel.geometry.getAttribute('position').array;
      let out = 0, end = 0;
      for (let i = 0; i < p.length; i += 3) {
        out = Math.max(out, Math.hypot(p[i + 1], p[i + 2]));
        end = Math.max(end, Math.abs(p[i]));
      }
      expect(out).toBeLessThan(limit - 0.01);
      // The electrode plates stand 7.5 cm in front of the end walls.
      expect(end).toBeLessThan(half - 0.075);
    };
    run(14, check);
    power.overload = true;
    run(9, check);
    Object.assign(power, { overload: false, charge: 100 });
    run(12, check);
    b.hp = 0;
    run(6, check);
  });
  it('turns head first: the tail passes the same bend later', () => {
    const { rig, eel, power, run } = tank();
    power.charge = 100;
    run(4);
    const p = () => eel.geometry.getAttribute('position').array;
    const ends = { nose: [] as number[], tail: [] as number[] };
    const nose = 0, tail = rig.body.along.indexOf(Math.max(...rig.body.along));
    run(75, () => {
      ends.nose.push(p()[nose * 3]);
      ends.tail.push(p()[tail * 3]);
    });
    const peak = (v: number[]) => v.findIndex((x, i) => i > 60 && i < v.length - 1 && x > 0.2 && x >= v[i - 1] && x > v[i + 1]);
    const first = peak(ends.nose);
    expect(first).toBeGreaterThan(0);
    const later = ends.tail.findIndex((x, i) => i > first && x > 0.2 && x > ends.tail[i + 1]);
    expect(later - first).toBeGreaterThan(20);
  });
  it('keeps its own geometry: the shared model is untouched and freed copies are its own', () => {
    const one = tank();
    const before = Array.from(one.source.getAttribute('position').array);
    one.run(2);
    expect(one.eel.geometry).not.toBe(one.source);
    expect(Array.from(one.source.getAttribute('position').array)).toEqual(before);
    let own = 0, shared = 0;
    one.eel.geometry.addEventListener('dispose', () => own++);
    one.source.addEventListener('dispose', () => shared++);
    disposeObject3D(one.root, new Set());
    expect([own, shared]).toEqual([1, 0]);
  });
  it('lights its stripes from tail to head before every discharge, and only when feeding', () => {
    const { rig, eel, power, run } = tank();
    const glow = () => eel.geometry.getAttribute('glow').array;
    const at = (from: number, to: number) => Math.max(...glow().filter((_, i) => rig.body.stripe[i] && rig.body.along[i] > from && rig.body.along[i] < to));
    let tailFirst = 0, headFirst = 0, best = 0;
    run(20, () => {
      best = Math.max(best, at(0, 1));
      if (at(0.75, 1) > 0.6 && at(0, 0.25) < 0.2) tailFirst++;
      if (at(0, 0.25) > 0.6 && at(0.75, 1) < 0.2) headFirst++;
    });
    expect(best).toBeGreaterThan(0.9);
    expect(tailFirst).toBeGreaterThan(5);
    expect(headFirst).toBe(0);
    power.charge = 100;
    run(8);
    let rest = -1;
    run(12, () => { rest = Math.max(rest, at(0, 1)); });
    expect(rest).toBeLessThan(0);
  });
  it('gives machines on one raft different beats', () => {
    const offsets = Array.from({ length: 12 }, (_, i) => eelOffset('b_' + (i + 1)));
    const beats = offsets.map(o => Math.floor((o % 1) * 8));
    expect(new Set(beats).size).toBeGreaterThan(4);
    expect(eelOffset('b_1')).toBe(offsets[0]);
  });
});

describe('Eel generator | machine states', () => {
  it('runs one energy chain per discharge: electrode, windings, capacitors, terminals', () => {
    const { rig, run } = tank();
    const seen: string[] = [];
    let sparks = 0;
    run(24, () => {
      if (rig.sparked) sparks++;
      const now = [shown(rig.pads[0]) || shown(rig.pads[1]) ? 'pad' : '', shown(rig.lamps[0]) ? 'cap' : '', shown(rig.lamps[1]) ? 'out' : ''];
      for (const name of now) if (name && !seen.slice(-2).includes(name)) seen.push(name);
      expect(shown(rig.pads[0]) && shown(rig.pads[1])).toBe(false);
    });
    expect(sparks).toBeGreaterThanOrEqual(3);
    // About one discharge in 5.6 s: far below any flicker limit.
    expect(sparks).toBeLessThanOrEqual(5);
    const start = seen.indexOf('pad');
    expect(seen.slice(start, start + 3)).toEqual(['pad', 'cap', 'out']);
  });
  it('drops the arcs in the smooth setting but keeps the plates and lamps', () => {
    const { rig, run } = tank();
    eelFx.arcs = false;
    let pads = 0, lamps = 0;
    run(14, () => {
      expect(shown(rig.arc)).toBe(false);
      if (shown(rig.pads[0]) || shown(rig.pads[1])) pads++;
      if (shown(rig.lamps[1])) lamps++;
    });
    expect(pads).toBeGreaterThan(3);
    expect(lamps).toBeGreaterThan(3);
  });
  it('full grid: gauge full, fan still, no discharge; a new load picks up without a jump', () => {
    const { rig, eel, anim, power, run } = tank();
    run(3);
    power.charge = 100;
    run(8);
    expect(rig.needle!.rotation.z).toBeCloseTo(-2.18, 2);
    expect(anim.charge!.scale.x).toBeCloseTo(1);
    expect(shown(anim.charge)).toBe(true);
    const fan = rig.fan!.rotation.z, laps = rig.laps, geometry = eel.geometry;
    const still = run(6, () => {
      expect(rig.sparked).toBe(false);
      expect(shown(rig.arc)).toBe(false);
    });
    expect(still).toBe(false);
    expect(rig.fan!.rotation.z).toBeCloseTo(fan, 1);
    expect(rig.laps).toBeGreaterThan(laps);
    const p = () => Array.from(eel.geometry.getAttribute('position').array);
    let last = p(), jump = 0;
    power.charge = 82;
    run(8, () => {
      const now = p();
      for (let i = 0; i < now.length; i++) jump = Math.max(jump, Math.abs(now[i] - last[i]));
      last = now;
    });
    expect(jump).toBeLessThan(0.06);
    expect(eel.geometry).toBe(geometry);
    expect(rig.fan!.rotation.z).toBeLessThan(fan - 5);
    expect(rig.needle!.rotation.z).toBeCloseTo(2.18 - 4.36 * 0.82, 2);
  });
  it('a turret sipping from a full grid does not make the machine flicker', () => {
    const { rig, power, run } = tank();
    power.charge = 100;
    run(8);
    for (let i = 0; i < 4; i++) {
      power.charge = 94;
      run(0.7);
      power.charge = 100;
      run(0.5);
    }
    let low = 1, high = 0;
    for (let i = 0; i < 4; i++) {
      power.charge = 94;
      run(0.7, () => { low = Math.min(low, rig.work); high = Math.max(high, rig.work); });
      power.charge = 100;
      run(0.5, () => { low = Math.min(low, rig.work); high = Math.max(high, rig.work); });
    }
    expect(high - low).toBeLessThan(0.4);
  });
  it('raises the flag and heats the windings only while the grid is overloaded', () => {
    const { rig, power, run } = tank();
    run(3);
    expect(shown(rig.flag)).toBe(false);
    expect(rig.hot.some(shown)).toBe(false);
    power.overload = true;
    run(6);
    expect(shown(rig.flag)).toBe(true);
    expect(rig.flag!.rotation.x).toBeCloseTo(0, 2);
    expect(rig.hot.every(shown)).toBe(true);
    power.overload = false;
    run(14);
    expect(shown(rig.flag)).toBe(false);
    expect(rig.hot.some(shown)).toBe(false);
  });
  it('hangs out the sign on the damage alert but keeps feeding: worn is not broken', () => {
    const { rig, b, run } = tank();
    b.hp = b.maxHp * 0.61;
    run(3);
    expect(shown(rig.sign)).toBe(false);
    b.hp = b.maxHp * 0.6;
    const fan = rig.fan!.rotation.z;
    expect(run(3)).toBe(true);
    expect(shown(rig.sign)).toBe(true);
    expect(rig.fan!.rotation.z).toBeLessThan(fan - 5);
  });
  it('broken: fan and lamps stop, the sign hangs, the eel still drifts and the battery stays readable', () => {
    const { rig, anim, eel, b, run } = tank();
    run(3);
    b.hp = 0;
    run(8);
    const fan = rig.fan!.rotation.z;
    const before = Array.from(eel.geometry.getAttribute('position').array);
    expect(run(4)).toBe(false);
    expect(rig.fan!.rotation.z).toBeCloseTo(fan, 1);
    expect(shown(rig.sign)).toBe(true);
    expect(shown(rig.arc)).toBe(false);
    expect(Array.from(eel.geometry.getAttribute('position').array)).not.toEqual(before);
    expect(anim.charge!.scale.x).toBeCloseTo(0.6);
    expect(shown(anim.charge)).toBe(true);
    expect(rig.needle!.rotation.z).toBeCloseTo(2.18 - 4.36 * 0.6, 2);
  });
  it('keeps the older motion for a model without the new marker', () => {
    const { root, power } = tank();
    root.userData = { marineRevision: 1 };
    const anim = bindBuildingAnim('eel_generator', root);
    expect(anim.eel).toBeUndefined();
    expect(syncFacilityMotion(anim, machine(), power, 0, 0.05)).toBe(true);
    expect(anim.arc!.visible).toBe(true);
  });
});

describe('Eel generator | shipped files', () => {
  it.each([1, 2, 3] as const)('level %s keeps the old names, its tile and the budget', level => {
    const { gltf, bytes } = shipped(level);
    const names = gltf.nodes.map(n => n.name);
    expect(new Set(names).size).toBe(names.length);
    // Names and pivots older code and tools rely on, then the new moving parts.
    for (const name of [`eel_generator_lv${level}_static_atlas`, `eel_generator_lv${level}_static_mat_glass_cyan`, 'pulse', 'arc', 'fittings', 'charge', ...PARTS])
      expect(names, name).toContain(name);
    expect(gltf.scenes[0].extras).toMatchObject({ marineRevision: 1, eelRevision: 1, level });
    const mesh = (name: string) => gltf.meshes[gltf.nodes.find(n => n.name === name)!.mesh!].primitives;
    expect(mesh('pulse').every(p => p.attributes.TEXCOORD_0 !== undefined && p.attributes.COLOR_0 !== undefined)).toBe(true);
    const box = BUILDING_COLLISION_BOXES.eel_generator[level];
    for (const name of [`eel_generator_lv${level}_static_atlas`, 'fittings']) for (const p of mesh(name)) {
      const { min, max } = gltf.accessors[p.attributes.POSITION];
      expect(Math.max(-min[0], max[0])).toBeLessThanOrEqual(box.halfX);
      expect(Math.max(-min[2], max[2])).toBeLessThanOrEqual(box.halfZ);
    }
    const parent = new Map(gltf.nodes.flatMap(n => (n.children ?? []).map(c => [gltf.nodes[c].name, n.name] as const)));
    const lamps = /^(flag|sign|flux|hot|lamp|pad|arc)/;
    const usual = gltf.nodes.filter(n => n.mesh !== undefined && !lamps.test(n.name) && !lamps.test(parent.get(n.name) ?? ''));
    const tris = usual.reduce((sum, n) => sum + gltf.meshes[n.mesh!].primitives.reduce((s, p) => s + gltf.accessors[p.indices].count / 3, 0), 0);
    expect(tris).toBeGreaterThan(3500);
    expect(tris).toBeLessThanOrEqual(6500);
    expect(bytes).toBeLessThan(110 * 1024);
  });
  it('gets a new URL and is left alone by the old fitting script', () => {
    for (const level of [1, 2, 3]) expect(assetVersionQuery('eel_generator:lv' + level)).toBe('?v=2');
    expect(readFileSync('scripts/marine/bake.mjs', 'utf8')).toContain("'eel_generator:'");
    // The offline gallery embeds files by plain name, whatever version query the game asks for.
    expect(readFileSync('scripts/marine/standalone.mjs', 'utf8')).toContain(".split('?')[0]");
  });
});

describe('eel generator night halo', () => {
  it('stays on the far side of the machine wherever the camera orbits', () => {
    const material = () => new THREE.SpriteMaterial();
    const self = {
      animTime: 0, camera: new THREE.PerspectiveCamera(), shelterGroup: new THREE.Group(), lanternSprites: new Map<string, THREE.Sprite>(),
      haloWarmMat: material(), haloCyanMat: material(), haloFireMat: material()
    };
    const b = { uid: 'e', kind: 'eel_generator', gx: 1, gz: -1, level: 2, hp: 1, maxHp: 1 };
    const snap = { shelter: { buildings: [b], power: { fires: [] } } };
    const centre = buildingCenter(b.gx, b.gz, 'eel_generator', RAFT_GRID_CONFIG.tileSizeMeters);
    for (let yaw = 0; yaw < 6.28; yaw += 0.5) {
      self.camera.position.set(centre.x + Math.sin(yaw) * 20, 19, centre.z + Math.cos(yaw) * 20);
      syncLanternHalos(self as unknown as Parameters<typeof syncLanternHalos>[0], snap as unknown as Parameters<typeof syncLanternHalos>[1], 0, 0);
      const { x, z } = [...self.lanternSprites.values()][0].position;
      expect(self.lanternSprites.size).toBe(1);
      expect(x - centre.x).toBeCloseTo(-Math.sin(yaw) * 0.95);
      expect(z - centre.z).toBeCloseTo(-Math.cos(yaw) * 0.95);
    }
  });
});
