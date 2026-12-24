import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { bindBuildingAnim, carryBuildingAnim, syncFacilityMotion } from '../src/client/render/facilityMotion.ts';
import { OXYGEN_RACK_SLOTS } from '../src/client/render/pufferRig.ts';
import { assetVersionQuery } from '../src/client/render/modelLoader.ts';
import { stepShelterTick } from '../src/shared/sim/shelterSim.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { chooseOxygenFocus } from '../src/client/render/pufferOxygen.ts';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import type { PlacedBuilding } from '../src/shared/types.ts';

function machine(uid = 'one', gx = 0): PlacedBuilding {
  return { uid, gx, gz: 0, kind:'puffer_oxygen', level:3, rotation:0, hp:240, maxHp:240, progressSec:0, readyQty:0 };
}

describe('Puffer oxygen | local rendering only', () => {
  it('keeps one close model and avoids oscillation at a focus or zoom boundary', () => {
    const a = machine(), b = machine('two',1);
    const pick = (x:number, zoom:number, current?:string) =>
      chooseOxygenFocus([a,b],{x,z:0},3,zoom,current);
    expect(pick(0,1)).toBe(a.uid);
    expect(pick(1.6,1.09,a.uid)).toBe(a.uid);
    expect(pick(3,1,a.uid)).toBe(b.uid);
    expect(pick(0,1.35,a.uid)).toBeUndefined();
    expect(pick(15,1)).toBeUndefined();
    a.constructionSec = 1;
    b.hp = 0;
    expect(pick(0,.7)).toBeUndefined();
  });
  it('uses each real production interval, never granting inventory or ticking a broken unit', () => {
    const root = new THREE.Group();
    root.userData.oxygenRevision = 2;
    for (const name of ['pulse','needle','turbine','fin_L','fin_R','air0','stock']) {
      const part = new THREE.Group();
      part.name = name;
      root.add(part);
    }
    const a = bindBuildingAnim('puffer_oxygen',root);
    const b = machine();
    const tick = () => syncFacilityMotion(a,b,undefined,0,.05);
    tick();
    expect(a.stock!.visible).toBe(false);
    for (const level of [1,2,3] as const) {
      b.level = level;
      b.progressSec = BUILDINGS.puffer_oxygen.levels[level].productionIntervalSec! / 2;
      const before = { ...b };
      tick();
      expect(Math.abs(a.oxygen!.dial!.quaternion.z)).toBeLessThan(.03);
      expect(b).toEqual(before);
    }
    b.readyQty = 2;
    tick();
    expect(a.stock!.visible).toBe(true);
    b.readyQty = 0;
    tick();
    expect(a.stock!.visible).toBe(false);
    const angle = a.turbine!.rotation.z;
    b.hp = 0;
    expect(tick()).toBe(false);
    expect(a.turbine!.rotation.z).toBe(angle);
    expect(a.oxygen!.plumes[0]!.node.visible).toBe(false);
  });
  it.each([1,2,3])('ships matching near and far models for level %s', level => {
    for (const detail of [false,true]) {
      const file = readFileSync('public/assets/'+(detail?'detail':'models')+'/puffer_oxygen_lv'+level+'.glb');
      const gltf = JSON.parse(file.toString('utf8',20,20+file.readUInt32LE(12)));
      expect(gltf.scenes[0].extras).toMatchObject({marineRevision:1,oxygenRevision:2,closeup:detail,level});
      const names = gltf.nodes.map((n:{name:string})=>n.name);
      for (const n of ['stock','pulse','bellGlass','fittings','needle','fin_L','fin_R','turbine'])
        expect(names).toContain(n);
      if (detail) {
        expect(names).toContain('eye_L');
        expect(names).toContain('tail');
      }
      expect(file.length).toBeLessThan(detail ? 410000 : 64 * 1024);
    }
  });
});

