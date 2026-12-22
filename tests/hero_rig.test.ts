import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { attachAvatarGlbUpgrade, getAttachedHero, type AvatarPivotName } from '../src/client/render/entityGlb.ts';
import { instantiateHero, isHeroTemplate, prepareHeroTemplate, updateHeroPose } from '../src/client/render/heroRig.ts';
import type { ModelAssetManager } from '../src/client/render/modelLoader.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';

const GLB = path.join(process.cwd(), 'public/assets/models/entities/player_orange_diver.glb');

interface GltfJson {
  nodes: Array<{ name?: string; children?: number[]; translation?: number[]; rotation?: number[] }>;
  skins?: Array<{ joints: number[] }>;
  meshes: Array<{ name?: string; primitives: Array<{ attributes: Record<string, number>; indices: number }> }>;
  accessors: Array<{ count: number }>;
}

function readGltf(): GltfJson {
  const buf = fs.readFileSync(GLB);
  return JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as GltfJson;
}

const kit = {
  toonGradient: new THREE.DataTexture(new Uint8Array([92, 165, 224, 255]), 4, 1, THREE.RedFormat),
  outlineMat: new THREE.MeshBasicMaterial({ color: 0x1b242c })
} as unknown as MaterialKit;

/** Rebuilds the shipped skeleton around a stand-in mesh (Draco cannot be decoded in node). */
function makeTemplate(): THREE.Group {
  const gltf = readGltf();
  const joints = gltf.skins![0].joints;
  const bones = new Map<number, THREE.Bone>();
  for (const j of joints) {
    const bone = new THREE.Bone();
    bone.name = gltf.nodes[j].name!;
    bone.position.fromArray(gltf.nodes[j].translation ?? [0, 0, 0]);
    bones.set(j, bone);
  }
  const rig = new THREE.Object3D();
  rig.name = 'heroRig';
  const childJoints = new Set(joints.flatMap((j) => gltf.nodes[j].children ?? []));
  for (const j of joints) {
    for (const c of gltf.nodes[j].children ?? []) bones.get(j)!.add(bones.get(c)!);
    if (!childJoints.has(j)) rig.add(bones.get(j)!);
  }
  rig.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([...bones.values()]);
  const makeMesh = (name: string): THREE.SkinnedMesh => {
    const geo = new THREE.BoxGeometry(0.4, 1.6, 0.3);
    const n = geo.getAttribute('position').count;
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4), 4));
    const w = new Float32Array(n * 4);
    // Half of the box is inked, half carries outline weight 0.
    const uv = geo.getAttribute('uv');
    for (let i = 0; i < n; i++) {
      w[i * 4] = 1;
      uv.setXY(i, i < n / 2 ? 1 : 0, 0);
    }
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4));
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
    mesh.name = name;
    mesh.bind(skeleton, new THREE.Matrix4());
    rig.add(mesh);
    return mesh;
  };
  makeMesh('heroBody');
  makeMesh('heroLens');
  const root = new THREE.Group();
  root.add(rig);
  prepareHeroTemplate(root, kit);
  return root;
}

const DECK = [0, 0.3, 0] as const;
const ground = { inRaid: false, inBoat: false, submerged: false };

/** Lowest ankle above the deck, in the group's parent space. */
function ankleHeights(group: THREE.Group): [number, number] {
  group.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  const y = (name: string): number => group.getObjectByName(name)!.getWorldPosition(v).y;
  return [y('leftFoot'), y('rightFoot')];
}

describe('protagonist GLB', () => {
  it('ships a skinned body and lens on one axis-aligned skeleton', () => {
    const gltf = readGltf();
    expect(gltf.skins?.length).toBe(1);
    const names = gltf.skins![0].joints.map((j) => gltf.nodes[j].name);
    for (const n of ['leftForearm', 'rightForearm', 'leftShin', 'rightShin', 'leftFoot', 'rightFoot', 'mask', 'blink']) {
      expect(names).toContain(n);
    }
    // Poses are written as plain Euler angles, which only works on unrotated rest bones.
    for (const j of gltf.skins![0].joints) expect(gltf.nodes[j].rotation, gltf.nodes[j].name).toBeUndefined();
    const body = gltf.meshes.find((m) => m.name === 'heroBody')!.primitives[0];
    for (const a of ['COLOR_0', 'TEXCOORD_0', 'JOINTS_0', 'WEIGHTS_0']) expect(body.attributes[a], a).toBeDefined();
    expect(gltf.accessors[body.indices].count / 3).toBeLessThanOrEqual(12000);
  });
});

