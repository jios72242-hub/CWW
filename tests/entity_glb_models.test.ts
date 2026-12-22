import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  AVATAR_PIVOT_NAMES,
  ENTITY_ASSET_KEYS,
  LOBBY_PREWARM_ENTITY_KEYS,
  getBoatEntityKey,
  getCaptiveEntityKey,
  getHostileFishEntityKey,
  getLootBagEntityKey,
  getMiniRaftEntityKey,
  getNpcEntityKey,
  getPirateBoatEntityKey,
  getPlayerAvatarEntityKey,
  getSeaSharkEntityKey
} from '../src/client/render/entityGlb.ts';
import {
  buildBoatTierMesh,
  createLootBagModel,
  createPirateBoatModel,
  createPlayerRaftActor,
  createSeaSharkModel,
  disposeEntityPrototypes,
  updatePlayerActorPose
} from '../src/client/render/entityModels.ts';
import { createHostileFishModel } from '../src/client/render/fishModels.ts';
import { disposeObject3D, isSharedGeometry } from '../src/client/render/geometryOwnership.ts';
import { ModelAssetManager } from '../src/client/render/modelLoader.ts';
import {
  createCaptiveModel,
  createNpcModel,
  disposeNpcPrototypes
} from '../src/client/render/npcModels.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import { createMiniRaftModel, disposeSceneryPrototypes } from '../src/client/render/sceneryModels.ts';
import { preloadEntityAssets } from '../src/client/ui/artPreload.ts';
import { HOSTILE_FISH_ORDER } from '../src/shared/config/hostileFish.ts';
import type { AvatarStyleId, NpcId, PirateFaction, PirateTier } from '../src/shared/types.ts';

const ROOT = process.cwd();
const ENTITIES_DIR = path.join(ROOT, 'public', 'assets', 'models', 'entities');
const ENTITIES_MANIFEST_PATH = path.join(ENTITIES_DIR, 'manifest.json');

// No modelling budget any more: these only catch a raw, uncompressed export slipping in.
const MAX_GLB_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 6 * 1024 * 1024;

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
    glassCyan: new THREE.MeshToonMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.68,
      gradientMap: toonGradient
    }),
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

function parseGlb(buf: Buffer) {
  expect(buf.length).toBeGreaterThanOrEqual(20);
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  expect(magic).toBe(0x46546c67);
  expect(version).toBe(2);
  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  expect(jsonType).toBe(0x4e4f534a);
  const text = buf.subarray(20, 20 + jsonLen).toString('utf8').replace(/\0+$/, '');
  return JSON.parse(text) as {
    extensionsUsed?: string[];
    images?: Array<{ mimeType?: string }>;
    nodes?: Array<{ name?: string }>;
    scenes?: Array<{ extras?: { entityRevision?: number } }>;
  };
}

function makeFakeEntityTemplate(opts?: { namedNodes?: string[] }): THREE.Group {
  const root = new THREE.Group();
  root.userData.entityRevision = 1;
  const geo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
  const mat = new THREE.MeshStandardMaterial({ name: 'mat_hull_paint', color: 0xffffff });
  const body = new THREE.Mesh(geo, mat);
  body.name = 'fake_entity_body';
  root.add(body);
  for (const name of opts?.namedNodes ?? []) {
    const pivot = new THREE.Group();
    pivot.name = name;
    pivot.position.set(name === 'leftLegPivot' ? -0.125 : name === 'rightLegPivot' ? 0.125 : 0, name.includes('Leg') ? 0.62 : 0, 0);
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshStandardMaterial({ name: 'mat_hull_metal', color: 0xcccccc }));
    pivot.add(m);
    root.add(pivot);
  }
  return root;
}

