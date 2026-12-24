import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bindCrabRig, crabStep, CRAB_REST, syncCrabRig, type CrabState } from '../src/client/render/crabRig.ts';
import { bindOysterRig, oysterStep, syncOysterRig, type OysterState } from '../src/client/render/oysterRig.ts';
import { bindSpongeRig, spongeStep, SPONGE_ROUND_SEC, syncSpongeRig, type SpongeState } from '../src/client/render/spongeRig.ts';
import { BUILDINGS, BUILDING_ORDER } from '../src/shared/config/buildings.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const PREVIEW = path.join(ROOT, 'scripts/marine/preview');
const KINDS = ['sponge_filter', 'crab_salvage', 'oyster_farm'] as const;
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

/** Runs a rig at 30 steps a second and calls `each` after every step. */
function runner<R, S>(rig: R, state: S, sync: (r: R, s: S, dt: number) => boolean) {
  sync(rig, state, 0);
  return (seconds: number, each?: () => void) => {
    for (let i = 0; i < Math.round(seconds / STEP); i++) {
      sync(rig, state, STEP);
      each?.();
    }
  };
}

function sponge(level: number, patch: Partial<SpongeState> = {}) {
  const rig = bindSpongeRig(tree('sponge_filter', level))!;
  const state: SpongeState = { built: true, working: true, hp: 1, sediment: 0.2, clean: 0.5, ...patch };
  return { rig, state, run: runner(rig, state, syncSpongeRig) };
}

function crab(level: number, patch: Partial<CrabState> = {}) {
  const root = tree('crab_salvage', level);
  const rig = bindCrabRig(root)!;
  const state: CrabState = { built: true, working: true, hp: 1, progress: 0, bins: rig.bins.map(() => 1), binCap: 4, souvenirs: 0, ...patch };
  return { root, rig, state, run: runner(rig, state, syncCrabRig), shown: () => rig.bins.map(b => b.shown) };
}

function oyster(level: number, patch: Partial<OysterState> = {}) {
  const root = tree('oyster_farm', level);
  const rig = bindOysterRig(root)!;
  const state: OysterState = { built: true, working: true, hp: 1, ready: 0, progress: 0, swell: 0, ...patch };
  const open = () => rig.shells.filter(s => s.lid.rotation.x < -0.6).length;
  return { root, rig, state, run: runner(rig, state, syncOysterRig), open };
}

describe('ecology samples stay out of the game', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PREVIEW, 'manifest.json'), 'utf8')).models as Record<string, string>;

  it('lists three levels of each sample in the gallery folder only', () => {
    expect(Object.keys(manifest).sort()).toEqual(KINDS.flatMap(k => LEVELS.map(l => `${k}:lv${l}`)).sort());
    const shipped = fs.readFileSync(path.join(ROOT, 'public/assets/models/manifest.json'), 'utf8');
    const files = fs.readdirSync(path.join(ROOT, 'public/assets/models'), { recursive: true }).map(String);
    for (const kind of KINDS) {
      expect(shipped).not.toContain(kind);
      expect(files.some(f => f.includes(kind))).toBe(false);
      expect(kind in BUILDINGS).toBe(false);
      expect(BUILDING_ORDER as readonly string[]).not.toContain(kind);
    }
  });

  it('is not imported by any game source file', () => {
    const rigs = /from '[^']*\/(spongeRig|crabRig|oysterRig|ecologyRig)\.ts'/;
    const own = new Set(['spongeRig.ts', 'crabRig.ts', 'oysterRig.ts']);
    const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).map(String).filter(f => f.endsWith('.ts') && !own.has(path.basename(f)));
    expect(files.filter(f => rigs.test(fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')))).toEqual([]);
  });

  it.each(KINDS.flatMap(k => LEVELS.map(l => [k, l] as const)))('%s level %i is a complete model within its budget', (kind, level) => {
    const { bytes, json } = read(kind, level);
    expect(bytes).toBeLessThan(120 * 1024);
    let triangles = 0;
    for (const n of json.nodes) {
      if (n.mesh === undefined) continue;
      for (const p of json.meshes[n.mesh].primitives) triangles += json.accessors[p.indices].count / 3;
    }
    expect(triangles).toBeGreaterThan(3000);
    expect(triangles).toBeLessThanOrEqual(9000);
    const names = json.nodes.map(n => n.name);
    for (const name of ['flag', 'sign', 'fittings', `${kind}_lv${level}_static_atlas`]) expect(names).toContain(name);
    // None of them is wired to power or water, so none may show a service port.
    expect(names.some(n => /port/i.test(n ?? ''))).toBe(false);
  });
});

