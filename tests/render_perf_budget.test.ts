import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  buildBoatTierMesh,
  createPirateBoatModel,
  createPlayerRaftActor,
  createSeaSharkModel,
  disposeEntityPrototypes
} from '../src/client/render/entityModels.ts';
import { createFloodDebris } from '../src/client/render/floodDebris.ts';
import { disposeObject3D } from '../src/client/render/geometryOwnership.ts';
import {
  disposeMeshBatchingMaterials,
  getSharedStructureOutlineMat
} from '../src/client/render/meshBatching.ts';
import { ModelAssetManager } from '../src/client/render/modelLoader.ts';
import {
  createCaptiveModel,
  createNpcModel,
  disposeNpcPrototypes
} from '../src/client/render/npcModels.ts';
import {
  createOceanGeometry,
  createOceanShaderMaterial,
  createSkyBackdrop,
  createSunkenCityScenery,
  sampleRaidWave
} from '../src/client/render/oceanShader.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import {
  createMiniRaftModel,
  disposeSceneryPrototypes
} from '../src/client/render/sceneryModels.ts';
import {
  disposeWallBatches,
  syncWalls,
  type ShelterRendererHost
} from '../src/client/render/shelterRenderer.ts';
import { disposeRaftWallPrototypes } from '../src/client/render/wallModels.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import type { NpcId } from '../src/shared/types.ts';

function makeMockKit(): MaterialKit {
  const toonGradient = new THREE.DataTexture(new Uint8Array([92, 165, 224, 255]), 4, 1, THREE.RedFormat);
  const toon = (color: number) => {
    const m = new THREE.MeshToonMaterial({ color, gradientMap: toonGradient });
    m.userData.sharedMat = true;
    return m;
  };
  const basic = (color: number) => {
    const m = new THREE.MeshBasicMaterial({ color });
    m.userData.sharedMat = true;
    return m;
  };
  const outlineMat = new THREE.MeshBasicMaterial({ color: 0x1b242c, side: THREE.BackSide });
  outlineMat.userData.sharedMat = true;
  return {
    textures: [toonGradient],
    toonGradient,
    outlineMat,
    woodDeck: toon(0xc29563),
    woodTrim: toon(0x9a6d3f),
    rustIron: toon(0xb45309),
    steel: toon(0xcbd5e1),
    darkSteel: toon(0x475569),
    hullRed: toon(0xef4444),
    ceramicWhite: toon(0xf1f5f9),
    brassGold: toon(0xf59e0b),
    copper: toon(0xd97706),
    hazard: toon(0xfacc15),
    glassCyan: new THREE.MeshToonMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.68, gradientMap: toonGradient }),
    glowCyan: basic(0x22d3ee),
    glowYellow: basic(0xfde047),
    barrelBlue: toon(0x3b82f6),
    barrelYellow: toon(0xeab308),
    ropeTan: toon(0xd6b88d),
    seabed: toon(0x157496),
    pirateHull: toon(0x334155),
    portRed: basic(0xef4444),
    portBlue: basic(0x0ea5e9),
    portYellow: basic(0xfacc15),
    dispose: () => {
      toonGradient.dispose();
      outlineMat.dispose();
    }
  };
}

function countMeshes(root: THREE.Object3D): number {
  let n = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) n += 1;
  });
  return n;
}

