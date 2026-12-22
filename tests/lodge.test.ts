import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { readFileSync } from 'node:fs';
import { ShelterCamera } from '../src/client/render/shelterCamera.ts';
import {
  catalog,
  initial,
  check,
  movement,
  obstruction,
  type Item,
  type Position
} from '../src/client/lodge/plan.mjs';

describe('3D lodge', () => {
  it('packages the Blender exterior, stairs, rooms and every furnishing with Draco', () => {
    function nodes(id: string) {
      const glb = readFileSync('public/assets/lodge/' + id + '-v1.glb');
      expect(glb.toString('ascii', 0, 4)).toBe('glTF');
      expect(glb.readUInt32LE(8)).toBe(glb.length);
      const doc = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
      expect(doc.extensionsRequired).toContain('KHR_draco_mesh_compression');
      return doc.nodes.map((n: { name: string }) => n.name);
    }
    expect(nodes('shell')).toEqual(expect.arrayContaining(['FrontDoor', 'Lookout', 'Burgee__cloth']));
    expect(nodes('room')).toEqual(expect.arrayContaining(['Ground0', 'Ground1', 'Stair', 'Guard']));
    expect(nodes('items')).toEqual(expect.arrayContaining(Object.keys(catalog)));
  });

  it('can walk from the entrance up the stairs and back without teleporting', () => {
    const room = check(initial);
    let pos: Position = { level: 0, x: 0, y: 0, z: 2.82, stairs: false };
    const walk = (dx: number, dz: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const next = movement(pos, pos.x + dx, pos.z + dz, room);
        if (!next) throw Error('Unexpected obstruction at ' + JSON.stringify(pos));
        expect(Math.abs(next.y - pos.y)).toBeLessThan(0.04);
        pos = next;
      }
    };
    walk(0.04, 0, 92);
    walk(0, -0.04, 145);
    expect(pos.level).toBe(1);
    expect(pos.stairs).toBe(false);
    walk(0, 0.04, 145);
    walk(-0.04, 0, 92);
    expect(pos.level).toBe(0);
    expect(pos.x).toBeCloseTo(0);
    expect(pos.z).toBeCloseTo(2.82);
  });

  it('accepts furniture on a rug but rejects blocked paths, stairs and invalid save files', () => {
    expect(obstruction([1, 'Chair', 0, 0, 2], initial)).toBe('');
    expect(obstruction([0, 'Palm', -2.42, -2.3, 2], initial)).toContain('沙发');
    expect(obstruction([0, 'Chair', 3.6, 0, 0], initial)).toContain('楼梯');
    expect(obstruction([1, 'Chair', 0, 3, 0], initial)).toContain('门前');
    const barrier: Item[] = [-2.72, -0.905, 0.905, 2.72].map((z) => [0, 'Shelf', 2.15, z, 1]);
    expect(obstruction(barrier[3], barrier.slice(0, 3), -1, true)).toContain('通往楼梯');
    expect(() => check(barrier)).toThrow();
    expect(() => check([[1, 'nonexistent', 0, 0, 0]])).toThrow();
    expect(() => check({ shelter: {} })).toThrow();
    expect(() => check(Array(65).fill(initial[0]))).toThrow();
    const copy = check(JSON.parse(JSON.stringify(initial)));
    expect(copy).toEqual(initial);
    copy[0][2] = 10;
    expect(initial[0][2]).not.toBe(10);
  });

  it('pans and rotates without mutating the player follow point, and resets exactly', () => {
    const rig = new ShelterCamera(),
      camera = new PerspectiveCamera(46, 1, 0.5, 950),
      look = new Vector3(1, 2, 3);
    const start = new Vector3(7, 12, 23);
    const frame = () => {
      camera.position.copy(start);
      camera.lookAt(look);
      rig.apply(camera, look);
    };
    frame();
    rig.pan(90, 42, 820, 46);
    frame();
    expect(rig.target.x).toBeLessThan(look.x);
    expect(camera.position.clone().sub(start).distanceTo(rig.target.clone().sub(look))).toBeLessThan(1e-8);
    rig.orbit(540, -400);
    rig.dolly(-2);
    frame();
    expect(camera.position.y).toBeGreaterThan(look.y);
    expect(look.toArray()).toEqual([1, 2, 3]);
    rig.reset();
    frame();
    expect(camera.position.equals(start)).toBe(true);
  });
});
