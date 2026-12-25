import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bindBuildingAnim, syncFacilityMotion } from '../src/client/render/facilityMotion.ts';
import { frontNets, frontWalls, slotPosition } from '../src/client/render/captiveActors.ts';
import { NET_BOX_SLOTS, netGoal, netShadowTurn, type NetRig } from '../src/client/render/netRig.ts';
import { readPondLayout, type PondRig } from '../src/client/render/pondRig.ts';
import { createPond, POND_CROWD, pondFx, pondModelFor, scarePond, stepPond } from '../src/client/render/pondSchool.ts';
import { shelterShadowSignature } from '../src/client/render/shadowSignature.ts';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import type { BuildingKind, PlacedBuilding, ShelterState } from '../src/shared/types.ts';

const MODELS = path.resolve(import.meta.dirname, '../public/assets/models');
const LEVELS = [1, 2, 3] as const;

interface GltfNode { name?: string; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }

/** The node tree of a shipped GLB, without decoding its meshes. */
function shipped(file: string): THREE.Group {
  const buf = fs.readFileSync(path.join(MODELS, file));
  const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
    nodes: GltfNode[]; scenes: { nodes: number[]; extras?: Record<string, unknown> }[];
  };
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

function place(kind: BuildingKind, level: 1 | 2 | 3) {
  const root = shipped(`${kind}_lv${level}.glb`);
  const anim = bindBuildingAnim(kind, root);
  const b: PlacedBuilding = {
    kind, uid: 'b_1', gx: 1, gz: 0, level, hp: 100, maxHp: 100, rotation: 0, progressSec: 0, readyQty: 0, runState: 'RUNNING'
  };
  return { root, anim, b };
}

function net(level: 1 | 2 | 3) {
  const p = place('fishing_net', level);
  const rig = p.anim.net as NetRig;
  const run = (seconds: number, side: number | null = 0, each?: () => void) => {
    for (let i = 0; i < Math.round(seconds * 30); i++) {
      syncFacilityMotion(p.anim, p.b, undefined, 0, 1 / 30, 1, side);
      each?.();
    }
  };
  const inBox = () => rig.stock.filter((s) => s.node.visible).length;
  return { ...p, rig, run, inBox };
}

