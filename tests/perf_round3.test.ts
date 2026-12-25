import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { SW_CACHE_VERSION, classifySwRequest } from '../src/client/net/swCachePolicy.ts';
import { dropOldAssetCaches } from '../src/client/net/swRegister.ts';
import { markNonFlashOverlaysDeep } from '../src/client/render/entityGlb.ts';
import { HitFlashMaterials } from '../src/client/render/hitReact.ts';
import { fillPooledProjectile } from '../src/client/render/raidRenderer.ts';
import { SceneRenderer } from '../src/client/render/sceneRenderer.ts';
import type { ProjectileState } from '../src/shared/types.ts';

const ORIGIN = 'https://sea-comeback.example.com';

describe('Round 3 · Service Worker cache policy', () => {
  it('routes immutable 3D/art/wasm/hashed assets to cache-first (including subpath base)', () => {
    expect(
      classifySwRequest({
        method: 'GET',
        url: `${ORIGIN}/assets/models/entities/shark.glb`,
        origin: ORIGIN
      })
    ).toBe('cache-first');

    expect(
      classifySwRequest({
        method: 'GET',
        url: `${ORIGIN}/cww/assets/models/entities/boat_lv1.glb`,
        origin: ORIGIN
      })
    ).toBe('cache-first');

    expect(
      classifySwRequest({
        method: 'GET',
        url: `${ORIGIN}/assets/draco/draco_decoder.wasm`,
        origin: ORIGIN
      })
    ).toBe('cache-first');

    expect(
      classifySwRequest({
        method: 'GET',
        url: `${ORIGIN}/art/items/scrap.webp`,
        origin: ORIGIN
      })
    ).toBe('cache-first');

    expect(
      classifySwRequest({
        method: 'GET',
        url: `${ORIGIN}/assets/vendor-three-Ab12Cd34.js`,
        origin: ORIGIN
      })
    ).toBe('cache-first');
  });

  it('routes navigations and HTML documents to network-first', () => {
    expect(
      classifySwRequest({
        method: 'GET',
        url: `${ORIGIN}/`,
        origin: ORIGIN,
        mode: 'navigate'
      })
    ).toBe('network-first');

    expect(
      classifySwRequest({
        method: 'GET',
        url: `${ORIGIN}/index.html`,
        origin: ORIGIN
      })
    ).toBe('network-first');
  });

  it('asks the network first for the model lists, so returning players get new buildings', () => {
    for (const file of ['manifest.json', 'attacks/manifest.json']) {
      expect(classifySwRequest({ method: 'GET', url: `${ORIGIN}/CWW/assets/models/${file}`, origin: ORIGIN })).toBe('network-first');
    }
  });

  it('empties the caches of earlier versions at start and leaves all others alone', async () => {
    const names = new Set(['cww-assets-v1', SW_CACHE_VERSION, 'someone-else']);
    await dropOldAssetCaches({ keys: async () => [...names], delete: async (n) => names.delete(n) });
    expect([...names]).toEqual([SW_CACHE_VERSION, 'someone-else']);
  });

  it('bypasses mutations, cross-origin, websockets, dev endpoints, api, sw.js, and nocache', () => {
    const bypassCases = [
      { method: 'POST', url: `${ORIGIN}/assets/models/a.glb`, origin: ORIGIN },
      { method: 'GET', url: 'https://cdn.other.com/assets/models/a.glb', origin: ORIGIN },
      { method: 'GET', url: `${ORIGIN}/assets/models/a.glb`, origin: ORIGIN, upgrade: 'websocket' },
      { method: 'GET', url: `${ORIGIN}/@vite/client`, origin: ORIGIN },
      { method: 'GET', url: `${ORIGIN}/@fs/home/dev/file.ts`, origin: ORIGIN },
      { method: 'GET', url: `${ORIGIN}/src/main.ts`, origin: ORIGIN },
      { method: 'GET', url: `${ORIGIN}/api/health`, origin: ORIGIN },
      { method: 'GET', url: `${ORIGIN}/ws`, origin: ORIGIN },
      { method: 'GET', url: `${ORIGIN}/sw.js`, origin: ORIGIN },
      { method: 'GET', url: `${ORIGIN}/assets/models/a.glb?nocache=1`, origin: ORIGIN }
    ];
    for (const req of bypassCases) {
      expect(classifySwRequest(req), JSON.stringify(req)).toBe('bypass');
    }
  });

  it('keeps public/sw.js aligned with SW_CACHE_VERSION and lifecycle handlers', () => {
    const swPath = path.resolve(process.cwd(), 'public/sw.js');
    expect(fs.existsSync(swPath)).toBe(true);
    const src = fs.readFileSync(swPath, 'utf-8');
    expect(src).toContain(SW_CACHE_VERSION);
    expect(src).toContain("pathname.endsWith('/manifest.json')");
    expect(src).toContain("addEventListener('install'");
    expect(src).toContain('skipWaiting()');
    expect(src).toContain("addEventListener('activate'");
    expect(src).toContain("startsWith(CACHE_PREFIX)");
    expect(src).toContain('clients.claim()');
    expect(src).toContain("addEventListener('fetch'");
  });
});

