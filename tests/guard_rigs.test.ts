import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bindCoralRig, colonyShare, createCoralPose, stepCoralPose, syncCoralRig } from '../src/client/render/coralRig.ts';
import { bindGuardRig, hammerPoint, syncGuardRig } from '../src/client/render/guardMotion.ts';
import { bindOtterRig, OTTER_HITS, syncOtterRig, type OtterState } from '../src/client/render/otterRig.ts';
import { SHRIMP_BEATS, SHRIMP_DIVE_SEC, bindShrimpRig, syncShrimpRig, type ShrimpState } from '../src/client/render/shrimpRig.ts';
import { getBuildingAssetKey, getWallAssetKey } from '../src/client/render/modelLoader.ts';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { OTTER_WORK, SHRIMP, SHRIMP_FLIGHT_SEC } from '../src/shared/config/guard.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import type { BuildingKind, PlacedBuilding } from '../src/shared/types.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const MODELS = path.join(ROOT, 'public/assets/models');
const KINDS = ['otter_repair', 'snap_cannon', 'coral_wall'] as const;
const LEVELS = [1, 2, 3] as const;
const STEP = 1 / 30;

interface Gltf {
  nodes: { name?: string; mesh?: number; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes: { primitives: { indices: number }[] }[];
  accessors: { count: number }[];
  scenes: { nodes: number[]; extras?: Record<string, unknown> }[];
}

function read(kind: string, level: number) {
  const buf = fs.readFileSync(path.join(MODELS, `${kind}_lv${level}.glb`));
  return { bytes: buf.length, json: JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as Gltf };
}

/** Node tree of a building without decoding its meshes. */
function tree(kind: string, level: number): THREE.Group {
  const { json } = read(kind, level);
  const make = (i: number): THREE.Object3D => {
    const n = json.nodes[i];
    const o = new THREE.Object3D();
    o.name = n.name ?? '';
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    for (const c of n.children ?? []) o.add(make(c));
    return o;
  };
  const root = new THREE.Group();
  for (const i of json.scenes[0].nodes) root.add(make(i));
  Object.assign(root.userData, json.scenes[0].extras);
  return root;
}

function site(kind: BuildingKind, level: 1 | 2 | 3) {
  const shelter = createInitialShelterState('RIGS', false);
  const { maxHp } = BUILDINGS[kind].levels[level];
  const b: PlacedBuilding = { uid: 'x', kind, gx: 0, gz: 2, level, rotation: 0, progressSec: 0, readyQty: 0, hp: maxHp, maxHp };
  shelter.buildings = [b];
  shelter.walls = [];
  shelter.tiles = [];
  for (let gx = -3; gx < 3; gx++) for (let gz = -3; gz < 3; gz++) shelter.tiles.push({ gx, gz, tier: 1, hp: 100, maxHp: 100 });
  shelter.storage = [{ itemId: 'driftwood', qty: 14 }];
  Object.assign(shelter.defense, { fish: [], shots: [] });
  const rig = bindGuardRig(kind, tree(kind, level))!;
  return { shelter, b, rig };
}

describe('guard models', () => {
  it('ships three levels of each and says so in the model list', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(MODELS, 'manifest.json'), 'utf8')).models as Record<string, string>;
    const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/marine-models.json'), 'utf8')) as Record<string, object>;
    for (const kind of KINDS) for (const level of LEVELS) {
      const key = kind === 'coral_wall' ? getWallAssetKey(kind, level) : getBuildingAssetKey(kind, level);
      expect(manifest[key]).toBe(`${kind}_lv${level}.glb`);
      const file = fs.readFileSync(path.join(MODELS, manifest[key]));
      expect(list[key]).toMatchObject({ file: manifest[key], bytes: file.length, sha256: createHash('sha256').update(file).digest('hex') });
    }
  });

  it.each(KINDS.flatMap(k => LEVELS.map(l => [k, l] as const)))('%s level %i has its parts and a sane size', (kind, level) => {
    const { bytes, json } = read(kind, level);
    expect(bytes).toBeLessThan(120 * 1024);
    let triangles = 0;
    for (const n of json.nodes) if (n.mesh !== undefined) for (const p of json.meshes[n.mesh].primitives) triangles += json.accessors[p.indices].count / 3;
    expect(triangles).toBeGreaterThan(3000);
    expect(triangles).toBeLessThanOrEqual(9500);
    // None of them is wired to power or water, so none may show a service port.
    expect(json.nodes.some(n => /port/i.test(n.name ?? ''))).toBe(false);
  });

  it('is left alone by the old fitting pass', () => {
    const bake = fs.readFileSync(path.join(ROOT, 'scripts/marine/bake.mjs'), 'utf8');
    for (const kind of KINDS) expect(bake).toContain(`'${kind}:'`);
  });
});