describe.each(LEVELS)('fishing net level %i', (level) => {
  it('ships the parts the haul needs, room for ten fish and empty hooks for later species', () => {
    const { rig, root } = net(level);
    expect(rig).toBeDefined();
    expect(rig.stock).toHaveLength(NET_BOX_SLOTS);
    expect(rig.floats.length).toBeGreaterThanOrEqual(8);
    expect(rig.catches.length).toBeGreaterThanOrEqual(3);
    for (const hook of ['hook_fish', 'hook_puffer', 'hook_eel', 'hook_jelly', 'hook_mutant']) {
      expect(root.getObjectByName(hook)?.children, hook).toHaveLength(0);
    }
  });

  it('shows the loaded state at once instead of replaying a haul', () => {
    const { b, rig, run, inBox } = net(level);
    b.readyQty = 6;
    run(1 / 30);
    expect(rig.hauling).toBe(false);
    expect(inBox()).toBe(6);
  });

  it('reels in, comes home, tips, then goes back out, one move after the other', () => {
    const { b, rig, run, inBox } = net(level);
    run(1);
    expect(rig.reel).toBe(0);
    b.readyQty = 2;
    let tipped = 0;
    let lowest = Infinity;
    run(12, 0, () => {
      if (rig.travel > 0.01) expect(rig.reel).toBeGreaterThan(0.99);
      if (rig.tip > 0.01) expect(rig.travel).toBeGreaterThan(0.99);
      if (tipped === 0) expect(inBox()).toBeLessThanOrEqual(rig.drop > 0 ? 2 : 0);
      if (rig.tip > 0.9) tipped++;
      lowest = Math.min(lowest, rig.ropeDrop.scale.y);
    });
    expect(tipped).toBeGreaterThan(5);
    expect(lowest).toBeGreaterThan(0.05);
    expect(inBox()).toBe(2);
    expect([rig.hauling, rig.reel, rig.travel, rig.tip]).toEqual([false, 0, 0, 0]);
  });

  it('finishes a haul before the next fish is due', () => {
    const { b, rig, run } = net(level);
    run(0.5);
    b.readyQty = 1;
    run(BUILDINGS.fishing_net.levels[level].productionIntervalSec! * 0.75);
    expect(rig.hauling).toBe(false);
  });

  it('keeps the rope tied from the trolley to the net and the net on the boom line', () => {
    const { b, rig, root, run } = net(level);
    run(0.5);
    b.readyQty = 1;
    const end = new THREE.Vector3();
    const top = new THREE.Vector3();
    run(8, Math.PI / 2, () => {
      root.updateMatrixWorld(true);
      rig.ropeDrop.localToWorld(end.set(0, -1, 0));
      rig.hoist.getWorldPosition(top);
      expect(end.distanceTo(top)).toBeLessThan(1e-3);
      rig.ropeRun.localToWorld(end.set(0, 0, 1));
      rig.trolley.getWorldPosition(top);
      expect(Math.hypot(end.x - top.x, end.z - top.z)).toBeLessThan(1e-3);
    });
  });

  it('always follows the latest stock when the player keeps collecting', () => {
    const { b, rig, run, inBox } = net(level);
    run(0.5);
    for (let k = 0; k < 14; k++) {
      b.readyQty = k % 3 === 2 ? 0 : b.readyQty + 1;
      run(0.9, 0, () => expect(inBox()).toBeLessThanOrEqual(b.readyQty));
    }
    b.readyQty = 0;
    run(9);
    expect(inBox()).toBe(0);
    expect(rig.hauling).toBe(false);
    b.readyQty = 3;
    run(9);
    expect(inBox()).toBe(3);
  });

  it('hangs the net up and raises the flag only at the real cap', () => {
    const { b, rig, run } = net(level);
    b.readyQty = 9;
    run(1);
    expect(rig.flag!.visible).toBe(false);
    b.readyQty = 10;
    run(12);
    expect(rig.flag!.visible).toBe(true);
    expect(rig.reel).toBe(1);
    expect(rig.travel).toBe(0);
    b.readyQty = 0;
    run(4);
    expect(rig.flag!.visible).toBe(false);
    expect(rig.reel).toBe(0);
  });

  it('folds up without open water, still shows the stock, and turns only while folded', () => {
    const { b, rig, run, inBox } = net(level);
    run(1, 0);
    run(6, null);
    expect(rig.fold).toBe(1);
    b.readyQty = 4;
    run(1, null);
    expect(rig.hauling).toBe(false);
    expect(inBox()).toBe(4);
    let last = rig.yaw;
    run(12, Math.PI / 2, () => {
      if (rig.yaw !== last) expect(rig.fold).toBeGreaterThan(0.9);
      last = rig.yaw;
    });
    expect(rig.yaw).toBeCloseTo(Math.PI / 2);
    expect(netShadowTurn(rig, Math.PI / 2)).toBe(Math.PI / 2);
    expect(rig.reel).toBe(0);
  });

  it('stays clear of a neighbour on a straight edge and around an inner corner', () => {
    const { mouthA, mouthB, seaZ } = net(level).root.userData as Record<string, number>;
    const float = 0.09;
    expect(2 * (mouthA + float)).toBeLessThan(3);
    // Inner corner: tile (0,0) nets to the south, tile (1,1) to the west, over the same free tile.
    const inside = (x: number, z: number, cx: number, cz: number, a: number, b: number) =>
      ((x - cx) / (a + float)) ** 2 + ((z - cz) / (b + float)) ** 2 < 1;
    for (let i = 0; i < 360; i++) {
      const t = (i * Math.PI) / 180;
      const x = Math.sin(t) * (mouthA + float);
      const z = seaZ + Math.cos(t) * (mouthB + float);
      expect(inside(x, z, 3 - seaZ, 3, mouthB, mouthA)).toBe(false);
    }
  });

  it('never writes to the snapshot', () => {
    const { b, run } = net(level);
    Object.assign(b, { readyQty: 2, progressSec: 5 });
    const before = structuredClone(b);
    run(3);
    expect(b).toEqual(before);
  });
});

it('reads one goal from the snapshot', () => {
  expect(netGoal(false, true, 0, true)).toBe('stow');
  expect(netGoal(true, false, 0, false)).toBe('stow');
  expect(netGoal(true, true, 10, true)).toBe('haul');
  expect(netGoal(true, true, 10, false)).toBe('park');
  expect(netGoal(true, true, 3, false)).toBe('fish');
});

