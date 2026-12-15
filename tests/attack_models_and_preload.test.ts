import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ATTACK_ASSET_KEYS,
  AttackModelPool,
  createAttackFallbackModel,
  disposeAttackFallbacks,
  getEnemyAttackKey,
  getHookAttackKey,
  getHookRopeStyle,
  getTurretAttackKey,
  getWeaponAttackKey,
  type EnemyAttackKind
} from '../src/client/render/attackModels.ts';
import { getAttackImpactStyle } from '../src/client/render/damageFeedback.ts';
import {
  createGrapplingClawModel,
  disposeEntityPrototypes,
  updateGrapplingClawLevel
} from '../src/client/render/entityModels.ts';
import { createHostileFishModel } from '../src/client/render/fishModels.ts';
import { emitEnemyAttackCue, emitWeaponAttackModelFx } from '../src/client/render/fxManager.ts';
import { isSharedGeometry } from '../src/client/render/geometryOwnership.ts';
import {
  LOBBY_PREWARM_BUILDING_KEYS,
  ModelAssetManager
} from '../src/client/render/modelLoader.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import { getTurretProjectileSpec } from '../src/client/render/turretThrow.ts';
import { preload3DAssets, preloadInGameArt } from '../src/client/ui/artPreload.ts';
import { HOSTILE_FISH_ORDER } from '../src/shared/config/hostileFish.ts';

const ROOT = process.cwd();
const ATTACKS_DIR = path.join(ROOT, 'public', 'assets', 'models', 'attacks');
const ATTACKS_MANIFEST_PATH = path.join(ATTACKS_DIR, 'manifest.json');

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
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8').replace(/\0+$/, ''));
  const binHeaderOffset = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binHeaderOffset);
  const binStart = binHeaderOffset + 8;
  const bin = buf.subarray(binStart, binStart + binLen);
  return { magic, version, jsonType, gltf, bin };
}

function readWebpDimensions(webp: Buffer): { width: number; height: number } {
  expect(webp.subarray(0, 4).toString('ascii')).toBe('RIFF');
  expect(webp.subarray(8, 12).toString('ascii')).toBe('WEBP');
  const chunkType = webp.subarray(12, 16).toString('ascii');
  if (chunkType === 'VP8X') {
    const w = 1 + (webp[24] | (webp[25] << 8) | (webp[26] << 16));
    const h = 1 + (webp[27] | (webp[28] << 8) | (webp[29] << 16));
    return { width: w, height: h };
  }
  if (chunkType === 'VP8 ') {
    const w = webp.readUInt16LE(26) & 0x3fff;
    const h = webp.readUInt16LE(28) & 0x3fff;
    return { width: w, height: h };
  }
  if (chunkType === 'VP8L') {
    const bits = webp.readUInt32LE(21);
    const w = (bits & 0x3fff) + 1;
    const h = ((bits >> 14) & 0x3fff) + 1;
    return { width: w, height: h };
  }
  throw new Error(`Unsupported WebP chunk ${chunkType}`);
}

describe('attack 3D models budget & manifest', () => {
  it('ships all 20 Draco+WebP attack GLBs within <= 40 KB each and <= 600 KB total', () => {
    expect(fs.existsSync(ATTACKS_MANIFEST_PATH)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(ATTACKS_MANIFEST_PATH, 'utf8')) as {
      models: Record<string, string>;
    };

    expect(Object.keys(manifest.models).sort()).toEqual([...ATTACK_ASSET_KEYS].sort());

    let dirTotalBytes = fs.statSync(ATTACKS_MANIFEST_PATH).size;
    for (const key of ATTACK_ASSET_KEYS) {
      const rel = manifest.models[key];
      const fullPath = path.join(ATTACKS_DIR, rel);
      expect(fs.existsSync(fullPath), `${rel} exists`).toBe(true);
      const buf = fs.readFileSync(fullPath);
      dirTotalBytes += buf.length;
      expect(buf.length, `${rel} <= 40 KB`).toBeLessThanOrEqual(40 * 1024);

      const { magic, version, gltf, bin } = parseGlb(buf);
      expect(magic).toBe(0x46546c67);
      expect(version).toBe(2);
      expect(gltf.extensionsUsed ?? []).toContain('KHR_draco_mesh_compression');

      for (const img of (gltf.images ?? []) as Array<{ mimeType?: string; bufferView?: number }>) {
        expect(img.mimeType, `${rel} uses webp`).toBe('image/webp');
        expect(typeof img.bufferView).toBe('number');
        const bv = gltf.bufferViews[img.bufferView!];
        expect(bv.byteLength, `${rel} webp <= 64 KB`).toBeLessThanOrEqual(64 * 1024);
        const webpBytes = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
        const dims = readWebpDimensions(webpBytes);
        expect(dims.width).toBeGreaterThanOrEqual(128);
        expect(dims.width).toBeLessThanOrEqual(256);
        expect(dims.height).toBeGreaterThanOrEqual(128);
        expect(dims.height).toBeLessThanOrEqual(256);
      }
    }

    expect(dirTotalBytes, 'total attack assets <= 600 KB').toBeLessThanOrEqual(600 * 1024);
  });
});