describe('Round 3 · WebGL context loss & recovery', () => {
  it('handles context loss and restoration cleanly via SceneRenderer lifecycle methods', () => {
    const rippleTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    const haloTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    rippleTex.needsUpdate = false;
    haloTex.needsUpdate = false;

    const prevRippleVersion = rippleTex.version;
    const prevHaloVersion = haloTex.version;

    const hitFlashRestore = vi.fn();
    const applyPixelRatio = vi.fn();
    const stateEvents: boolean[] = [];

    const mockHost = {
      contextLost: false,
      renderer: {
        outputColorSpace: '',
        toneMapping: -1,
        shadowMap: { type: -1, enabled: true }
      },
      hitFlash: { restoreAll: hitFlashRestore },
      applyRenderPixelRatio: applyPixelRatio,
      shadowLayout: 42,
      oceanMat: { uniforms: { uRippleTex: { value: rippleTex } } },
      haloTexture: haloTex,
      warmupDone: true,
      lastDrawCalls: 10,
      lastTriangles: 200,
      camera: { position: { x: 1, y: 2, z: 3 } },
      quality: { ratio: 1.5, fps: 60 },
      onContextStateChange: (lost: boolean) => stateEvents.push(lost)
    };

    const proto = SceneRenderer.prototype as unknown as {
      handleContextLost: (this: typeof mockHost) => void;
      handleContextRestored: (this: typeof mockHost) => void;
      isContextLost: (this: typeof mockHost) => boolean;
      getDiagnostics: (this: typeof mockHost) => { webglActive: boolean; contextLost: boolean };
    };

    expect(proto.isContextLost.call(mockHost)).toBe(false);
    expect(proto.getDiagnostics.call(mockHost).webglActive).toBe(true);

    proto.handleContextLost.call(mockHost);
    expect(proto.isContextLost.call(mockHost)).toBe(true);
    expect(proto.getDiagnostics.call(mockHost)).toMatchObject({
      webglActive: false,
      contextLost: true
    });
    expect(hitFlashRestore).toHaveBeenCalledTimes(1);
    expect(stateEvents).toEqual([true]);

    // Calling twice is idempotent.
    proto.handleContextLost.call(mockHost);
    expect(hitFlashRestore).toHaveBeenCalledTimes(1);
    expect(stateEvents).toEqual([true]);

    proto.handleContextRestored.call(mockHost);
    expect(proto.isContextLost.call(mockHost)).toBe(false);
    expect(proto.getDiagnostics.call(mockHost)).toMatchObject({
      webglActive: true,
      contextLost: false
    });
    expect(applyPixelRatio).toHaveBeenCalledTimes(1);
    expect(mockHost.renderer.outputColorSpace).toBe(THREE.SRGBColorSpace);
    expect(mockHost.renderer.toneMapping).toBe(THREE.NoToneMapping);
    expect(mockHost.renderer.shadowMap.type).toBe(THREE.PCFSoftShadowMap);
    // Must not toggle shadowMap.enabled at runtime.
    expect(mockHost.renderer.shadowMap.enabled).toBe(true);
    expect(Number.isNaN(mockHost.shadowLayout)).toBe(true);
    expect(mockHost.warmupDone).toBe(false);
    expect(rippleTex.version).toBeGreaterThan(prevRippleVersion);
    expect(haloTex.version).toBeGreaterThan(prevHaloVersion);
    expect(stateEvents).toEqual([true, false]);

    rippleTex.dispose();
    haloTex.dispose();
  });

  it('registers and removes webglcontextlost/restored listeners and guards render()', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/client/render/sceneRenderer.ts'),
      'utf-8'
    );
    expect(src).toContain("addEventListener('webglcontextlost', this.boundOnContextLost, false)");
    expect(src).toContain(
      "addEventListener('webglcontextrestored', this.boundOnContextRestored, false)"
    );
    expect(src).toContain(
      "removeEventListener('webglcontextlost', this.boundOnContextLost, false)"
    );
    expect(src).toContain(
      "removeEventListener('webglcontextrestored', this.boundOnContextRestored, false)"
    );
    expect(src).toContain('e.preventDefault();');
    expect(src).toContain('this.renderer && !this.contextLost');
  });
});

