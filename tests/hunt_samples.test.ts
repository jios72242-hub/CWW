import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bindAlgaeRig, syncAlgaeRig, type AlgaeState } from '../src/client/render/algaeRig.ts';
import { ANGLER_BEATS, bindAnglerRig, syncAnglerRig, type AnglerState } from '../src/client/render/anglerRig.ts';
import { bindInkRig, INK_BEATS, syncInkRig, type InkState } from '../src/client/render/inkRig.ts';
import { bindSharkRig, SHARK_TIMES, syncSharkRig, type SharkState } from '../src/client/render/sharkRig.ts';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { WALL_DEFS } from '../src/shared/config/walls.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const PREVIEW = path.join(ROOT, 'scripts/marine/preview');
const KINDS = ['ink_smoker', 'angler_lure', 'algae_fuel', 'shark_patrol'] as const;
const LEVELS = [1, 2, 3] as const;
const STEP = 1 / 30;

interface Gltf {
  nodes: { name?: string; mesh?: number; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes: { primitives: { indices: number }[] }[];
  accessors: { count: number }[];
  scenes: { nodes: number[]; extras?: Record<string, unknown> }[];
}

function read(kind: string, level: number) {
  const buf = fs.readFileSync(path.join(PREVIEW, `${kind}_lv${level}.glb`));
  return { bytes: buf.length, json: JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as Gltf };
}

/** Node tree of a sample without decoding its meshes. */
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

/** Runs a rig at 30 steps a second and calls `each` with the time after every step. */
function runner<R, S>(rig: R, state: S, sync: (r: R, s: S, dt: number) => void) {
  sync(rig, state, 0);
  return (seconds: number, each?: (t: number) => void) => {
    for (let i = 1; i <= Math.round(seconds / STEP); i++) {
      sync(rig, state, STEP);
      each?.(i * STEP);
    }
  };
}

const base = { built: true, working: true, hp: 1 };
const shown = (list: THREE.Object3D[]) => list.filter(o => o.visible).length;

describe('hunt samples stay out of the game', () => {
  it('lists three levels of each sample in the gallery folder only', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PREVIEW, 'manifest.json'), 'utf8')).models as Record<string, string>;
    expect(Object.keys(manifest).sort()).toEqual(KINDS.flatMap(k => LEVELS.map(l => `${k}:lv${l}`)).sort());
    for (const [key, file] of Object.entries(manifest)) expect(file).toBe(`${key.replace(':', '_')}.glb`);
    const published = fs.readdirSync(path.join(ROOT, 'public'), { recursive: true }).map(String);
    const list = fs.readFileSync(path.join(ROOT, 'public/assets/models/manifest.json'), 'utf8');
    for (const kind of KINDS) {
      expect(list).not.toContain(kind);
      expect(published.some(f => f.includes(kind))).toBe(false);
      expect(kind in BUILDINGS || kind in WALL_DEFS).toBe(false);
    }
  });

  it('is not imported by any game source file', () => {
    const rigs = /from '[^']*\/(inkRig|anglerRig|algaeRig|sharkRig)\.ts'/;
    const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).map(String).filter(f => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter(f => rigs.test(fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')))).toEqual([]);
  });

  it.each(KINDS.flatMap(k => LEVELS.map(l => [k, l] as const)))('%s level %i is a complete model of a sane size', (kind, level) => {
    const { bytes, json } = read(kind, level);
    expect(bytes).toBeLessThan(120 * 1024);
    let triangles = 0;
    for (const n of json.nodes) if (n.mesh !== undefined) for (const p of json.meshes[n.mesh].primitives) triangles += json.accessors[p.indices].count / 3;
    expect(triangles).toBeGreaterThan(5000);
    // Every node counts, with nine puffs of smoke or two sharks that are not all on screen at once.
    expect(triangles).toBeLessThanOrEqual(14500);
  });

  it.each(KINDS.flatMap(k => LEVELS.map(l => [k, l] as const)))('%s level %i shows the repair sign only when damaged', (kind, level) => {
    const root = tree(kind, level);
    const state = { ...base, progress: 0.3, ready: 0, stock: 0.5, feed: 1, food: 4 };
    const [rig, sync] = {
      ink_smoker: [bindInkRig(root), syncInkRig], angler_lure: [bindAnglerRig(root), syncAnglerRig],
      algae_fuel: [bindAlgaeRig(root), syncAlgaeRig], shark_patrol: [bindSharkRig(root), syncSharkRig]
    }[kind] as [object, (r: object, s: typeof state, dt: number) => void];
    const run = runner(rig, state, sync);
    const sign = root.getObjectByName('sign')!;
    run(1);
    expect(sign.visible).toBe(false);
    state.hp = 0.2;
    run(2);
    expect(sign.visible).toBe(true);
    // It stands on its feet: hinged at the ground, upright.
    expect(Math.abs(sign.rotation.x)).toBeLessThan(0.05);
  });

  it('turns down a model that lacks its parts', () => {
    const empty = new THREE.Group();
    for (const bind of [bindInkRig, bindAnglerRig, bindAlgaeRig, bindSharkRig]) expect(bind(empty)).toBeUndefined();
  });
});