describe('render draw-call and outline budgets', () => {
  it('batches NPCs, captives, boats, pirates, sharks, player diver, and sunken city', () => {
    const kit = makeMockKit();
    try {
      for (const npcId of ['lao_sui', 'tao_shen', 'cen_jie', 'a_wei'] as NpcId[]) {
        const npc = createNpcModel(kit, npcId);
        expect(countMeshes(npc), `npc ${npcId}`).toBeLessThanOrEqual(6);
        const hasShadow = npc.children.some(
          (c) => c instanceof THREE.Mesh && c.geometry instanceof THREE.CircleGeometry
        );
        expect(hasShadow, `npc ${npcId} keeps CircleGeometry shadow`).toBe(true);
      }

      for (const tier of [1, 2, 3] as const) {
        const cap = createCaptiveModel(kit, tier);
        expect(countMeshes(cap), `captive tier ${tier}`).toBeLessThanOrEqual(6);
        const hasShadow = cap.children.some(
          (c) => c instanceof THREE.Mesh && c.geometry instanceof THREE.CircleGeometry
        );
        expect(hasShadow, `captive tier ${tier} keeps CircleGeometry shadow`).toBe(true);
      }

      for (const tier of [1, 2, 3, 4] as const) {
        const boat = buildBoatTierMesh(kit, tier, true);
        expect(countMeshes(boat), `boat tier ${tier}`).toBeLessThanOrEqual(14);
        if (tier === 4) {
          expect(boat.getObjectByName('boatRadar')).toBeDefined();
          expect(boat.getObjectByName('boatFlags')).toBeDefined();
        }
      }

      const pirate = createPirateBoatModel(kit, 3, 'rust_fleet');
      expect(countMeshes(pirate)).toBeLessThanOrEqual(8);

      const shark = createSeaSharkModel(kit);
      expect(countMeshes(shark)).toBeLessThanOrEqual(6);
      expect(shark.getObjectByName('tailFin')).toBeDefined();

      const sunkenCity = createSunkenCityScenery(kit);
      expect(countMeshes(sunkenCity)).toBeLessThanOrEqual(3);

      const player = createPlayerRaftActor(kit, 'orange_diver', true);
      expect(countMeshes(player.diverGroup)).toBeLessThanOrEqual(30);
    } finally {
      disposeNpcPrototypes(kit);
      disposeEntityPrototypes(kit);
      kit.dispose();
    }
  });

  it('adaptToCelShaded batches port/glow basics, preserves indexed static atlas, and emits position-only outlines', () => {
    const kit = makeMockKit();
    const manager = new ModelAssetManager('./');
    try {
      const root = new THREE.Group();
      const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
      const atlasGeo = new THREE.BoxGeometry(1, 1, 1);
      expect(atlasGeo.index).not.toBeNull();
      const atlasMesh = new THREE.Mesh(
        atlasGeo,
        new THREE.MeshStandardMaterial({ name: 'mat_cww_atlas', map: tex })
      );
      root.add(atlasMesh);

      for (const [name, color] of [
        ['mat_port_red', 0xef4444],
        ['mat_port_blue', 0x0ea5e9],
        ['mat_port_yellow', 0xfacc15],
        ['mat_glow_cyan', 0x22d3ee],
        ['mat_glow_yellow', 0xfde047]
      ] as const) {
        root.add(
          new THREE.Mesh(
            new THREE.BoxGeometry(0.1, 0.1, 0.1),
            new THREE.MeshStandardMaterial({ name, color })
          )
        );
      }

      manager.adaptToCelShaded(root, kit, 'test_building:lv1');

      let basicMeshCount = 0;
      let indexedAtlasFound = false;
      let outlineFound = false;

      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        if (obj.userData.isOutline) {
          outlineFound = true;
          expect(obj.geometry.getAttribute('position')).toBeDefined();
          expect(obj.geometry.getAttribute('normal')).toBeUndefined();
          expect(obj.geometry.getAttribute('uv')).toBeUndefined();
          expect(obj.geometry.index).not.toBeNull();
          return;
        }
        const mat = obj.material as THREE.Material;
        if (mat instanceof THREE.MeshBasicMaterial) {
          basicMeshCount += 1;
          expect(obj.userData.noOutline).toBe(true);
        } else if (mat instanceof THREE.MeshToonMaterial && mat.map === tex) {
          indexedAtlasFound = obj.geometry.index !== null;
        }
      });

      expect(basicMeshCount).toBe(1);
      expect(indexedAtlasFound).toBe(true);
      expect(outlineFound).toBe(true);
    } finally {
      disposeMeshBatchingMaterials(kit);
      manager.dispose();
      kit.dispose();
    }
  });

  it('batches mini-raft prototypes, flood debris, and sky clouds into compact draw calls', () => {
    const kit = makeMockKit();
    try {
      const raftA = createMiniRaftModel(kit);
      const raftB = createMiniRaftModel(kit);
      expect(countMeshes(raftA)).toBeLessThanOrEqual(4);
      const cargoA = raftA.getObjectByName('cargo');
      expect(cargoA).toBeDefined();
      expect(cargoA?.visible).toBe(false);
      const geosA: THREE.BufferGeometry[] = [];
      raftA.traverse((o) => {
        if (o instanceof THREE.Mesh) geosA.push(o.geometry);
      });
      const geosB: THREE.BufferGeometry[] = [];
      raftB.traverse((o) => {
        if (o instanceof THREE.Mesh) geosB.push(o.geometry);
      });
      expect(geosA.length).toBeGreaterThan(0);
      expect(geosA).toEqual(geosB);

      const debris = createFloodDebris(kit);
      expect(countMeshes(debris)).toBeLessThanOrEqual(2);
      disposeObject3D(debris);

      const sky = createSkyBackdrop();
      expect(sky.cloudMesh).toBeInstanceOf(THREE.InstancedMesh);
      expect(sky.cloudMesh.count).toBe(8);
      sky.cloudMesh.geometry.dispose();
      (sky.cloudMesh.material as THREE.Material).dispose();
      sky.skyMat.dispose();
    } finally {
      disposeSceneryPrototypes(kit);
      disposeMeshBatchingMaterials(kit);
      kit.dispose();
    }
  });

  it('adaptToCelShaded batches sibling meshes inside animated sub-parts while preserving nested animated children', () => {
    const kit = makeMockKit();
    const manager = new ModelAssetManager('./');
    const structureOutline = getSharedStructureOutlineMat(kit);
    try {
      const root = new THREE.Group();
      const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
      const atlasMat = new THREE.MeshStandardMaterial({ name: 'mat_cww_atlas', map: tex });
      const glowMat = new THREE.MeshStandardMaterial({ name: 'mat_glow_yellow', color: 0xfde047 });

      const throwArm = new THREE.Group();
      throwArm.name = 'throwArm';
      const armPieceA = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.8, 0.2), atlasMat);
      const armPieceB = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.2), atlasMat);
      armPieceB.position.y = 0.4;
      const armGlow = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), glowMat);
      const throwStone = new THREE.Mesh(new THREE.SphereGeometry(0.18, 6, 5), atlasMat);
      throwStone.name = 'throwStone';
      throwStone.position.y = 0.7;

      throwArm.add(armPieceA, armPieceB, armGlow, throwStone);
      root.add(throwArm);

      manager.adaptToCelShaded(root, kit, 'defense_turret:lv1');

      const foundArm = root.getObjectByName('throwArm');
      const foundStone = root.getObjectByName('throwStone');
      expect(foundArm).toBeDefined();
      expect(foundStone).toBeDefined();
      expect(foundStone).toBeInstanceOf(THREE.Mesh);

      const directArmMeshes = foundArm!.children.filter((c) => c instanceof THREE.Mesh) as THREE.Mesh[];
      // throwStone + merged atlas mesh + merged basic glow mesh + 1 merged arm outline mesh = 4
      expect(directArmMeshes.length).toBe(4);
      const nonStoneArmMeshes = directArmMeshes.filter((m) => m.name !== 'throwStone');
      expect(nonStoneArmMeshes.length).toBe(3);
      const armOutline = nonStoneArmMeshes.find((m) => m.userData.isOutline);
      expect(armOutline?.material).toBe(structureOutline);

      const stoneOutline = foundStone!.children.find((c) => c instanceof THREE.Mesh && c.userData.isOutline) as THREE.Mesh | undefined;
      expect(stoneOutline?.material).toBe(structureOutline);
    } finally {
      manager.dispose();
      disposeMeshBatchingMaterials(kit);
      kit.dispose();
    }
  });

  it('syncWalls instances repeated (kind, level) walls and disposes batches cleanly', () => {
    const kit = makeMockKit();
    const kitMats = new Set<THREE.Material>(Object.values(kit).filter((v): v is THREE.Material => v instanceof THREE.Material));
    kitMats.add(getSharedStructureOutlineMat(kit));
    const manager = new ModelAssetManager('./');
    const shelterGroup = new THREE.Group();
    const host = {
      animTime: 0,
      disposeWallGroup: (root: THREE.Object3D) => disposeObject3D(root, kitMats),
      isDisposed: false,
      kit,
      modelLoader: manager,
      pools: { spawnBurst: () => {} },
      shelterGroup,
      wallHitSeen: new Map(),
      wallMeshes: new Map()
    } as unknown as ShelterRendererHost;

    try {
      const shelter = createInitialShelterState('TEST', false);
      const sides = ['N', 'S', 'E', 'W'] as const;
      shelter.walls = [];
      for (let i = 0; i < 12; i++) {
        shelter.walls.push({
          uid: `w_${i}`,
          kind: i < 8 ? 'scrap_seawall' : 'water_boom',
          level: i < 8 ? 2 : 3,
          gx: i % 4,
          gz: Math.floor(i / 4),
          side: sides[i % 4],
          hp: 100,
          maxHp: 100
        });
      }

      syncWalls(host, shelter);

      // 12 walls across 2 (kind, level) variants share 1 InstancedMesh per layer (2-6 total, never 12x).
      const instancedMeshes = shelterGroup.children.filter(
        (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh
      );
      expect(instancedMeshes.length).toBeGreaterThanOrEqual(2);
      expect(instancedMeshes.length).toBeLessThanOrEqual(6);
      const counts = instancedMeshes.map((m) => m.count);
      expect(counts.every((n) => n === 4 || n === 8)).toBe(true);
      expect(counts).toContain(8);
      expect(counts).toContain(4);

      disposeWallBatches(host);
      expect(shelterGroup.children.filter((c) => c instanceof THREE.InstancedMesh)).toHaveLength(0);
    } finally {
      disposeRaftWallPrototypes(kit);
      disposeMeshBatchingMaterials(kit);
      manager.dispose();
      kit.dispose();
    }
  });

  it('builds concentrated ocean geometry, Gerstner wave sampler, and raid sea shader uniforms', () => {
    const geo = createOceanGeometry(1000, 64);
    try {
      const pos = geo.getAttribute('position');
      expect(geo.index?.count).toBe(64 * 64 * 6);
      const centerVerts: number[] = [];
      let maxAbs = 0;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
        maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y));
        if (Math.abs(y) < 1e-4 && x > 0) centerVerts.push(x);
      }
      centerVerts.sort((a, b) => a - b);
      expect(maxAbs).toBeCloseTo(500, 1);
      expect(centerVerts[0]).toBeLessThan(2.0);
    } finally {
      geo.dispose();
    }

    const calm = sampleRaidWave(12, -8, 4.2, 0);
    const storm = sampleRaidWave(12, -8, 4.2, 1);
    expect(Number.isFinite(calm.height) && Number.isFinite(calm.slopeX) && Number.isFinite(calm.slopeZ)).toBe(true);
    expect(Math.abs(storm.height)).toBeGreaterThan(Math.abs(calm.height));

    const mat = createOceanShaderMaterial(1);
    const sky = createSkyBackdrop();
    try {
      for (const name of [
        'uSunDir',
        'uSunColor',
        'uSkyTop',
        'uSkyHorizon',
        'uBoatWake',
        'uBoatSpeed',
        'uQuality',
        'uLightningFlash',
        'uRainFactor'
      ]) {
        expect(mat.uniforms[name]).toBeDefined();
      }
      for (const name of ['uTime', 'uStormFactor', 'uNight', 'uLightningFlash']) {
        expect(sky.skyMat.uniforms[name]).toBeDefined();
      }
    } finally {
      mat.dispose();
      sky.cloudMesh.geometry.dispose();
      (sky.cloudMesh.material as THREE.Material).dispose();
      sky.skyMat.dispose();
    }
  });
});