describe.each(LEVELS)('sponge filter level %i', level => {
  it('soaks, squeezes, drains and springs back in that order', () => {
    const { rig, state, run } = sponge(level);
    const seen: string[] = [];
    run(SPONGE_ROUND_SEC * 1.05, () => {
      const now = spongeStep(rig, state);
      if (seen.at(-1) !== now) seen.push(now);
    });
    expect(seen).toEqual(['inflow', 'press', 'drain', 'rebound', 'inflow']);
  });

  it('never lets a sponge poke through the plate or its trays', () => {
    const { rig, run } = sponge(level);
    run(SPONGE_ROUND_SEC * 2, () => {
      for (const c of rig.columns) {
        const top = c.sponges.at(-1)!.node;
        expect(top.position.y + rig.spongeH * top.scale.y).toBeLessThanOrEqual(c.plate.position.y + 0.012);
        c.trays.forEach((tray, i) => {
          const below = c.sponges[i].node;
          expect(tray.position.y).toBeCloseTo(below.position.y + rig.spongeH * below.scale.y, 5);
        });
      }
    });
  });

  it('finishes the squeeze and rests with the plate up when the water stops or the box is full', () => {
    for (const patch of [{ working: false }, { sediment: 1 }]) {
      const { rig, state, run } = sponge(level);
      run(SPONGE_ROUND_SEC * 0.62);
      Object.assign(state, patch);
      run(SPONGE_ROUND_SEC);
      for (const c of rig.columns) {
        expect(c.plate.position.y).toBeCloseTo(rig.plateY, 5);
        expect(c.mud!.visible).toBe(false);
      }
      expect(rig.sludge!.visible).toBe(false);
      expect(rig.notices.flag!.visible).toBe(patch.sediment === 1);
    }
  });

  it('keeps its place after a long run, and stands still while paused or unbuilt', () => {
    const { rig, state, run } = sponge(level);
    run(SPONGE_ROUND_SEC * 60);
    expect(rig.columns[0].at).toBeGreaterThanOrEqual(0);
    expect(rig.columns[0].at).toBeLessThan(1);
    if (rig.columns[1]) expect(Math.abs(((rig.columns[1].at - rig.columns[0].at + 1) % 1) - 0.5)).toBeLessThan(0.01);
    const at = rig.columns[0].at;
    syncSpongeRig(rig, state, 0);
    state.built = false;
    run(3);
    expect(rig.columns[0].at).toBe(at);
    expect(state.sediment).toBe(0.2);
  });
});

describe.each(LEVELS)('crab salvage station level %i', level => {
  it('rests on deck first, then dives; the first frame plays nothing', () => {
    const { rig, state, run } = crab(level, { progress: CRAB_REST - 0.05 });
    run(2);
    expect(crabStep(rig)).toBe('rest');
    state.progress = 0.5;
    const seen: string[] = [];
    run(8, () => { if (seen.at(-1) !== crabStep(rig)) seen.push(crabStep(rig)); });
    expect(seen).toEqual(['dive', 'search']);
    const late = crab(level, { progress: 0.8 });
    expect(crabStep(late.rig)).toBe('search');
  });

  it('carries the cage clear of bins and rim, with the ropes tight, all the way out and back', () => {
    const { rig, state, run } = crab(level, { progress: 0.5 });
    const magnet = level === 1 ? 0 : 0.205;
    const check = () => {
      const { y, z } = rig.cage.position;
      // Over the bins (z .40-.90) and the deck edge (z 1.5), measured at the lowest hanging part.
      if (z > 0.06 && z < 1.4) expect(y - rig.bail - magnet).toBeGreaterThanOrEqual(0.622);
      const top = rig.ropeDrop.position;
      expect(top.y - rig.ropeDrop.scale.y).toBeCloseTo(y, 5);
      expect(top.y - Math.cos(rig.frame.rotation.x) * rig.arm - rig.footY).toBeCloseTo(0, 5);
      const run3 = new THREE.Vector3(0, 0, rig.ropeRun.scale.z).applyEuler(rig.ropeRun.rotation).add(rig.ropeRun.position);
      expect(run3.distanceTo(top)).toBeLessThan(1e-4);
    };
    run(9, check);
    state.bins = state.bins.map((n, i) => n + Number(i === 0));
    run(9, check);
    expect(rig.returning).toBe(false);
  });

  it('delivers exactly what the state gained and never shows more', () => {
    const { rig, state, run, shown } = crab(level, { progress: 0.6 });
    run(6);
    run(6);
    expect(shown()).toEqual(rig.bins.map(() => 1));
    state.bins = rig.bins.map((_, i) => (i === 1 ? 3 : 2));
    state.progress = 0;
    run(16, () => shown().forEach((n, i) => expect(n).toBeLessThanOrEqual(state.bins[i])));
    expect(shown()).toEqual([...state.bins]);
    expect(crabStep(rig)).toBe('rest');
    // Somebody took it all: the bins empty at once.
    state.bins = rig.bins.map(() => 0);
    run(STEP);
    expect(shown().every(n => n === 0)).toBe(true);
    expect(rig.bins.every(b => !b.fill.visible)).toBe(true);
  });

  it('puts souvenirs on the shelf and never in a bin', () => {
    const { rig, state, run, shown } = crab(level);
    run(1);
    expect(rig.shelf.map(o => o!.visible)).toEqual([false, false]);
    state.souvenirs = 1;
    run(4);
    expect(rig.shelf.map(o => o!.visible)).toEqual([true, false]);
    expect(shown()).toEqual(rig.bins.map(() => 1));
  });

  it('comes home and raises the flag when full, and when the work stops', () => {
    const { rig, state, run } = crab(level, { progress: 0.6 });
    run(1);
    state.bins = rig.bins.map(() => 4);
    run(16);
    expect(rig.tilt).toBe(0);
    expect(rig.lift).toBe(0);
    expect(rig.notices.flag!.visible).toBe(true);
    const idle = crab(level, { progress: 0.6 });
    idle.run(1);
    idle.state.working = false;
    idle.run(8);
    expect(crabStep(idle.rig)).toBe('rest');
    expect(idle.rig.notices.flag!.visible).toBe(false);
  });
});