describe('lobby idle 3D prewarm & ModelAssetManager', () => {
  it('prewarms materials & attack/shelter GLBs in idle slices, skips cached keys, and aborts safely on dispose', async () => {
    const kit = makeMockKit();
    const manager = new ModelAssetManager('./');
    const fetchedUrls: string[] = [];

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith('attacks/manifest.json')) {
        return new Response(fs.readFileSync(ATTACKS_MANIFEST_PATH, 'utf8'), { status: 200 });
      }
      if (url.endsWith('assets/models/manifest.json')) {
        return new Response(
          JSON.stringify({ models: { 'camp_core:stage1': 'camp_core_lv1.glb' } }),
          { status: 200 }
        );
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;

    const loaderInternals = manager as unknown as {
      loader: { loadAsync: (url: string) => Promise<{ scene: THREE.Group }> };
    };
    const origLoadAsync = loaderInternals.loader.loadAsync.bind(loaderInternals.loader);
    const loadedUrls: string[] = [];
    loaderInternals.loader.loadAsync = async (url: string) => {
      loadedUrls.push(url);
      const group = new THREE.Group();
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.4, 0.4, 0.4),
        new THREE.MeshStandardMaterial({ name: 'mat_attack_test', color: 0x3ecfe8 })
      );
      group.add(mesh);
      return { scene: group };
    };

    try {
      const warmedKit = manager.prewarmMaterials();
      expect(warmedKit.toonGradient).toBeInstanceOf(THREE.DataTexture);

      const summary1 = await manager.prewarmInIdle(['attack:hook:lv1', 'attack:enemy:saw', 'camp_core:stage1'], {
        kit,
        concurrency: 2,
        timeoutMs: 120
      });
      expect(summary1.loaded).toBe(3);
      expect(summary1.skipped).toBe(0);
      expect(manager.hasCached('attack:hook:lv1')).toBe(true);
      expect(manager.hasCached('attack:enemy:saw')).toBe(true);
      expect(manager.hasCached('camp_core:stage1')).toBe(true);

      // Attack meshes must never cast/receive static shadows (avoids global shader recompile).
      const cachedAttack = manager.getCachedTemplate('attack:hook:lv1')!;
      cachedAttack.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          expect(obj.castShadow).toBe(false);
          expect(obj.receiveShadow).toBe(false);
          expect(isSharedGeometry(obj.geometry)).toBe(true);
        }
      });

      // Repeating prewarm skips already-cached models without reloading.
      const beforeCount = loadedUrls.length;
      const summary2 = await manager.prewarmInIdle(['attack:hook:lv1', 'attack:enemy:saw'], { kit });
      expect(summary2.loaded).toBe(0);
      expect(summary2.skipped).toBe(2);
      expect(loadedUrls.length).toBe(beforeCount);

      expect(fetchedUrls.some((u) => u.includes('assets/models/attacks/manifest.json'))).toBe(true);
      expect(loadedUrls.some((u) => u.includes('assets/models/attacks/hook_claw_lv1.glb'))).toBe(true);

      // preload3DAssets warms attack keys + LOBBY_PREWARM_BUILDING_KEYS without throwing.
      const fullRes = await preload3DAssets(manager, kit);
      expect(fullRes.loaded + fullRes.skipped + fullRes.failed).toBe(
        ATTACK_ASSET_KEYS.length + LOBBY_PREWARM_BUILDING_KEYS.length
      );
    } finally {
      loaderInternals.loader.loadAsync = origLoadAsync;
      globalThis.fetch = origFetch;
      manager.dispose();
      const postDispose = await manager.prewarmInIdle(['attack:hook:lv2'], { kit });
      expect(postDispose.loaded).toBe(0);
      kit.dispose();
    }
  });

  it('preloadInGameArt executes cleanly even without an active WebGL renderer', () => {
    expect(() => preloadInGameArt()).not.toThrow();
  });
});