describe('entity GLB asset pack & manifest', () => {
  it('ships all 36 Draco+WebP GLBs within per-file and total size budgets with required nodes', () => {
    expect(fs.existsSync(ENTITIES_MANIFEST_PATH)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(ENTITIES_MANIFEST_PATH, 'utf8')) as {
      models: Record<string, string>;
    };
    const keys = Object.keys(manifest.models);
    expect(keys.sort()).toEqual([...ENTITY_ASSET_KEYS].sort());
    expect(ENTITY_ASSET_KEYS.length).toBe(36);

    let totalBytes = 0;
    for (const key of ENTITY_ASSET_KEYS) {
      const rel = manifest.models[key];
      const fullPath = path.join(ENTITIES_DIR, rel);
      expect(fs.existsSync(fullPath), `${key} -> ${rel}`).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(buf.length, `${rel} looks like a raw export`).toBeLessThanOrEqual(MAX_GLB_BYTES);
      totalBytes += buf.length;

      const gltf = parseGlb(buf);
      expect(gltf.extensionsUsed ?? [], `${rel} must use Draco`).toContain('KHR_draco_mesh_compression');
      expect(gltf.scenes?.[0]?.extras?.entityRevision, `${rel} entityRevision`).toBe(1);
      expect((gltf.images ?? []).length, `${rel} embeds WebP textures`).toBeGreaterThanOrEqual(1);
      for (const img of gltf.images ?? []) {
        expect(img.mimeType, `${rel} texture mimeType`).toBe('image/webp');
      }

      const nodeNames = new Set((gltf.nodes ?? []).map((n) => n.name ?? ''));
      if (key === 'entity:boat:lv4') {
        expect(nodeNames.has('boatRadar'), 'boat_lv4 needs boatRadar').toBe(true);
        expect(nodeNames.has('boatFlags'), 'boat_lv4 needs boatFlags').toBe(true);
      }
      if (key === 'entity:shark:sea') {
        expect(nodeNames.has('tailFin'), 'sea_shark needs tailFin').toBe(true);
        expect(nodeNames.has('jaw'), 'sea_shark needs jaw').toBe(true);
      }
      if (key === 'entity:fish:vortex_swordfish') {
        expect(nodeNames.has('screw'), 'the swordfish needs its screw').toBe(true);
      }
      if (key === 'entity:prop:mini_raft') {
        expect(nodeNames.has('cargo'), 'mini_raft needs cargo').toBe(true);
      }
      if (key.startsWith('entity:player:')) {
        for (const p of AVATAR_PIVOT_NAMES) {
          expect(nodeNames.has(p), `${rel} needs pivot ${p}`).toBe(true);
        }
      }
    }

    expect(totalBytes).toBeLessThanOrEqual(MAX_TOTAL_BYTES);
    expect(LOBBY_PREWARM_ENTITY_KEYS.every((k) => ENTITY_ASSET_KEYS.includes(k))).toBe(true);
  });
});

