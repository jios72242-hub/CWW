import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { bindBuildingAnim, syncFacilityMotion } from '../src/client/render/facilityMotion.ts';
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
      expect(file.length).toBeLessThan(detail ? 410000 : 51200);
    }
  });
});