/** Same node names and rest positions as the shipped level 1 GLB. */
function walkingBeam() {
  const root = new THREE.Group();
  root.userData.oxygenRevision = 2;
  const at: Record<string, [number, number]> = {
    bellows: [-.21,1.6], linkL: [-.21,1.77], beam: [.2,1.86], piston: [.56,1.86], flag: [-.7,.99],
    needle: [0,0], turbine: [.56,.55], pulse: [-.21,1], stock: [0,0], air0: [.1,.72]
  };
  for (const [name,[x,y]] of Object.entries(at)) {
    const part = new THREE.Group();
    part.name = name;
    part.position.set(x,y,0);
    root.add(part);
  }
  for (const name of ['eye_L','eye_R','fin_L','fin_R']) {
    const part = new THREE.Group();
    part.name = name;
    root.getObjectByName('pulse')!.add(part);
  }
  for (let i=0; i<10; i++) {
    const part = new THREE.Group();
    part.name = 'bottle'+i;
    root.getObjectByName('stock')!.add(part);
  }
  const anim = bindBuildingAnim('puffer_oxygen',root);
  const b = machine();
  b.level = 1;
  const run = (seconds: number) => {
    let running = false;
    for (let i=0; i<Math.round(seconds*20); i++) running = syncFacilityMotion(anim,b,undefined,0,.05);
    return running;
  };
  return { anim, rig: anim.oxygen!.rig!, b, run, shown: () => anim.oxygen!.rig!.bottles.filter(s=>s.node.visible).length };
}

