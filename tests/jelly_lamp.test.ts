import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  BELL_TOP, LAMP_STYLES, LAMP_VARIETIES, RIM, bindJellyLamp, lampBeat, lampClock, lampFx, lampMaterial, lampNight, lampPhase, syncJellyLamp,
  type LampVariety
} from '../src/client/render/jellyLamp.ts';
import { PartBatcher, isBatchablePart } from '../src/client/render/partBatcher.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DT = 1 / 30;

interface GltfNode { name?: string; children?: number[]; mesh?: number; translation?: number[]; rotation?: number[]; scale?: number[] }
interface Gltf {
  nodes: GltfNode[];
  scenes: { nodes: number[]; extras: Record<string, number> }[];
  meshes: { primitives: { indices: number; material: number; attributes: { POSITION: number } }[] }[];
  accessors: { count: number; min: number[]; max: number[] }[];
  materials: { name: string }[];
  extensionsUsed?: string[];
}
const buf = fs.readFileSync(path.join(ROOT, 'public/assets/models/jellyfish_lamp_lv1.glb'));
const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as Gltf;

/** The lamp's node tree with its material names, without decoding the meshes. */
function lampRoot(): THREE.Group {
  const mats = json.materials.map((m) => new THREE.MeshBasicMaterial({ name: m.name }));
  const make = (i: number): THREE.Object3D => {
    const n = json.nodes[i];
    const prims = n.mesh === undefined ? [] : json.meshes[n.mesh].primitives;
    const o = prims.length ? new THREE.Mesh(new THREE.BufferGeometry(), mats[prims[0].material]) : new THREE.Object3D();
    o.name = n.name ?? '';
    o.userData.faces = prims.reduce((sum, p) => sum + json.accessors[p.indices].count / 3, 0);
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

function lamp(variety: LampVariety) {
  const root = lampRoot();
  const rig = bindJellyLamp(root, variety)!;
  const names = new Set<string>();
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => { names.add(o.name); if (o instanceof THREE.Mesh) meshes.push(o); });
  return { root, rig, names, meshes };
}

describe('jellyfish lamp model', () => {
  it('keeps every variety inside the lamp budget and one file under 100 KB', () => {
    expect(buf.length).toBeLessThan(100 * 1024);
    for (const v of LAMP_VARIETIES) {
      const faces = lamp(v).meshes.reduce((sum, m) => sum + (m.userData.faces as number), 0);
      expect(faces, v).toBeGreaterThanOrEqual(800);
      expect(faces, v).toBeLessThanOrEqual(2000);
    }
  });

  it('tells the varieties apart by shape: each has its own shade and none of the others', () => {
    for (const v of LAMP_VARIETIES) {
      const { names } = lamp(v);
      expect(names.has(`shade_${v}`), v).toBe(true);
      expect(names.has(`line_${v}`), v).toBe(true);
      expect([...names].filter((n) => /^(shade|shell|line)_/.test(n) && !n.endsWith(`_${v}`)), v).toEqual([]);
      expect(names.has('tassel'), v).toBe(v === 'nebula');
      for (const part of ['globe', 'net', 'bell', 'fringe', 'bubbles', 'halo', 'pool']) expect(names.has(part), `${v} ${part}`).toBe(true);
    }
  });

  it('exports the lengths the shader is written for', () => {
    const extras = json.scenes[0].extras;
    expect(extras.bellRim).toBeCloseTo(RIM, 3);
    expect(extras.bellTop).toBeCloseTo(BELL_TOP, 3);
  });

  it('stands on its tile and hangs the float clear of a player\'s feet', () => {
    const root = lampRoot();
    root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const n of json.nodes) {
      if (n.mesh === undefined || n.name === 'halo' || n.name === 'pool') continue;
      const o = root.getObjectByName(n.name!)!;
      for (const p of json.meshes[n.mesh].primitives) {
        const a = json.accessors[p.attributes.POSITION];
        box.union(new THREE.Box3(new THREE.Vector3(...a.min), new THREE.Vector3(...a.max)).applyMatrix4(o.matrixWorld));
      }
    }
    expect(Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z)).toBeLessThan(1);
    expect(box.min.y).toBeGreaterThanOrEqual(0);
    expect(box.max.y).toBeLessThan(3);
  });
});