describe('hero rig runtime', () => {
  it('adds an ink shell that skips un-inked parts and shares every resource', () => {
    const template = makeTemplate();
    expect(isHeroTemplate(template)).toBe(true);
    const body = template.getObjectByName('heroBody') as THREE.SkinnedMesh;
    const ink = template.getObjectByName('heroInk') as THREE.SkinnedMesh;
    expect(ink.geometry.getIndex()!.count).toBeGreaterThan(0);
    expect(ink.geometry.getIndex()!.count).toBeLessThan(body.geometry.getIndex()!.count);
    template.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      expect(o.geometry.userData.sharedGeo).toBe(true);
      expect((o.material as THREE.Material).userData.sharedMat).toBe(true);
      expect(o.castShadow || o.receiveShadow).toBe(false);
    });
  });

  it('gives each player an independent skeleton shared by its three meshes', () => {
    const template = makeTemplate();
    const a = instantiateHero(template)!;
    const b = instantiateHero(template)!;
    const skeletons = new Set<THREE.Skeleton>();
    a.armature.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) skeletons.add(o.skeleton);
    });
    expect(skeletons.size).toBe(1);
    expect(a.bones.leftShin).not.toBe(b.bones.leftShin);
    a.bones.leftShin.rotation.x = 1;
    expect(b.bones.leftShin.rotation.x).toBeCloseTo(0, 6);
  });

  it('hands weapon and tanks to the bones when the avatar upgrades', () => {
    const template = makeTemplate();
    const diver = new THREE.Group();
    const names: AvatarPivotName[] = ['bodyGroup', 'headGroup', 'leftArmPivot', 'rightArmPivot', 'leftLegPivot', 'rightLegPivot'];
    const pivots = Object.fromEntries(names.map((n) => [n, new THREE.Group()])) as Record<AvatarPivotName, THREE.Group>;
    const old = new THREE.Mesh();
    old.userData.isAvatarVisual = true;
    pivots.headGroup.add(old);
    const weaponHandMount = new THREE.Group();
    const backTanks = new THREE.Group();
    pivots.rightArmPivot.add(weaponHandMount);
    pivots.bodyGroup.add(backTanks);
    const loader = { getCachedTemplate: () => template } as unknown as ModelAssetManager;
    expect(attachAvatarGlbUpgrade(diver, pivots, 'entity:player:orange_diver', kit, loader, { weaponHandMount, backTanks })).toBe(true);
    const hero = getAttachedHero(diver)!;
    expect(weaponHandMount.parent).toBe(hero.bones.rightHand);
    expect(backTanks.parent).toBe(hero.bones.spine);
    expect(pivots.headGroup.children.length).toBe(0);
  });

  it('keeps a sole on the deck while idling and walking', () => {
    const hero = instantiateHero(makeTemplate())!;
    const group = new THREE.Group();
    group.add(hero.armature);
    updateHeroPose(hero, group, { animTime: 0, speed: 0, ...ground }, DECK);
    const rest = Math.min(...ankleHeights(group));
    for (const speed of [0, 2]) {
      for (let i = 1; i <= 180; i++) {
        updateHeroPose(hero, group, { animTime: speed * 10 + i / 60, speed, ...ground }, DECK);
        const low = Math.min(...ankleHeights(group));
        expect(low, `speed ${speed} frame ${i}`).toBeGreaterThan(rest - 0.05);
        expect(low, `speed ${speed} frame ${i}`).toBeLessThan(rest + 0.12);
      }
    }
  });

  it('eases between states, lowers the mask in the water and freezes with the clock', () => {
    const hero = instantiateHero(makeTemplate())!;
    const group = new THREE.Group();
    group.add(hero.armature);
    let t = 0;
    const run = (frames: number, input: { inRaid: boolean; inBoat: boolean; submerged: boolean }): number => {
      let maxStep = 0;
      for (let i = 0; i < frames; i++) {
        const before = group.rotation.x;
        updateHeroPose(hero, group, { animTime: (t += 1 / 60), speed: 3, ...input }, DECK);
        maxStep = Math.max(maxStep, Math.abs(group.rotation.x - before));
      }
      return maxStep;
    };
    run(60, { inRaid: true, inBoat: true, submerged: false });
    expect(hero.bones.mask.rotation.x).toBeCloseTo(0, 3);
    expect(group.position.y).toBeGreaterThan(0.2);
    expect(run(90, { inRaid: true, inBoat: false, submerged: true })).toBeLessThan(0.25);
    expect(hero.bones.mask.rotation.x).toBeGreaterThan(0.55);
    const frozen = hero.bones.leftLegPivot.rotation.x;
    updateHeroPose(hero, group, { animTime: t, speed: 3, inRaid: true, inBoat: false, submerged: true }, DECK);
    expect(hero.bones.leftLegPivot.rotation.x).toBeCloseTo(frozen, 6);
    run(90, ground);
    expect(hero.bones.mask.rotation.x).toBeLessThan(0.01);
    hero.armature.traverse((o) => expect(o.quaternion.toArray().every(Number.isFinite)).toBe(true));
  });
});