describe.each(LEVELS)('ink smoker level %i', level => {
  const start = (patch: Partial<InkState> = {}) => {
    const rig = bindInkRig(tree('ink_smoker', level))!;
    const state: InkState = { ...base, progress: 0, ready: 0, ...patch };
    return { rig, state, run: runner(rig, state, syncInkRig) };
  };

  it('fills, corks and hangs up one flask without counting it as ready itself', () => {
    const { rig, state, run } = start();
    expect(rig.slots).toHaveLength(Math.min(2, level));
    let filled = 0, corkedAt = 0;
    run(9, t => {
      state.progress = Math.min(1, t / 9);
      const before = filled;
      filled = rig.fill.scale.y;
      expect(filled).toBeGreaterThanOrEqual(before - 1e-9);
      if (rig.cork.visible && !corkedAt) corkedAt = state.progress;
      expect(shown(rig.puffs)).toBe(0);
    });
    expect(corkedAt).toBeGreaterThanOrEqual(INK_BEATS.full);
    expect(rig.flask.visible).toBe(false);
    expect(shown(rig.bombs)).toBe(1);
    expect(state.ready).toBe(0);
  });

  it('answers a finished flask with one test shot from every nozzle, then rests when the rack is full', () => {
    const { rig, state, run } = start({ progress: 0.98 });
    run(0.5);
    state.ready = rig.slots.length;
    state.progress = 0;
    let most = 0;
    run(1.6, () => { most = Math.max(most, shown(rig.puffs)); });
    expect(most).toBeGreaterThanOrEqual(level === 3 ? 6 : 3);
    run(4);
    expect(shown(rig.puffs)).toBe(0);
    expect(rig.flask.visible).toBe(false);
    expect(shown(rig.bombs)).toBe(rig.slots.length);
    expect(rig.lids.rotation.x).toBeGreaterThan(0.25);
  });
});

describe.each(LEVELS)('angler lure level %i', level => {
  const start = (patch: Partial<AnglerState> = {}) => {
    const rig = bindAnglerRig(tree('angler_lure', level))!;
    const state: AnglerState = { ...base, progress: 0, stock: 0.3, ...patch };
    return { rig, state, run: runner(rig, state, syncAnglerRig) };
  };

  it('has a second lamp on level 3 only and a cage from level 2', () => {
    const { rig } = start();
    expect(rig.rods).toHaveLength(level === 3 ? 2 : 1);
    expect(!!rig.hoist).toBe(level > 1);
  });

  it('opens for the leaping fish and shuts behind it', () => {
    const { rig, state, run } = start();
    let leap = -Infinity, open = -1, shut = 0;
    run(7.6, t => {
      state.progress = t / 7.6;
      if (state.progress >= 1) return;
      if (rig.prey[0].visible) leap = Math.max(leap, rig.prey[0].position.y);
      if (level === 3) return;
      if (Math.abs(state.progress - (ANGLER_BEATS.bite - 0.03)) < 0.005) open = rig.jaw.rotation.x;
      if (Math.abs(state.progress - (ANGLER_BEATS.bite + 0.05)) < 0.005) shut = rig.jaw.rotation.x;
      // The rig has seen the progress of the step before.
      if (state.progress > ANGLER_BEATS.bite + 0.01) expect(rig.prey[0].visible).toBe(false);
    });
    expect(leap).toBeGreaterThan(1);
    if (level === 3) return;
    expect(open).toBeGreaterThan(-0.1);
    expect(shut).toBeLessThan(-0.8);
  });

  it('sleeps by day: lamps out, eyes and mouth shut, no fish, yet it breathes', () => {
    const { rig, state, run } = start({ progress: 0.5 });
    run(1);
    state.working = false;
    run(4);
    const breath = new Set<string>();
    run(4, () => {
      breath.add(rig.fish.o.scale.x.toFixed(4));
      expect(shown(rig.prey)).toBe(0);
    });
    for (const { glow } of rig.rods) expect(glow.scale.x).toBeLessThan(0.03);
    expect(rig.lids.rotation.x).toBeGreaterThan(1.8);
    expect(rig.jaw.rotation.x).toBeLessThan(-0.6);
    expect(breath.size).toBeGreaterThan(20);
  });
});