describe('jellyfish lamp binding', () => {
  it('ignores models that are not a lamp', () => {
    expect(bindJellyLamp(new THREE.Group(), 'moon')).toBeUndefined();
  });

  it('shares materials between lamps of a variety and never adds a real light', () => {
    const a = lamp('moon');
    const b = lamp('moon');
    const c = lamp('sun');
    const own = (l: typeof a) => l.meshes.map((m) => m.material as THREE.Material).filter((m) => m.name.startsWith('mat_lamp_'));
    expect(own(a).length).toBeGreaterThan(6);
    expect(own(a)).toEqual(own(b));
    own(a).forEach((m, i) => expect(m).toBe(own(b)[i]));
    expect(own(c).some((m) => own(a).includes(m))).toBe(false);
    // Same program for every variety: only the numbers differ.
    expect(lampMaterial('bell', 'moon').customProgramCacheKey()).toBe(lampMaterial('bell', 'abyss').customProgramCacheKey());
    a.root.traverse((o) => expect((o as THREE.Light).isLight).toBeFalsy());
  });

  it('stays cheap to draw: at most twelve draw calls, night light included', () => {
    for (const v of LAMP_VARIETIES) {
      const { meshes } = lamp(v);
      // A double-sided transparent material without forceSinglePass counts twice.
      const calls = meshes.reduce((sum, m) => {
        const mat = m.material as THREE.Material;
        return sum + (mat.transparent && mat.side === THREE.DoubleSide && !mat.forceSinglePass ? 2 : 1);
      }, 0);
      expect(calls, v).toBeLessThanOrEqual(12);
    }
  });

  it('marks shared materials so that removing one lamp leaves the others intact', () => {
    for (const v of LAMP_VARIETIES) expect(lampMaterial('globe', v).userData.sharedMat).toBe(true);
  });

  it('lets halo and deck light add brightness without touching the canvas alpha', () => {
    for (const part of ['halo', 'pool'] as const) {
      const m = lampMaterial(part, 'moon');
      expect([m.blending, m.blendDst, m.blendSrcAlpha, m.blendDstAlpha]).toEqual([THREE.CustomBlending, THREE.OneFactor, THREE.ZeroFactor, THREE.OneFactor]);
      expect(m.depthWrite).toBe(false);
    }
  });
});

describe('jellyfish lamp motion', () => {
  it('pulls together quickly and lets go slowly', () => {
    const curve = Array.from({ length: 101 }, (_, i) => lampBeat(i / 100));
    const peak = curve.indexOf(Math.max(...curve));
    expect(peak).toBeGreaterThanOrEqual(15);
    expect(peak).toBeLessThanOrEqual(25);
    expect(curve[peak]).toBeCloseTo(1, 2);
    expect(curve[0]).toBe(0);
    expect(curve[95]).toBe(0);
    expect(lampBeat(7.2)).toBeCloseTo(lampBeat(0.2), 6);
    expect(lampBeat(-0.8)).toBeCloseTo(lampBeat(0.2), 6);
  });

  it('keeps neighbours out of step and every variety at its own pace', () => {
    lampClock.value = 10;
    const apart = lampPhase('moon', 2, 0) - lampPhase('moon', 0, 0);
    expect(apart).toBeGreaterThan(0.2);
    expect(apart).toBeLessThan(0.8);
    expect(new Set(LAMP_VARIETIES.map((v) => LAMP_STYLES[v].period)).size).toBe(LAMP_VARIETIES.length);
    lampClock.value = 0;
  });

  it('swings a little in calm air and more in a storm, without ever jumping', () => {
    const { rig } = lamp('nebula');
    const run = (wind: number, seconds: number) => {
      let widest = 0;
      let step = 0;
      let last = rig.swing.rotation.z;
      for (let i = 0; i < seconds / DT; i++) {
        syncJellyLamp(rig, { wind, near: true }, 3, 1, DT);
        expect(Math.abs(rig.swing.rotation.x)).toBeLessThan(0.075); // what the model is cleared for
        expect(Math.abs(rig.swing.rotation.z)).toBeLessThan(0.225);
        widest = Math.max(widest, Math.abs(rig.swing.rotation.z));
        step = Math.max(step, Math.abs(rig.swing.rotation.z - last));
        last = rig.swing.rotation.z;
      }
      return { widest, step };
    };
    const calm = run(0, 600);
    let step = 0;
    let last = rig.swing.rotation.z;
    for (let i = 1; i <= 45; i++) { // the wind picks up within 1.5 s, ten minutes in
      syncJellyLamp(rig, { wind: i / 45, near: true }, 3, 1, DT);
      step = Math.max(step, Math.abs(rig.swing.rotation.z - last));
      last = rig.swing.rotation.z;
    }
    const storm = run(1, 60);
    expect(calm.widest).toBeGreaterThan(0.02);
    expect(calm.widest).toBeLessThan(0.05);
    expect(storm.widest).toBeGreaterThan(calm.widest * 2.5);
    expect(step).toBeLessThan(0.03);
    expect(storm.step).toBeLessThan(0.03);
  });

  it('drops tentacles and bubbles far away or in the smooth quality, never the outline', () => {
    const { rig, root } = lamp('aurora');
    const shown = () => [rig.fringe!.visible, rig.bubbles!.visible, root.getObjectByName('shade_aurora')!.visible, root.getObjectByName('bell')!.visible];
    syncJellyLamp(rig, { wind: 0, near: true }, 0, 0, DT);
    expect(shown()).toEqual([true, true, true, true]);
    syncJellyLamp(rig, { wind: 0, near: false }, 0, 0, DT);
    expect(shown()).toEqual([false, false, true, true]);
    lampFx.detail = false;
    syncJellyLamp(rig, { wind: 0, near: true }, 0, 0, DT);
    lampFx.detail = true;
    expect(shown()).toEqual([false, false, true, true]);
  });

  it('draws its light only when it is dark', () => {
    const { rig } = lamp('moon');
    lampNight.value = 0;
    syncJellyLamp(rig, { wind: 0, near: true }, 0, 0, DT);
    expect([rig.halo!.visible, rig.pool.visible]).toEqual([false, false]);
    lampNight.value = 1;
    syncJellyLamp(rig, { wind: 0, near: true }, 0, 0, DT);
    lampNight.value = 0;
    expect([rig.halo!.visible, rig.pool.visible]).toEqual([true, true]);
  });
});

