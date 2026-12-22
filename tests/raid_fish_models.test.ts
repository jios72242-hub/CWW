import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTITY_ASSET_KEYS, getFishEntityKey } from '../src/client/render/entityGlb.ts';
import { FishSchool, jawAngle } from '../src/client/render/fishSchool.ts';
import { addSwim, getFishSwimStyle, swimClock, swimSwayAt } from '../src/client/render/fishSwim.ts';
import { InstancedPools } from '../src/client/render/instancedPools.ts';
import { assetVersionQuery, type ModelAssetManager } from '../src/client/render/modelLoader.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import type { ShelterDefenseState, ShelterFishKind, ShelterFishState } from '../src/shared/types.ts';

const BASIC: ShelterFishKind[] = ['darter', 'mutant', 'puffer', 'armor', 'shark', 'storm_eel', 'fog_angler'];
const toonGradient = new THREE.DataTexture(new Uint8Array([92, 255]), 2, 1, THREE.RedFormat);
const paint = new THREE.MeshToonMaterial({ gradientMap: toonGradient });
/** Any material the pools ask for is the same plain paint. */
const kit = new Proxy({} as MaterialKit, {
  get: (_, name) => (name === 'toonGradient' ? toonGradient : name === 'textures' ? [] : paint)
});

/** A body with a hinged jaw half a unit ahead of the middle. */
function fishTemplate(): THREE.Group {
  const root = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 2), new THREE.MeshStandardMaterial());
  const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 0.4), body.material);
  jaw.name = 'jaw';
  jaw.position.set(0, -0.2, 0.5);
  body.add(jaw);
  root.add(body);
  return root;
}

function loaderWith(ready: ShelterFishKind[]): ModelAssetManager & { asked: string[] } {
  const templates = new Map(ready.map((kind) => [getFishEntityKey(kind) as string, fishTemplate()]));
  const asked: string[] = [];
  return {
    asked,
    getCachedTemplate: (key: string) => templates.get(key),
    tryLoadGlb: (key: string) => {
      asked.push(key);
      return Promise.resolve(null);
    }
  } as unknown as ModelAssetManager & { asked: string[] };
}

function meshes(school: FishSchool, kind: ShelterFishKind): THREE.InstancedMesh[] {
  return school.group.children.filter((c) => c.name.startsWith(`${kind}:`)) as THREE.InstancedMesh[];
}

function fish(uid: string, kind: ShelterFishKind, x: number): ShelterFishState {
  return {
    uid, kind, x, y: 0.2, z: 6, angle: 0, hp: 10, maxHp: 10, speed: 2, targetGx: 0, targetGz: 0,
    biteCooldownSec: 9, biteFlashSec: 0, scale: 1.5, attackKind: 'bite', attackAnimSec: 0
  } as unknown as ShelterFishState;
}