describe.each(LEVELS)('algae fuel level %i', level => {
  const start = (patch: Partial<AlgaeState> = {}) => {
    const rig = bindAlgaeRig(tree('algae_fuel', level))!;
    const state: AlgaeState = { ...base, progress: 0, ready: 0, feed: 1, ...patch };
    return { rig, state, run: runner(rig, state, syncAlgaeRig) };
  };

  it('shows the oil that the state holds, can by can', () => {
    const { rig, state, run } = start({ ready: level - 1, progress: 0.4 });
    expect(rig.cans).toHaveLength(level);
    expect(rig.tubes).toHaveLength(level + 3);
    run(2);
    expect(rig.cans.map(c => Math.round(c.oil.scale.y * 10) / 10)).toEqual([...Array(level - 1).fill(1), 0.4]);
    state.ready = 0;
    state.progress = 0;
    run(0.1);
    expect(rig.cans.some(c => c.oil.visible)).toBe(false);
  });

  it.each([['every can is full', { ready: level }], ['there is no seaweed', { working: false, feed: 0 }]])('stops the wheel when %s, while the algae live on', (_, patch) => {
    const { rig, state, run } = start();
    run(2);
    const turning = rig.wheel.rotation.z;
    expect(turning).toBeGreaterThan(1);
    Object.assign(state, patch);
    run(6);
    const [still, rise] = [rig.wheel.rotation.z, rig.rise];
    run(2);
    expect(rig.wheel.rotation.z - still).toBeLessThan(0.01);
    expect(rig.rise).toBeGreaterThan(rise + 0.2);
    expect(rig.stream.visible).toBe(false);
    expect(rig.cans.some(c => c.drop.visible)).toBe(false);
  });
});

describe.each(LEVELS)('shark patrol level %i', level => {
  const start = (patch: Partial<SharkState> = {}) => {
    const rig = bindSharkRig(tree('shark_patrol', level))!;
    const state: SharkState = { ...base, food: 4, ...patch };
    return { rig, state, run: runner(rig, state, syncSharkRig) };
  };

  it('feeds first, passes an open gate, and comes home to stay once the fish are gone', () => {
    const { rig, state, run } = start();
    expect(rig.sharks).toHaveLength(level === 3 ? 2 : 1);
    const [shark] = rig.sharks;
    const log: string[] = [];
    run(SHARK_TIMES.home + SHARK_TIMES.bite + SHARK_TIMES.round + 1, () => {
      if (shark.out) state.food = 0;
      const now = shark.hold > 0 ? 'bite' : shark.out ? 'out' : 'home';
      if (log.at(-1) !== now) log.push(now);
      const { x, z } = shark.body.position;
      if (shark.out && Math.abs(z - 4.15) < 0.15 && Math.abs(x) < 0.5) expect(rig.open).toBeGreaterThan(0.6);
      expect(rig.sharks.filter(k => k.hold > 0).length).toBeLessThanOrEqual(1);
    });
    expect(log).toEqual(['home', 'bite', 'out', 'home']);
  });

  it('moves without a jump from the ring to the hook, out and back', () => {
    const { rig, run } = start();
    const last = rig.sharks.map(k => k.body.position.clone());
    run(45, () => rig.sharks.forEach((k, i) => {
      expect(k.body.position.distanceTo(last[i])).toBeLessThan(0.12);
      last[i].copy(k.body.position);
    }));
  });

  it.each([['the box is empty', { food: 0 }], ['the station stands still', { working: false }]])('stays in the ring when %s', (_, patch) => {
    const { rig, run } = start(patch);
    run(30, () => {
      for (const k of rig.sharks) {
        expect(k.out).toBe(false);
        expect(k.body.position.z).toBeLessThan(4);
      }
    });
    expect(rig.open).toBeLessThan(0.01);
  });
});
