import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { shelterShadowSignature } from '../src/client/render/shadowSignature.ts';

function building(x: number, z: number, scaffold = false) {
  const mesh = new THREE.Group();
  mesh.position.set(x, 0, z);
  const constructionFrame = new THREE.Group();
  constructionFrame.visible = scaffold;
  return { mesh, constructionFrame };
}

function wall(x: number, z: number, yaw = 0) {
  const mesh = new THREE.Group();
  mesh.position.set(x, 0, z);
  mesh.rotation.y = yaw;
  return { mesh };
}

describe('static shadow cache', () => {
  it('signature is stable while nothing that casts a static shadow changes', () => {
    const bs = [building(0, 0), building(3, 1.5)];
    const ws = [wall(-2, 0, Math.PI / 2)];
    const a = shelterShadowSignature(bs, ws);
    // Turret aim and other per-frame motion on a building does not count.
    bs[0].mesh.rotation.y = 1.2;
    expect(shelterShadowSignature(bs, ws)).toBe(a);
    // Sub-millimetre float noise does not count either.
    bs[1].mesh.position.x += 1e-5;
    expect(shelterShadowSignature(bs, ws)).toBe(a);
  });

  it('signature changes on place, move, finish building, GLB swap, wall yaw and removal', () => {
    const bs = [building(0, 0, true)];
    const ws = [wall(-2, 0)];
    const seen = new Set<number>([shelterShadowSignature(bs, ws)]);
    const step = () => {
      const s = shelterShadowSignature(bs, ws);
      expect(seen.has(s)).toBe(false);
      seen.add(s);
    };
    bs[0].constructionFrame.visible = false; // scaffolding comes down
    step();
    bs.push(building(3, 0)); // a new building
    step();
    bs[1].mesh.position.z = 3; // relocated
    step();
    const swapped = new THREE.Group(); // GLB swap: same spot, new mesh
    swapped.position.copy(bs[1].mesh.position);
    bs[1] = { ...bs[1], mesh: swapped };
    step();
    ws[0].mesh.rotation.y = Math.PI / 2;
    step();
    ws.pop();
    step();
  });

  it('a building moved into a wall slot is not confused with that wall', () => {
    const b = building(1, 1);
    const w = wall(1, 1);
    expect(shelterShadowSignature([b], [])).not.toBe(shelterShadowSignature([], [w]));
  });

  it('shadows are switched only by the player quality mode, never per frame state', () => {
    // Toggling castShadow / shadowMap.enabled recompiles every lit material. It used to follow
    // raid mode, auto low-detail and "has any building", which caused hitches and an auto-quality
    // feedback loop. Guard the condition so it does not regress.
    const src = fs.readFileSync(path.join(__dirname, '../src/client/render/sceneRenderer.ts'), 'utf8');
    const body = src.slice(src.indexOf('private syncStaticShadows('), src.indexOf('private applySkyAndOceanAtmosphere('));
    const enabledLine = body.split('\n').find((l) => l.includes('const enabled ='));
    expect(enabledLine?.trim()).toBe("const enabled = this.qualityMode === 'hd';");
    expect(body).not.toMatch(/layout\s*\+=/);
  });
});