describe('many lamps on one raft', () => {
  const sharedParts = (root: THREE.Object3D) => {
    const lampParts: THREE.Mesh[] = [];
    root.traverse((o) => {
      if (o instanceof THREE.Mesh && (o.material as THREE.Material).name.startsWith('mat_lamp_')) lampParts.push(o);
    });
    return lampParts;
  };

  it('draws ten lamps of a variety with the calls of one', () => {
    const batchesFor = (count: number, varieties: LampVariety[]) => {
      const scene = new THREE.Scene();
      const batcher = new PartBatcher();
      const template = lampRoot();
      template.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.userData.sharedGeo = true; });
      const roots = Array.from({ length: count }, (_, i) => {
        const root = template.clone(true);
        root.userData = { ...template.userData, marineRevision: 1 };
        bindJellyLamp(root, varieties[i % varieties.length]);
        root.position.set(i * 3, 0, 0);
        scene.add(root);
        return root;
      });
      for (const o of sharedParts(roots[0])) expect(isBatchablePart(o), o.name).toBe(true);
      scene.updateMatrixWorld(true);
      batcher.sync(roots, null);
      const drawn = batcher.group.children.filter((o) => o.visible) as THREE.InstancedMesh[];
      const order = drawn.map((o) => o.renderOrder);
      batcher.dispose();
      return { calls: drawn.length, instances: Math.max(...drawn.map((o) => o.count)), order };
    };
    const one = batchesFor(1, ['moon']);
    const ten = batchesFor(10, ['moon']);
    expect(ten.calls).toBe(one.calls);
    expect(ten.instances).toBe(10);
    // Glass over bell over tentacles: the batches keep the order the single meshes had.
    expect(Math.max(...one.order)).toBeGreaterThanOrEqual(5);
    // Mixed varieties cost one set each, never one per lamp.
    expect(batchesFor(20, ['moon', 'aurora', 'nebula', 'sun']).calls).toBe(batchesFor(4, ['moon', 'aurora', 'nebula', 'sun']).calls);
  });

  it('places every instanced sheet by its own matrix', () => {
    for (const part of ['halo', 'globe', 'bell'] as const) {
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader };
      lampMaterial(part, 'moon').onBeforeCompile(shader as never, undefined as never);
      expect(shader.vertexShader).toContain('modelMatrix * instanceMatrix[3]');
      expect(shader.vertexShader).toContain(part === 'halo' ? 'toView * instanceMatrix' : 'mat3(instanceMatrix) * vLampN');
    }
  });

  it('shows no light while the lamp is still being built', () => {
    const { rig } = lamp('sun');
    lampNight.value = 1;
    syncJellyLamp(rig, { wind: 0, near: true, on: false }, 0, 0, DT);
    const dark = [rig.halo!.visible, rig.pool.visible];
    syncJellyLamp(rig, { wind: 0, near: true, on: true }, 0, 0, DT);
    lampNight.value = 0;
    expect(dark).toEqual([false, false]);
    expect([rig.halo!.visible, rig.pool.visible]).toEqual([true, true]);
  });
});