describe('Round 3 · Hit-flash noHitFlash tagging', () => {
  it('skips tagged overlay meshes while still flashing solid body meshes', () => {
    const group = new THREE.Group();
    const bodyMat = new THREE.MeshBasicMaterial({ color: 0xff0000 });
    const overlayMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.4,
      depthWrite: false
    });
    const namedShadowMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });

    const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), bodyMat);
    body.name = 'hull_body';
    const aura = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), overlayMat);
    aura.name = 'mesh_01';
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.5, 8), namedShadowMat);
    shadow.name = 'contact_shadow_disc';

    group.add(body, aura, shadow);
    markNonFlashOverlaysDeep(group);

    expect(body.userData.noHitFlash).toBeUndefined();
    expect(aura.userData.noHitFlash).toBe(true);
    expect(shadow.userData.noHitFlash).toBe(true);

    const flash = new HitFlashMaterials();
    flash.set(group, true);
    expect(body.material).toBe(flash.material);
    expect(aura.material).toBe(overlayMat);
    expect(shadow.material).toBe(namedShadowMat);

    flash.set(group, false);
    expect(body.material).toBe(bodyMat);

    flash.dispose();
    body.geometry.dispose();
    aura.geometry.dispose();
    shadow.geometry.dispose();
    bodyMat.dispose();
    overlayMat.dispose();
    namedShadowMat.dispose();
  });
});

describe('Round 3 · Projectile smoothing pool safety', () => {
  it('reuses pooled slots without leaking stale optional fields across frames', () => {
    const pool: ProjectileState[] = [];
    const out: ProjectileState[] = [];

    const frame1A: ProjectileState = {
      uid: 'p1',
      ownerId: 'pirate-1',
      teamId: 'pirate',
      isPirate: true,
      faction: 'rust_fleet',
      x: 1,
      y: 2,
      z: 3,
      vx: 4,
      vy: 0,
      vz: 5,
      damage: 12,
      ttlSec: 1.5,
      level: 3
    };
    const slot0 = fillPooledProjectile(pool, out, 0, frame1A, 10, 20, 30);
    expect(slot0.faction).toBe('rust_fleet');
    expect(slot0.level).toBe(3);
    expect(slot0.x).toBe(10);
    expect(slot0.y).toBe(20);
    expect(slot0.z).toBe(30);

    // Frame 2 reuses slot 0 for a player shot with no faction and no explicit level.
    const frame2A: ProjectileState = {
      uid: 'p2',
      ownerId: 'player-1',
      teamId: 't1',
      isPirate: false,
      x: 0,
      y: 1,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 9,
      damage: 8,
      ttlSec: 1.0
    };
    out.length = 0;
    const reused = fillPooledProjectile(pool, out, 0, frame2A, 2, 3, 4);
    expect(reused).toBe(slot0);
    expect(reused.uid).toBe('p2');
    expect(reused.isPirate).toBe(false);
    expect(reused.faction).toBeUndefined();
    expect(reused.level).toBeUndefined();
    expect(reused.x).toBe(2);
    expect(reused.y).toBe(3);
    expect(reused.z).toBe(4);
    expect(out.length).toBe(1);
  });
});