describe('entity GLB loader, shadow safety, and in-place upgrades', () => {
  it('reuses finishSurface with sharedGeo/sharedMat, disables shadows, and survives disposeObject3D', async () => {
    const kit = makeMockKit();
    const manager = new ModelAssetManager('./');
    const origFetch = globalThis.fetch;
    const loaderInternals = manager as unknown as {
      loader: { loadAsync: (url: string) => Promise<{ scene: THREE.Group }> };
    };
    const origLoadAsync = loaderInternals.loader.loadAsync;
    const manifestJson = JSON.parse(fs.readFileSync(ENTITIES_MANIFEST_PATH, 'utf8'));
    const fetchedUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes('entities/manifest.json')) {
        return new Response(JSON.stringify(manifestJson), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ models: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }) as typeof fetch;

    loaderInternals.loader.loadAsync = async (url: string) => {
      if (url.includes('boat_lv4.glb')) {
        return { scene: makeFakeEntityTemplate({ namedNodes: ['boatRadar', 'boatFlags'] }) };
      }
      if (url.includes('sea_shark.glb')) {
        return { scene: makeFakeEntityTemplate({ namedNodes: ['tailFin'] }) };
      }
      if (url.includes('mini_raft.glb')) {
        return { scene: makeFakeEntityTemplate({ namedNodes: ['cargo'] }) };
      }
      if (url.includes('player_')) {
        return { scene: makeFakeEntityTemplate({ namedNodes: [...AVATAR_PIVOT_NAMES] }) };
      }
      return { scene: makeFakeEntityTemplate() };
    };

    try {
      const warmDefault = await preloadEntityAssets(manager, kit);
      expect(warmDefault.loaded).toBe(LOBBY_PREWARM_ENTITY_KEYS.length);
      expect(warmDefault.failed).toBe(0);
      const warm = await preloadEntityAssets(manager, kit, ENTITY_ASSET_KEYS);
      expect(warm.loaded + warm.skipped).toBe(ENTITY_ASSET_KEYS.length);
      expect(warm.failed).toBe(0);
      expect(fetchedUrls.some((u) => u.includes('assets/models/entities/manifest.json'))).toBe(true);

      // Every cached entity mesh must have sharedGeo, sharedMat, and shadows disabled.
      for (const key of ENTITY_ASSET_KEYS) {
        const tpl = manager.getCachedTemplate(key)!;
        expect(tpl, key).toBeTruthy();
        tpl.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            expect(obj.castShadow, `${key} castShadow`).toBe(false);
            expect(obj.receiveShadow, `${key} receiveShadow`).toBe(false);
            expect(isSharedGeometry(obj.geometry), `${key} sharedGeo`).toBe(true);
            const mat = obj.material as THREE.Material;
            expect(mat.userData.sharedMat, `${key} sharedMat`).toBe(true);
          }
        });
      }

      // Boat Lv4 keeps radar/flags accessible and clears cached references on upgrade.
      const boat4 = buildBoatTierMesh(kit, 4, true, manager);
      expect(boat4.userData.entityGlbUpgraded).toBe(true);
      expect(boat4.getObjectByName('boatRadar')).toBeDefined();
      expect(boat4.getObjectByName('boatFlags')).toBeDefined();

      // Player avatar upgrade preserves weapon mounts, back tanks, and pose animation.
      for (const avatar of ['orange_diver', 'cyan_ranger', 'lime_tinker'] as AvatarStyleId[]) {
        const rig = createPlayerRaftActor(kit, avatar, true, manager);
        expect(rig.diverGroup.userData.entityGlbUpgraded).toBe(true);
        expect(rig.weaponMounts.length).toBe(3);
        expect(rig.backTanks).toBeDefined();
        expect(rig.leftLegPivot.position.y).toBeCloseTo(0.62, 4);
        updatePlayerActorPose(rig, {
          animTime: 0.5,
          speed: 3,
          inRaid: true,
          inBoat: false,
          submerged: false,
          weaponLevel: 2
        });
        expect(rig.weaponMounts[1].visible).toBe(true);
      }

      // Pirate boats (all 6 variants), shark (tailFin), hostile fish (attackKind/anchor).
      for (const tier of [1, 2, 3] as PirateTier[]) {
        for (const faction of ['salt_crew', 'rust_fleet'] as PirateFaction[]) {
          const pb = createPirateBoatModel(kit, tier, faction, manager);
          expect(pb.userData.entityGlbUpgraded).toBe(true);
          expect(pb.scale.x).toBe(1);
        }
      }
      const shark = createSeaSharkModel(kit, manager);
      expect(shark.userData.entityGlbUpgraded).toBe(true);
      expect(shark.getObjectByName('tailFin')).toBeDefined();
      expect(shark.scale.x).toBe(1);

      for (const kind of HOSTILE_FISH_ORDER) {
        const fish = createHostileFishModel(kit, kind, manager);
        expect(fish.userData.entityGlbUpgraded).toBe(true);
        expect(fish.userData.attackKind).toBeTruthy();
        expect(fish.userData.attackAnchor).toBeTruthy();
      }

      // NPCs & captives keep their ground shadow disc.
      for (const npcId of ['lao_sui', 'tao_shen', 'cen_jie', 'a_wei'] as NpcId[]) {
        const npc = createNpcModel(kit, npcId, manager);
        expect(npc.userData.entityGlbUpgraded).toBe(true);
        expect(
          npc.children.some((c) => c instanceof THREE.Mesh && c.geometry instanceof THREE.CircleGeometry)
        ).toBe(true);
      }
      for (const tier of [1, 2, 3] as PirateTier[]) {
        const cap = createCaptiveModel(kit, tier, manager);
        expect(cap.userData.entityGlbUpgraded).toBe(true);
        expect(
          cap.children.some((c) => c instanceof THREE.Mesh && c.geometry instanceof THREE.CircleGeometry)
        ).toBe(true);
      }

      // Mini raft keeps cargo node and defaults hidden; loot bag upgrades cleanly.
      const raft = createMiniRaftModel(kit, manager);
      expect(raft.userData.entityGlbUpgraded).toBe(true);
      expect(raft.getObjectByName('cargo')?.visible).toBe(false);

      const bag = createLootBagModel(kit, manager);
      expect(bag.userData.entityGlbUpgraded).toBe(true);

      // disposeObject3D must never destroy cached shared GLB geometries.
      const probe = createLootBagModel(kit, manager);
      let probeGeo: THREE.BufferGeometry | null = null;
      probe.traverse((o) => {
        if (o instanceof THREE.Mesh && !probeGeo) probeGeo = o.geometry;
      });
      disposeObject3D(probe);
      expect(isSharedGeometry(probeGeo)).toBe(true);

      // Canonical key helpers sanity check.
      expect(getBoatEntityKey(1)).toBe('entity:boat:lv1');
      expect(getPirateBoatEntityKey(2, 'rust_fleet')).toBe('entity:pirate:t2:rust_fleet');
      expect(getPlayerAvatarEntityKey('cyan_ranger')).toBe('entity:player:cyan_ranger');
      expect(getSeaSharkEntityKey()).toBe('entity:shark:sea');
      expect(getHostileFishEntityKey('mine_puffer')).toBe('entity:fish:mine_puffer');
      expect(getNpcEntityKey('lao_sui')).toBe('entity:npc:lao_sui');
      expect(getCaptiveEntityKey(3)).toBe('entity:captive:t3');
      expect(getMiniRaftEntityKey()).toBe('entity:prop:mini_raft');
      expect(getLootBagEntityKey()).toBe('entity:prop:loot_bag');
    } finally {
      loaderInternals.loader.loadAsync = origLoadAsync;
      globalThis.fetch = origFetch;
      manager.dispose();
      disposeEntityPrototypes(kit);
      disposeNpcPrototypes(kit);
      disposeSceneryPrototypes(kit);
      kit.dispose();
    }
  });
});