describe.each(LEVELS)('oyster rack level %i', level => {
  const cap = [3, 6, 7][level - 1];

  it('opens one shell per ripe pearl and no other', () => {
    const { rig, state, run, open } = oyster(level);
    expect(rig.shells).toHaveLength(cap);
    for (let n = 0; n <= cap; n++) {
      state.ready = n;
      run(4);
      expect(open()).toBe(n);
      expect(rig.notices.flag!.visible).toBe(n === cap);
    }
    expect(oysterStep(rig, state)).toBe('full');
  });

  it('shows growth by a wider gap and a larger pearl, and only for the next shell', () => {
    const { rig, state, run } = oyster(level, { ready: 1, progress: 0.1 });
    run(3);
    const early = { gap: rig.shells[1].gape, size: rig.shells[1].size };
    state.progress = 0.95;
    run(3);
    expect(rig.shells[1].gape).toBeGreaterThan(early.gap + 0.1);
    expect(rig.shells[1].size).toBeGreaterThan(early.size + 0.4);
    expect(rig.shells[1].lid.rotation.x).toBeGreaterThan(-0.6);
    expect(rig.shells[2].size).toBeCloseTo(0.25, 5);
  });

  it('sends collected pearls to their seats, shuts the shells and closes the box', () => {
    const { rig, state, run, open } = oyster(level, { ready: cap });
    run(1);
    state.ready = 0;
    let most = 0;
    let widest = 0;
    run(2.2 + cap * 0.16, () => {
      most = Math.max(most, rig.shells.filter(s => s.gem.visible).length);
      widest = Math.min(widest, rig.boxLid!.rotation.x);
      for (const s of rig.shells) expect(s.pearl.visible && s.gem.visible).toBe(false);
    });
    expect(most).toBe(cap);
    expect(widest).toBeLessThan(-1.6);
    for (const s of rig.shells) if (s.hop !== null) expect(s.gem.position.distanceTo(s.seat)).toBeLessThan(1e-6);
    run(4);
    expect(open()).toBe(0);
    expect(rig.boxLid!.rotation.x).toBeGreaterThan(-0.1);
    expect(rig.shells.every(s => s.hop === null && !s.gem.visible)).toBe(true);
  });

  it('swings harder and shuts further in a storm, without drifting', () => {
    const { rig, state, run } = oyster(level, { ready: cap });
    const reach = (seconds: number) => {
      let most = 0;
      run(seconds, () => { most = Math.max(most, Math.abs(rig.trays[0].rotation.x)); });
      return most;
    };
    const calm = reach(12);
    const lid = rig.shells[0].lid.rotation.x;
    state.swell = 1;
    run(4);
    expect(reach(12)).toBeGreaterThan(calm * 3);
    expect(rig.shells[0].lid.rotation.x).toBeGreaterThan(lid + 0.25);
    expect(reach(300)).toBeLessThan(0.2);
  });
});

describe('ecology samples', () => {
  it('drop the wrench sign when worn and lift it after a repair', () => {
    for (const { rig, state, run } of [sponge(1), crab(1), oyster(1)]) {
      run(0.5);
      expect(rig.notices.sign!.visible).toBe(false);
      state.hp = 0.2;
      run(2);
      expect(rig.notices.sign!.visible).toBe(true);
      state.hp = 1;
      run(2);
      expect(rig.notices.sign!.visible).toBe(false);
    }
  });

  it('refuse a model of another revision', () => {
    for (const [kind, bind] of [['sponge_filter', bindSpongeRig], ['crab_salvage', bindCrabRig], ['oyster_farm', bindOysterRig]] as const) {
      const root = tree(kind, 1);
      root.userData.ecologyRevision = 0;
      expect(bind(root)).toBeUndefined();
    }
  });
});