describe('decorative rafts along the front edge', () => {
  const deck = (nets: [number, number][]) => ({
    tiles: Array.from({ length: 36 }, (_, i) => ({ gx: (i % 6) - 3, gz: Math.floor(i / 6) - 3, tier: 1, hp: 100, maxHp: 100 })),
    buildings: nets.map(([gx, gz], i) => ({ kind: 'fishing_net', uid: `n${i}`, gx, gz, level: 3, hp: 100, maxHp: 100 })),
    walls: [], barricades: []
  }) as unknown as ShelterState;
  const bounds = { minGx: -3, maxGx: 2, minGz: -3, maxGz: 2 };
  it('moor outside a net that hangs there and stay put everywhere else', () => {
    const nets = frontNets(deck([[0, 2], [-1, 0], [0, -3]]), 2);
    expect(nets).toEqual([0]);
    let moved = 0;
    for (let slot = 0; slot < 8; slot++) {
      const before = slotPosition(bounds, slot);
      const after = slotPosition(bounds, slot, nets);
      expect(after.x).toBe(before.x);
      if (after.z !== before.z) moved++;
      // Mouth and floats of a level 3 net against a raft 1.32 m wide and 1.7 m long.
      const apart = Math.abs(after.x) > 0.87 + 0.66 || after.z - 0.85 > 2 * 3 + 1.97 + 0.45;
      expect(apart).toBe(true);
    }
    expect(moved).toBeGreaterThan(0);
    expect(slotPosition(bounds, 3, [])).toEqual(slotPosition(bounds, 3));
  });

  it('moor outside coral and booms in the water of the front row', () => {
    const shelter = deck([]);
    shelter.walls = [
      { uid: 'a', kind: 'coral_wall', gx: 0, gz: 3, side: 'N', level: 1, hp: 1, maxHp: 1 },
      { uid: 'b', kind: 'water_boom', gx: 0, gz: -4, side: 'S', level: 1, hp: 1, maxHp: 1 },
      { uid: 'c', kind: 'barrel_wall', gx: 1, gz: 2, side: 'S', level: 1, hp: 1, maxHp: 1 }
    ];
    const walls = frontWalls(shelter, 2);
    expect(walls).toEqual([0]);
    for (let slot = 0; slot < 8; slot++) {
      const at = slotPosition(bounds, slot, [], walls);
      // Coral reaches 1.56 m to the side and 0.78 m out from the middle of its cell.
      expect(Math.abs(at.x) > 1.56 + 0.66 || at.z - 0.85 > 9 + 0.78).toBe(true);
    }
  });
});

it('casts the crane shadow again after it has turned', () => {
  const mesh = new THREE.Group();
  const entry = [{ mesh, constructionFrame: new THREE.Group() }];
  const before = shelterShadowSignature(entry, []);
  mesh.userData.shadowTurn = Math.PI / 2;
  expect(shelterShadowSignature(entry, [])).not.toBe(before);
});