describe.each(LEVELS)('otter level %i', level => {
  const start = (jobs: (number | null)[]) => {
    const rig = bindOtterRig(tree('otter_repair', level))!;
    const state = { built: true, working: true, hp: 1, wood: 3, jobs } as OtterState & { jobs: (number | null)[] };
    syncOtterRig(rig, state, 0);
    return { rig, state };
  };

  it('fetches a plank, lays it and drives the nails in with seven blows', () => {
    const { rig, state } = start([0, null]);
    expect(rig.workers).toHaveLength(OTTER_WORK[level].workers);
    let blows = 0, carried = false, farthest = 0;
    const [w] = rig.workers;
    for (let t = 0; t < 14; t += STEP) {
      state.jobs[0] = t / 14;
      syncOtterRig(rig, state, STEP);
      if (rig.hit === 0) blows++;
      carried ||= rig.carry.visible;
      farthest = Math.max(farthest, w.who.position.distanceTo(w.home));
    }
    expect(blows).toBe(OTTER_HITS);
    expect(carried && !rig.carry.visible).toBe(true);
    expect(farthest).toBeGreaterThan(0.3);
    expect(w.who.position.distanceTo(w.home)).toBeLessThan(1e-6);
    expect(w.nails.position.y).toBeCloseTo(w.nailsY, 5);
  });

  it('shows no more planks than there are and rests without a job', () => {
    const { rig, state } = start([null, null]);
    let blows = 0;
    for (let i = 0; i < 300; i++) { syncOtterRig(rig, state, STEP); blows += rig.hit >= 0 ? 1 : 0; }
    expect(blows).toBe(0);
    expect(rig.stock.filter(p => p.visible)).toHaveLength(3);
    expect(rig.workers.every(w => !w.patch.visible && !w.nails.visible)).toBe(true);
    state.wood = 0;
    syncOtterRig(rig, state, STEP);
    expect(rig.stock.some(p => p.visible)).toBe(false);
  });
});

describe('coral', () => {
  it('breaks the middle first, then left, then right, and each colony is a third', () => {
    expect([0, 1, 2].map(i => colonyShare(1, i))).toEqual([1, 1, 1]);
    expect([0, 1, 2].map(i => colonyShare(2 / 3, i))).toEqual([1, 0, 1]);
    expect([0, 1, 2].map(i => Math.round(colonyShare(1 / 3, i)))).toEqual([0, 0, 1]);
    expect([0, 1, 2].map(i => colonyShare(0, i))).toEqual([0, 0, 0]);
  });

  it('snaps at once and grows back slowly, without replaying old damage when it comes into view', () => {
    const pose = createCoralPose();
    stepCoralPose(pose, 0.2, 0);
    expect(pose.broke).toEqual([]);
    stepCoralPose(pose, 1, 10);
    stepCoralPose(pose, 0.6, STEP);
    expect(pose.broke).toEqual([1]);
    const stub = pose.size[1];
    stepCoralPose(pose, 1, STEP);
    expect(pose.size[1] - stub).toBeLessThan(0.02);
    for (let i = 0; i < 120; i++) stepCoralPose(pose, 1, STEP);
    expect(pose.size.every(s => s === 1)).toBe(true);
  });

  it.each(LEVELS)('level %i moves its three colonies and leaves the frame alone', level => {
    const root = tree('coral_wall', level);
    const rig = bindCoralRig(root)!;
    const frame = root.children.filter(o => !/^grow/.test(o.name)).map(o => [o, o.matrix.clone()] as const);
    for (const hp of [1, 0.6, 0, 0.5]) for (let i = 0; i < 30; i++) syncCoralRig(rig, { built: true, working: true, hp, swell: 1 }, STEP);
    for (const g of rig.groups) for (const v of [...g.scale.toArray(), ...g.quaternion.toArray()]) expect(Number.isFinite(v)).toBe(true);
    for (const [o, was] of frame) { o.updateMatrix(); expect(o.matrix.equals(was)).toBe(true); }
  });
});