describe('Puffer oxygen | walking-beam model', () => {
  it('drives the beam from the fish: inflated means bellows up and piston down', () => {
    const { anim, rig, run } = walkingBeam();
    let up = 0, down = 0;
    for (let i=0; i<80; i++) {
      run(.05);
      const swell = anim.pulse!.scale.y-1, lift = rig.linkL.position.y-rig.linkY;
      expect(Math.sign(lift)).toBe(Math.sign(swell));
      expect(Math.sign(rig.piston.position.y-rig.pistonY)).toBe(-Math.sign(swell));
      up = Math.max(up,lift); down = Math.min(down,lift);
    }
    expect(up).toBeGreaterThan(.09);
    expect(down).toBeLessThan(-.09);
  });
  it('inflates the body only: eyes and fins keep their size', () => {
    const { anim, run } = walkingBeam();
    for (let i=0; i<40; i++) {
      run(.05);
      for (const part of [anim.oxygen!.eyes[0]!,anim.oxygen!.fins[1]!]) {
        expect(part.scale.x*anim.pulse!.scale.x).toBeCloseTo(1);
        expect(part.scale.z*anim.pulse!.scale.z).toBeCloseTo(1);
      }
    }
  });
  it('racks exactly as many bottles as the snapshot holds', () => {
    const { b, run, shown } = walkingBeam();
    b.readyQty = 3;
    run(.05);
    expect(shown()).toBe(3);
    for (const qty of [4,9,10]) {
      b.readyQty = qty;
      run(3);
      expect(shown()).toBe(qty);
    }
    b.readyQty = 0;
    run(.05);
    expect(shown()).toBe(0);
  });
  it('parks, raises the flag and stops its effects on a full rack, then restarts after collecting', () => {
    const { anim, rig, b, run } = walkingBeam();
    expect(run(2)).toBe(true);
    expect(rig.flag!.rotation.z).toBeCloseTo(-Math.PI/2);
    b.readyQty = OXYGEN_RACK_SLOTS;
    b.progressSec = 20;
    const before = { ...b };
    expect(run(4)).toBe(false);
    expect(b).toEqual(before);
    expect(rig.flag!.rotation.z).toBeCloseTo(0,2);
    const beam = rig.beam.rotation.z, wheel = anim.turbine!.rotation.z;
    run(1);
    expect(rig.beam.rotation.z).toBeCloseTo(beam,2);
    expect(anim.turbine!.rotation.z).toBeCloseTo(wheel,2);
    expect(rig.piston.position.y).toBeGreaterThan(rig.pistonY);
    expect(anim.oxygen!.plumes[0]!.node.visible).toBe(false);
    b.readyQty = 0;
    expect(run(2)).toBe(true);
    expect(rig.flag!.rotation.z).toBeCloseTo(-Math.PI/2,2);
    expect(anim.turbine!.rotation.z).toBeLessThan(wheel-3);
    expect(rig.needle!.rotation.z).toBeCloseTo(2.18-4.36*20/46,2);
  });
  it('keeps its pose when the close-up model takes over', () => {
    const far = walkingBeam(), near = walkingBeam();
    far.b.readyQty = 6;
    far.b.progressSec = 30;
    far.run(2.35);
    carryBuildingAnim(far.anim,near.anim);
    Object.assign(near.b,far.b);
    far.run(.05);
    near.run(.05);
    expect(near.rig.beam.rotation.z).toBeCloseTo(far.rig.beam.rotation.z,5);
    expect(near.rig.needle!.rotation.z).toBeCloseTo(far.rig.needle!.rotation.z,5);
    expect(near.anim.turbine!.rotation.z).toBeCloseTo(far.anim.turbine!.rotation.z,5);
    expect(near.shown()).toBe(6);
  });
  it('has one slot per bottle the simulation can store', () => {
    const shelter = createInitialShelterState('RACK',false);
    const b = machine();
    b.level = 1;
    shelter.buildings.push(b);
    for (let i=0; i<BUILDINGS.puffer_oxygen.levels[1].productionIntervalSec!*12; i++) stepShelterTick(shelter,1);
    expect(b.readyQty).toBe(OXYGEN_RACK_SLOTS);
  });
  // Triangle counts of the models these replaced, from docs/marine-models.json at that time.
  it.each([[1,3823],[2,4313],[3,4645]])('ships the moving parts of level %s in both versions', (level, before) => {
    type Gltf = {
      nodes: { name: string; mesh?: number; translation?: number[] }[];
      meshes: { primitives: { indices: number; attributes: { POSITION: number } }[] }[];
      accessors: { count: number; min: number[]; max: number[] }[];
    };
    const load = (folder: string): Gltf => {
      const file = readFileSync('public/assets/'+folder+'/puffer_oxygen_lv'+level+'.glb');
      return JSON.parse(file.toString('utf8',20,20+file.readUInt32LE(12)));
    };
    const at = (g: Gltf, name: string) => g.nodes.find(n=>n.name===name)?.translation ?? [0,0,0];
    const far = load('models'), near = load('detail');
    const moving = ['pulse','bellows','linkL','beam','piston','flag','dial','turbine','eye_L','eye_R','air0'];
    const slots = Array.from({ length: OXYGEN_RACK_SLOTS },(_,i)=>'bottle'+i);
    for (const g of [far,near]) {
      const names = g.nodes.map(n=>n.name);
      for (const n of [...moving,...slots]) expect(names.filter(x=>x===n)).toEqual([n]);
      expect(names.filter(n=>/^bottle\d+$/.test(n))).toHaveLength(OXYGEN_RACK_SLOTS);
      expect(new Set(slots.map(n=>g.nodes.find(x=>x.name===n)!.mesh)).size).toBe(1);
      // Bottles stand clear of each other, and nothing leaves the machine's own tile.
      for (const a of slots) for (const b of slots) if (a < b) {
        const p = at(g,a), q = at(g,b);
        expect(Math.hypot(p[0]-q[0],p[2]-q[2]) > .17 || Math.abs(p[1]-q[1]) > .39).toBe(true);
      }
      for (const n of g.nodes) if (n.mesh !== undefined) for (const p of g.meshes[n.mesh].primitives) {
        const box = g.accessors[p.attributes.POSITION], t = n.name.startsWith('eye') || n.name.startsWith('fin') || n.name === 'tail' ? at(g,'pulse') : at(g,n.name);
        if (n.name === 'flag') continue;
        for (const k of [0,2]) {
          expect(t[k]+box.min[k]).toBeGreaterThan(-.83);
          expect(t[k]+box.max[k]).toBeLessThan(.83);
        }
      }
    }
    // The close-up swap must not move a part.
    for (const n of [...moving,...slots]) at(near,n).forEach((v,k)=>expect(v).toBeCloseTo(at(far,n)[k],2));
    const tris = far.meshes.flatMap(m=>m.primitives).reduce((sum,p)=>sum+far.accessors[p.indices].count/3,0);
    expect(tris).toBeLessThanOrEqual(before*1.2);
  });
  it('gives every level a new URL, so returning players do not keep the cached models', () => {
    for (const level of [1,2,3]) {
      expect(assetVersionQuery('puffer_oxygen:lv'+level)).toBe('?o2=3');
      expect(assetVersionQuery('detail:puffer_oxygen:lv'+level)).toBe('?o2=3');
    }
  });
});