/** The pools paint a few deck textures on construction; Node has no canvas to do it on. */
function stubCanvas(): void {
  const ctx: unknown = new Proxy(() => ctx, { get: (_, name) => (name === 'data' ? new Uint8ClampedArray(4) : ctx), set: () => true, apply: () => ctx });
  vi.stubGlobal('document', {
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx, addEventListener() {}, removeEventListener() {} }),
    createElementNS: () => ({ addEventListener() {}, removeEventListener() {} })
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('raid fish models', () => {
  it('gives every ordinary fish its own model, swim style and fresh URL', () => {
    for (const kind of BASIC) {
      const key = getFishEntityKey(kind);
      expect(ENTITY_ASSET_KEYS).toContain(key);
      expect(assetVersionQuery(key)).not.toBe('');
    }
    for (const key of ENTITY_ASSET_KEYS.filter((k) => /^entity:(fish|shark):/.test(k))) {
      const style = getFishSwimStyle(key);
      expect(style, key).not.toBeNull();
      expect(style!.sway + style!.heave + style!.wing, `${key} moves`).toBeGreaterThan(0.05);
    }
    expect(getFishSwimStyle('entity:boat:lv1')).toBeNull();
  });

  it('draws a crowd of one species with one instanced mesh per part', () => {
    const school = new FishSchool(8);
    school.attach(loaderWith(['darter']), kit);
    school.begin();
    const at = new THREE.Matrix4();
    for (let i = 0; i < 5; i++) expect(school.place('darter', at.makeTranslation(i, 0, 0), i, i === 2 ? 0.9 : 0, 0)).toBe(true);
    school.end();
    const parts = meshes(school, 'darter');
    expect(parts.length).toBe(2);
    for (const part of parts) {
      expect(part.count).toBe(5);
      expect(part.castShadow || part.receiveShadow).toBe(false);
    }
    const anim = parts[0].geometry.getAttribute('fishAnim');
    expect(parts[1].geometry.getAttribute('fishAnim')).toBe(anim);
    expect(anim.getX(3)).toBe(3);
    expect(anim.getY(2)).toBeCloseTo(0.9);
    expect(anim.getY(1)).toBe(0);

    // Species leave the draw list once nothing of theirs is left (after the shader warm-up frames).
    for (let i = 0; i < 3; i++) {
      school.begin();
      school.end();
    }
    expect(meshes(school, 'darter').every((m) => !m.visible && m.count === 0)).toBe(true);
    school.dispose();
    expect(school.group.children.length).toBe(0);
  });

  it('swings the jaw about its hinge and leaves the body alone', () => {
    const school = new FishSchool(2);
    school.attach(loaderWith(['shark']), kit);
    school.begin();
    school.place('shark', new THREE.Matrix4(), 0, 0, 0);
    school.place('shark', new THREE.Matrix4(), 0, 0, 0.3);
    school.end();
    const [body, jaw] = meshes(school, 'shark');
    const read = (m: THREE.InstancedMesh, i: number) => {
      const out = new THREE.Matrix4();
      m.getMatrixAt(i, out);
      return out;
    };
    expect(read(body, 1).equals(read(body, 0))).toBe(true);
    expect(read(jaw, 1).equals(read(jaw, 0))).toBe(false);
    const p0 = new THREE.Vector3().setFromMatrixPosition(read(jaw, 0));
    const p1 = new THREE.Vector3().setFromMatrixPosition(read(jaw, 1));
    expect(p1.distanceTo(p0)).toBeLessThan(1e-6);
    // Positive angles drop the tip of the jaw: that is "open".
    const tip = (i: number) => new THREE.Vector3(0, 0, 0.3).applyMatrix4(read(jaw, i)).y;
    expect(tip(1)).toBeLessThan(tip(0));
    school.dispose();
  });

  it('opens the mouth before it snaps shut and ends where it began', () => {
    const steps = Array.from({ length: 99 }, (_, i) => jawAngle((i + 1) / 100, 0));
    const widest = steps.indexOf(Math.max(...steps));
    const tightest = steps.indexOf(Math.min(...steps));
    expect(widest).toBeLessThan(tightest);
    expect(Math.abs(steps[98])).toBeLessThan(0.02);
  });

  it('falls back to the plain blob only for species that have not loaded', () => {
    stubCanvas();
    const pools = new InstancedPools(kit);
    const loader = loaderWith(['darter']);
    pools.fishSchool.attach(loader, kit);
    const def = { fish: [fish('a', 'darter', 1), fish('b', 'puffer', 3), fish('c', 'darter', 5)], shots: [] } as unknown as ShelterDefenseState;
    pools.syncShelterDefense(def, 1 / 60, 0);
    expect(meshes(pools.fishSchool, 'darter')[0].count).toBe(2);
    expect(pools.shelterFishMesh.count).toBe(1);
    const at = new THREE.Matrix4();
    pools.shelterFishMesh.getMatrixAt(0, at);
    expect(new THREE.Vector3().setFromMatrixPosition(at).x).toBeCloseTo(3);
    // Each missing species is asked for once, not every frame; rare ones only when they turn up.
    const asked = loader.asked.length;
    pools.syncShelterDefense(def, 1 / 60, 0.016);
    expect(loader.asked.length).toBe(asked);
    expect(loader.asked).not.toContain('entity:fish:storm_eel');
  });
});

describe('swim shader', () => {
  it('keeps the material finish, bends the body and blends the hit flash', () => {
    const mat = new THREE.MeshStandardMaterial();
    let finished = 0;
    mat.onBeforeCompile = () => void finished++;
    const plainKey = mat.customProgramCacheKey();
    addSwim(mat, getFishSwimStyle('entity:fish:shark')!);
    expect(mat.customProgramCacheKey()).not.toBe(plainKey);
    const lib = THREE.ShaderLib.standard;
    const shader = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
    mat.onBeforeCompile(shader, null as unknown as THREE.WebGLRenderer);
    expect(finished).toBe(1);
    expect(shader.vertexShader).toContain('transformed.x += swimBeat');
    expect(shader.fragmentShader).toContain('mix(gl_FragColor.rgb, vec3(1.0), vFishFlash)');
    expect(shader.uniforms.swimClock).toBe(swimClock);
  });

  it('sways the tail but not the head', () => {
    const style = getFishSwimStyle('entity:shark:sea')!;
    let tail = 0;
    for (let i = 0; i < 40; i++) {
      swimClock.value = i * 0.05;
      expect(swimSwayAt(style, 1.5, 0, 0)).toBeCloseTo(0);
      tail = Math.max(tail, Math.abs(swimSwayAt(style, -1.18, 0, 0)));
    }
    swimClock.value = 0;
    expect(tail).toBeGreaterThan(0.08);
  });
});