describe.each(LEVELS)('fish farm level %i', (level) => {
  const farm = () => {
    const p = place('fish_farm', level);
    const rig = p.anim.pond as PondRig;
    const run = (seconds: number) => {
      for (let i = 0; i < Math.round(seconds * 30); i++) syncFacilityMotion(p.anim, p.b, undefined, 0, 1 / 30);
    };
    return { ...p, rig, run };
  };

  it('ships an open pond without any swimming fish in the file', () => {
    const { rig, root } = farm();
    expect(rig).toBeDefined();
    expect(rig.stock).toHaveLength(10);
    root.traverse((o) => expect(o.name).not.toMatch(/swim|bream|koi|angler|volt/));
    const area = rig.layout.zones.reduce((n, z) => n + (z.x1 - z.x0) * (z.z1 - z.z0), 0);
    expect(area).toBeGreaterThan(0.95);
  });

  it('runs bubbles, pump and water only on their own real link', () => {
    const { rig, run } = farm();
    run(2);
    const lit = () => ({ air: rig.bubbles.some((x) => x.node.visible), power: rig.lampPower!.visible, water: rig.lampWater!.visible, flow: rig.flow!.visible });
    expect(lit()).toEqual({ air: false, power: false, water: false, flow: false });
    expect(rig.turn).toBeLessThan(1e-6);
    rig.links.oxygen = true;
    run(1);
    expect(lit()).toEqual({ air: true, power: false, water: false, flow: false });
    Object.assign(rig.links, { oxygen: false, watered: true });
    run(1);
    expect(lit()).toEqual({ air: false, power: false, water: true, flow: true });
    Object.assign(rig.links, { watered: false, powered: true });
    run(2);
    expect(lit()).toEqual({ air: false, power: true, water: false, flow: level === 3 });
    expect(rig.turn).toBeGreaterThan(0.5);
  });

  it('counts the real harvest in the creel and notices a collection once', () => {
    const { b, rig, run } = farm();
    b.readyQty = 7;
    run(1);
    expect(rig.stock.filter((s) => s.node.visible)).toHaveLength(7);
    b.readyQty = 0;
    run(1 / 30);
    expect(rig.collected).toBe(true);
    expect(rig.stock.some((s) => s.node.visible)).toBe(false);
    run(1 / 30);
    expect(rig.collected).toBe(false);
    b.readyQty = 10;
    run(6);
    expect(rig.flag!.visible).toBe(true);
    b.hp = 0;
    run(1);
    expect(rig.stock.some((s) => s.node.visible)).toBe(false);
  });

  it('keeps every fish in its own pool, in groups that turn at different times', () => {
    const layout = readPondLayout(farm().root.userData)!;
    const { common, special } = POND_CROWD[level];
    const s = createPond(layout, common, special, 77);
    s.special = 'koi';
    let together = 0;
    let turns = 0;
    let before = s.groups.map((g) => g.x);
    for (let i = 0; i < 30 * 90; i++) {
      stepPond(s, layout, 0, 1 / 30);
      const moved = s.groups.filter((g, k) => g.x !== before[k]).length;
      before = s.groups.map((g) => g.x);
      if (moved > 0) turns++;
      if (moved > 1) together++;
      for (const g of s.groups) {
        const z = layout.zones[g.zone];
        for (let k = g.first; k < g.first + g.count; k++) {
          const f = s.fish[k];
          expect(f.x >= z.x0 - 1e-6 && f.x <= z.x1 + 1e-6 && f.z >= z.z0 - 1e-6 && f.z <= z.z1 + 1e-6).toBe(true);
        }
      }
    }
    expect(turns).toBeGreaterThan(20);
    expect(together / turns).toBeLessThan(0.15);
  });

  it('calms down at night and bolts when fish are taken out', () => {
    const layout = readPondLayout(farm().root.userData)!;
    const pace = (night: number) => {
      const s = createPond(layout, POND_CROWD[level].common, POND_CROWD[level].special, 5);
      let sum = 0;
      for (let i = 0; i < 30 * 40; i++) {
        stepPond(s, layout, night, 1 / 30);
        sum += s.fish.reduce((n, f) => n + f.speed, 0);
      }
      return { s, mean: sum };
    };
    const day = pace(0);
    expect(pace(1).mean).toBeLessThan(day.mean * 0.6);
    const quick = () => Math.max(...day.s.fish.slice(0, POND_CROWD[level].common).map((f) => f.speed));
    const cruising = quick();
    scarePond(day.s, layout, 0.3, 0.45);
    stepPond(day.s, layout, 0, 1 / 30);
    expect(quick()).toBeGreaterThan(cruising * 1.8);
    for (let i = 0; i < 30 * 8; i++) stepPond(day.s, layout, 0, 1 / 30);
    expect(quick()).toBeLessThan(0.4);
  });
});

describe('pond species', () => {
  afterEach(() => { pondFx.full = true; });
  it('shows a rare fish only for the species the rules preview', () => {
    expect(pondModelFor('striped_bream')).toBeNull();
    expect(pondModelFor('golden_koi_king')).toBe('koi');
    expect(pondModelFor('bulb_angler')).toBe('angler');
    expect(pondModelFor('volt_eel')).toBe('volt');
    for (const l of LEVELS) expect(POND_CROWD[l].special).toBeLessThan(POND_CROWD[l].common / 2);
  });
  it.each(['bream', 'koi', 'angler', 'volt'])('ships %s as its own file', (name) => {
    const file = path.join(MODELS, 'pond', `${name}.glb`);
    expect(fs.statSync(file).size).toBeLessThan(12_000);
    expect(shipped(`pond/${name}.glb`).children).toHaveLength(1);
  });
});