describe('AttackModelPool, grappling claws, turret specs, and hostile fish anchors', () => {
  it('pools all 20 attack models with zero allocations on repeated frames and never frees sharedGeo', () => {
    const kit = makeMockKit();
    const parent = new THREE.Group();
    const pool = new AttackModelPool(parent, kit, { capacityPerKey: 8, maxEffects: 16 });
    const manager = new ModelAssetManager('./');

    try {
      for (const key of ATTACK_ASSET_KEYS) {
        expect(pool.getLayerCount(key)).toBeGreaterThanOrEqual(1);
      }

      // Verify no shadow casting/receiving on any pooled InstancedMesh.
      for (const child of parent.children) {
        expect(child).toBeInstanceOf(THREE.InstancedMesh);
        expect(child.castShadow).toBe(false);
        expect(child.receiveShadow).toBe(false);
        expect(isSharedGeometry((child as THREE.InstancedMesh).geometry)).toBe(true);
      }

      // Repeated fire/step cycles update instance counts without creating scene objects.
      const initialChildCount = parent.children.length;
      for (let frame = 0; frame < 4; frame++) {
        pool.beginFrame();
        pool.pushInstance('attack:weapon:lv1', frame, 1, 2);
        pool.pushInstance('attack:turret:tesla', 1, 2, frame);
        if (frame === 0) {
          emitWeaponAttackModelFx(pool, 0, 0.5, 0, 0.4, 3);
          emitEnemyAttackCue(
            { spawnBurst: () => {}, spawnRing: () => {} },
            pool,
            { attackKind: 'waterspout', x: 4, z: -3 }
          );
        }
        pool.stepEffects(0.05);
        pool.endFrame();
      }
      expect(parent.children.length).toBe(initialChildCount);
      expect(pool.getActiveInstanceCount('attack:weapon:lv1')).toBe(1);
      expect(pool.getActiveInstanceCount('attack:turret:tesla')).toBe(1);
      expect(pool.getActiveInstanceCount('attack:weapon:lv3')).toBe(1);
      expect(pool.getActiveInstanceCount('attack:enemy:waterspout')).toBe(1);

      // Inject a cached GLB template and verify upgradeFromModelLoader swaps cleanly.
      const cacheMap = (manager as unknown as { templateCache: Map<string, THREE.Group> }).templateCache;
      const customTpl = createAttackFallbackModel(kit, 'attack:turret:catapult');
      cacheMap.set('attack:turret:catapult', customTpl);
      pool.upgradeFromModelLoader(manager);
      expect(pool.isKeyUpgraded('attack:turret:catapult')).toBe(true);

      // Disposing the pool must leave shared fallback geometries intact.
      const fallbackProbe = createAttackFallbackModel(kit, 'attack:hook:lv1');
      let probeGeo: THREE.BufferGeometry | null = null;
      fallbackProbe.traverse((o) => {
        if (o instanceof THREE.Mesh && !probeGeo) probeGeo = o.geometry;
      });
      pool.dispose();
      expect(parent.children.length).toBe(0);
      expect(isSharedGeometry(probeGeo)).toBe(true);
    } finally {
      manager.dispose();
      disposeAttackFallbacks(kit);
      kit.dispose();
    }
  });

  it('scales grappling claws across Lv1-3 and exposes rope styles, turret specs, impact styles, and fish anchors', () => {
    const kit = makeMockKit();
    try {
      const c1 = createGrapplingClawModel(kit, 1, null);
      const c2 = createGrapplingClawModel(kit, 2, null);
      const c3 = createGrapplingClawModel(kit, 3, null);
      expect(c1.userData.hookLevel).toBe(1);
      expect(c2.userData.hookLevel).toBe(2);
      expect(c3.userData.hookLevel).toBe(3);

      updateGrapplingClawLevel(c1, kit, 3, null);
      expect(c1.userData.hookLevel).toBe(3);
      expect(getHookRopeStyle(1).colorHex).not.toBe(getHookRopeStyle(3).colorHex);

      expect(getHookAttackKey(2)).toBe('attack:hook:lv2');
      expect(getWeaponAttackKey(3)).toBe('attack:weapon:lv3');
      expect(getTurretAttackKey(2)).toBe('attack:turret:blower');
      expect(getTurretProjectileSpec(1).assetKey).toBe('attack:turret:catapult');
      expect(getTurretProjectileSpec(2).assetKey).toBe('attack:turret:blower');
      expect(getTurretProjectileSpec(3).assetKey).toBe('attack:turret:tesla');

      const enemyKinds: EnemyAttackKind[] = [
        'bite',
        'ranged',
        'lunge',
        'ram',
        'saw',
        'explode',
        'acid',
        'lightning',
        'waterspout',
        'frost'
      ];
      for (const ek of enemyKinds) {
        expect(getEnemyAttackKey(ek)).toBe(`attack:enemy:${ek}`);
        expect(getAttackImpactStyle(ek).ringRadius).toBeGreaterThan(0);
      }

      for (const species of HOSTILE_FISH_ORDER) {
        const fish = createHostileFishModel(kit, species);
        expect(fish.userData.attackKind).toBeTruthy();
        expect(fish.userData.attackAnchor).toBeDefined();
      }
    } finally {
      disposeEntityPrototypes(kit);
      kit.dispose();
    }
  });
});