describe.each(LEVELS)('shrimp level %i', level => {
  const fire = (x: number, z: number) => {
    const rig = bindShrimpRig(tree('snap_cannon', level))!;
    const state: ShrimpState = { built: true, working: true, hp: 1, charge: 1, aim: 0, shot: null };
    syncShrimpRig(rig, state, 0);
    state.shot = { fresh: true, x, z, ring: SHRIMP[level].ring, ageSec: 0 };
    return { rig, state };
  };

  it('snaps once, and its ring opens on the mark at the moment the simulation pushes', () => {
    expect(SHRIMP_BEATS.snap + SHRIMP_DIVE_SEC).toBeCloseTo(SHRIMP_FLIGHT_SEC, 9);
    const { rig, state } = fire(3, 7);
    let snaps = 0, opened = -1, widest = 0;
    for (let t = 0; t < 4; t += STEP) {
      syncShrimpRig(rig, state, t === 0 ? 0 : STEP);
      state.shot = null;
      snaps += rig.snapped ? 1 : 0;
      const [ring] = rig.waves;
      if (ring.visible) {
        if (opened < 0) opened = t;
        widest = Math.max(widest, ring.scale.x);
        expect([ring.position.x, ring.position.z]).toEqual([3, 7]);
      }
    }
    expect(snaps).toBe(1);
    expect(Math.abs(opened - SHRIMP_FLIGHT_SEC)).toBeLessThan(0.05);
    expect(widest).toBeGreaterThan(SHRIMP[level].ring * 0.97);
    expect(widest).toBeLessThanOrEqual(SHRIMP[level].ring);
    expect(rig.waves.some(w => w.visible) || rig.jet.visible).toBe(false);
  });

  it('points at the mark when it snaps, also across the stern', () => {
    for (const [x, z] of [[4, 6], [-6, 2], [1, -8]]) {
      const { rig, state } = fire(x, z);
      for (let i = 0; i <= SHRIMP_BEATS.snap / STEP; i++) { syncShrimpRig(rig, state, i ? STEP : 0); state.shot = null; }
      const off = rig.yaw - Math.atan2(x, z);
      expect(Math.abs(Math.atan2(Math.sin(off), Math.cos(off)))).toBeLessThan(0.02);
    }
  });
});

describe('fed from the authoritative building', () => {
  it('otter: hammers with the job of the state, pauses without planks, sparks at the nail', () => {
    const { shelter, b, rig } = site('otter_repair', 3);
    Object.assign(b, { repairTargets: ['t:1,1', null], progressSec: 5 });
    let sparks = 0;
    const at = new THREE.Vector3();
    for (let i = 0; i < 90; i++) {
      // Snapshots come at 10 Hz, frames at 30.
      if (i % 3 === 0) b.progressSec = 5 + i * STEP;
      expect(syncGuardRig(rig, shelter, b, STEP)).toBe(true);
      if (hammerPoint(rig, at)) sparks++;
      expect(Math.abs(rig.seconds[0] - (5 + i * STEP))).toBeLessThan(0.2);
    }
    expect(sparks).toBeGreaterThan(0);
    shelter.storage = [{ itemId: 'driftwood', qty: 10 }];
    expect(syncGuardRig(rig, shelter, b, STEP)).toBe(false);
    expect(rig.otter!.stock.some(p => p.visible)).toBe(false);
  });

  it('shrimp: turns to the open water, plays each shot once and follows a mark that swims on', () => {
    const { shelter, b, rig } = site('snap_cannon', 2);
    shelter.buildings.push();
    syncGuardRig(rig, shelter, b, STEP);
    expect(rig.mesh.rotation.y).toBeCloseTo(0, 5);
    const shot = { id: 7, fromUid: b.uid, level: 2 as const, snap: 'fish' as const, fromX: 0, fromY: 1.2, fromZ: 6, toX: 2, toY: 0, toZ: 12, ageSec: 0.02, flightSec: SHRIMP_FLIGHT_SEC };
    shelter.defense.shots = [shot];
    let snaps = 0;
    for (let i = 0; i < 60; i++) {
      syncGuardRig(rig, shelter, b, STEP);
      if (rig.shrimp!.snapped) snaps++;
      shot.ageSec += STEP;
      if (shot.ageSec < SHRIMP_FLIGHT_SEC) shot.toX += 0.02;
      else Object.assign(shot, { landed: true });
    }
    expect(snaps).toBe(1);
    expect(rig.shrimp!.mark.x).toBeCloseTo(shot.toX, 1);
    expect(rig.shrimp!.mark.z).toBeCloseTo(6, 5);
  });

  it('shrimp: a shot that is half over when the raft comes into view is not replayed', () => {
    const { shelter, b, rig } = site('snap_cannon', 1);
    shelter.defense.shots = [{ id: 3, fromUid: b.uid, level: 1, snap: 'fish', fromX: 0, fromY: 1, fromZ: 6, toX: 0, toY: 0, toZ: 12, ageSec: 0.9, flightSec: SHRIMP_FLIGHT_SEC }];
    for (let i = 0; i < 30; i++) { syncGuardRig(rig, shelter, b, STEP); expect(rig.shrimp!.snapped).toBe(false); }
  });
});
