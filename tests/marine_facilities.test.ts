import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bindBuildingAnim, syncFacilityMotion } from '../src/client/render/facilityMotion.ts';
import { addShoreNet, netSide } from '../src/client/render/shoreNet.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { POWER_CONFIG } from '../src/shared/config/power.ts';
import type { PlacedBuilding, BuildingKind } from '../src/shared/types.ts';

function instance(kind: BuildingKind) {
  const root = new THREE.Group();
  for (const name of ['spinner','pulse','flow','growth','charge','pedalWheel','stock']) {
    const obj = new THREE.Group();
    obj.name = name;
    root.add(obj);
  }
  const b: PlacedBuilding = {
    kind, uid: 'b_1', gx: 1, gz: 0, level: 1, hp: 100, maxHp: 100,
    rotation: 0, progressSec: 0, readyQty: 0, runState: 'OFF'
  };
  return { anim: bindBuildingAnim(kind, root), b };
}

describe('Shelter model state', () => {
  it('retains the filter angle when stopped, frozen or full, then resumes without a jump', () => {
    const {anim, b} = instance('water_purifier');
    const step = () => syncFacilityMotion(anim, b, undefined, 50, 0.1);
    expect(step()).toBe(false);
    expect(anim.flow!.visible).toBe(false);
    expect(anim.stock!.visible).toBe(false);
    b.runState = 'RUNNING';
    b.readyQty = 6;
    expect(step()).toBe(true);
    expect(anim.flow!.visible).toBe(true);
    expect(anim.stock!.scale.y).toBeCloseTo(0.6);
    const angle = anim.spin!.rotation.y;
    expect(angle).toBeGreaterThan(0);
    b.frozenSec = 2;
    expect(step()).toBe(false);
    b.frozenSec = 0;
    b.runState = 'OUTPUT_FULL';
    b.readyQty = 10;
    expect(step()).toBe(false);
    expect(anim.stock!.scale.y).toBe(1);
    expect(anim.flow!.visible).toBe(false);
    expect(anim.spin!.rotation.y).toBe(angle);
    b.runState = 'RUNNING';
    b.readyQty = 0;
    step();
    expect(anim.spin!.rotation.y).toBeCloseTo(angle * 2);
    expect(anim.stock!.visible).toBe(false);
  });
  it.each(['crop_planter','salt_rack'] as const)('tracks real production time for %s and resets after collection', kind => {
    const {anim,b} = instance(kind);
    b.level = 3;
    b.progressSec = BUILDINGS[kind].levels[3].productionIntervalSec! * 0.5;
    const before = {...b};
    syncFacilityMotion(anim,b,undefined,20,1);
    expect(b).toEqual(before);
    expect(anim.growth!.scale.y).toBeCloseTo(0.54);
    b.readyQty = 1;
    b.progressSec = 0;
    syncFacilityMotion(anim,b,undefined,21,1);
    expect(anim.growth!.scale.y).toBe(1);
    b.readyQty = 0;
    syncFacilityMotion(anim,b,undefined,22,1);
    expect(anim.growth!.scale.y).toBeLessThan(0.1);
  });
  it('keeps the generator meter and motion isolated between clones', () => {
    const a = instance('pedal_generator'), c = instance('pedal_generator');
    syncFacilityMotion(a.anim,a.b,{charge:50,overload:true},100,0.5,1.3);
    syncFacilityMotion(c.anim,c.b,{charge:0,overload:false},100,0.5);
    expect(a.anim.phase/c.anim.phase).toBeCloseTo(POWER_CONFIG.overloadGeneratorMult * 1.3);
    expect(a.anim.charge!.scale.x).toBeCloseTo(0.5);
    expect(c.anim.charge!.visible).toBe(false);
  });
  it('shows harvested stock only after construction and hides it on collection', () => {
    for (const kind of ['fishing_net','puffer_oxygen','sea_purifier'] as const) {
      const {anim,b} = instance(kind);
      b.constructionSec = 3;
      b.readyQty = 4;
      expect(syncFacilityMotion(anim,b,undefined,40,1)).toBe(false);
      expect(anim.stock!.visible).toBe(false);
      b.constructionSec = 0;
      syncFacilityMotion(anim,b,undefined,40,1);
      expect(anim.stock!.visible).toBe(true);
      b.readyQty = 0;
      syncFacilityMotion(anim,b,undefined,40,1);
      expect(anim.stock!.visible).toBe(false);
    }
  });
  it('deploys the soft net only on free ocean edges and withdraws after expansion', () => {
    const sh = createInitialShelterState('TEST',false);
    const {b} = instance('fishing_net');
    expect(netSide(sh,b)).toBe('E');
    sh.walls.push({uid:'w_1',kind:'water_boom',gx:2,gz:0,side:'E',level:1,hp:44,maxHp:300});
    expect(netSide(sh,b)).toBeNull();
    sh.walls = [];
    sh.tiles.push({gx:2,gz:0,tier:1,hp:100,maxHp:100});
    expect(netSide(sh,b)).toBeNull();
    b.gz = -2;
    expect(netSide(sh,b)).toBe('N');
  });
  it('shares the single indexed net with clones without exposing it in the inventory preview', () => {
    const root = new THREE.Group();
    const part = new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial());
    part.name = 'fittings';
    root.add(part);
    addShoreNet(root);
    const net = root.getObjectByName('shoreNet') as THREE.Mesh;
    expect(net.visible).toBe(false);
    expect(net.geometry.index).toBeTruthy();
    expect(net.geometry.userData.sharedGeo).toBe(true);
    expect((root.clone(true).getObjectByName('shoreNet') as THREE.Mesh).geometry).toBe(net.geometry);
    net.geometry.dispose();
    part.geometry.dispose();
    part.material.dispose();
  });
});
