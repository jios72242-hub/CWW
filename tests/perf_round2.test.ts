import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { disposeObject3D, isSharedGeometry, markSharedGeometry } from '../src/client/render/geometryOwnership.ts';
import {
  createPooledMicroWeatherGroup,
  disposeMicroWeatherPool
} from '../src/client/render/microWeatherPool.ts';
import {
  createOceanRippleTexture,
  createOceanShaderMaterial
} from '../src/client/render/oceanShader.ts';
import { PartBatcher } from '../src/client/render/partBatcher.ts';
import {
  clearPlacementSpotsCache,
  computePlacementSpotsCached
} from '../src/client/render/placementCache.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';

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
    glassCyan: new THREE.MeshToonMaterial({ color: 0x38bdf8, gradientMap: toonGradient }),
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

describe('Round 2 GPU & 60Hz hot-path optimizations', () => {
  it('bakes a seamless tileable ocean ripple slope texture and wires uRippleTex', () => {
    const tex = createOceanRippleTexture(128);
    expect(tex).toBeInstanceOf(THREE.DataTexture);
    expect(tex.image.width).toBe(128);
    expect(tex.image.height).toBe(128);
    expect(tex.wrapS).toBe(THREE.RepeatWrapping);
    expect(tex.wrapT).toBe(THREE.RepeatWrapping);
    expect(tex.generateMipmaps).toBe(true);
    expect(tex.minFilter).toBe(THREE.LinearMipmapNearestFilter);
    const data = tex.image.data as Uint8Array;
    expect(data.length).toBe(128 * 128 * 4);
    let minVal = 255;
    let maxVal = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] < minVal) minVal = data[i];
      if (data[i] > maxVal) maxVal = data[i];
    }
    expect(maxVal).toBeGreaterThan(minVal);
    tex.dispose();

    const mat = createOceanShaderMaterial(1);
    expect(mat.uniforms.uRippleTex?.value).toBeInstanceOf(THREE.DataTexture);
    expect(mat.fragmentShader).toContain('texture2D(uRippleTex');
    expect(mat.fragmentShader).not.toContain('snoiseDeriv(q)');
    let rippleDisposed = false;
    (mat.uniforms.uRippleTex.value as THREE.DataTexture).addEventListener('dispose', () => {
      rippleDisposed = true;
    });
    mat.dispose();
    expect(rippleDisposed).toBe(true);
  });

  it('PartBatcher skips GPU instanceMatrix uploads on unchanged static frames', () => {
    const scene = new THREE.Scene();
    const batcher = new PartBatcher();
    scene.add(batcher.group);

    const geo = markSharedGeometry(new THREE.BoxGeometry(1, 1, 1));
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    mat.userData.sharedMat = true;

    const root = new THREE.Group();
    root.userData.marineRevision = 1;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'part';
    root.add(mesh);
    scene.add(root);
    scene.updateMatrixWorld(true);

    // First sync uploads once (version increments from 0 -> 1).
    batcher.sync([root], null);
    expect(batcher.activeBatchCount).toBe(1);
    const inst = batcher.group.children[0] as THREE.InstancedMesh;
    const vAfterFirst = inst.instanceMatrix.version;
    expect(vAfterFirst).toBeGreaterThan(0);

    // Second identical sync skips GPU upload completely.
    batcher.sync([root], null);
    expect(inst.instanceMatrix.version).toBe(vAfterFirst);

    // Moving the building triggers an upload immediately.
    root.position.set(2.5, 0, -1);
    scene.updateMatrixWorld(true);
    batcher.sync([root], null);
    expect(inst.instanceMatrix.version).toBeGreaterThan(vAfterFirst);

    // Unchanged again -> skipped.
    const vAfterMove = inst.instanceMatrix.version;
    batcher.sync([root], null);
    expect(inst.instanceMatrix.version).toBe(vAfterMove);

    batcher.dispose();
    geo.dispose();
    mat.dispose();
  });

  it('caches placement & relocation spots until layout or player cell changes', () => {
    clearPlacementSpotsCache();
    const shelter = createInitialShelterState('PERF2', false);
    const b = {
      uid: 'b_test',
      kind: 'storage_chest' as const,
      level: 1 as const,
      gx: 0,
      gz: 0,
      rotation: 0 as const,
      progressSec: 0,
      readyQty: 0,
      hp: 100,
      maxHp: 100
    };
    shelter.buildings.push(b);

    const first = computePlacementSpotsCached(shelter, {
      relocateUid: 'b_test',
      deckPlacement: false,
      buildPlacementKind: null,
      selfX: 0.1,
      selfZ: 0.1
    });
    const second = computePlacementSpotsCached(shelter, {
      relocateUid: 'b_test',
      deckPlacement: false,
      buildPlacementKind: null,
      selfX: 0.2,
      selfZ: -0.2
    });
    // Same player grid cell & unchanged layout returns the exact cached object.
    expect(second).toBe(first);
    expect(first.adjacencySession?.ignoreUid).toBe('b_test');

    // Moving player to a different cell invalidates the cache.
    const moved = computePlacementSpotsCached(shelter, {
      relocateUid: 'b_test',
      deckPlacement: false,
      buildPlacementKind: null,
      selfX: 4.5,
      selfZ: 0
    });
    expect(moved).not.toBe(first);

    // Deck placement mode returns valid adjacent water cells.
    const deck = computePlacementSpotsCached(shelter, {
      relocateUid: null,
      deckPlacement: true,
      buildPlacementKind: null,
      selfX: 4.5,
      selfZ: 0
    });
    expect(deck.spots.length).toBeGreaterThan(0);
    expect(deck.adjacencySession).toBeNull();

    // No active tool returns empty spots cleanly.
    const idle = computePlacementSpotsCached(shelter, {
      relocateUid: null,
      deckPlacement: false,
      buildPlacementKind: null,
      selfX: 4.5,
      selfZ: 0
    });
    expect(idle.spots).toEqual([]);
  });

  it('pools micro-weather geometries and materials with shadows disabled', () => {
    const kit = makeMockKit();
    try {
      const cloud1 = createPooledMicroWeatherGroup(kit, { type: 'local_thundercloud', x: 0, z: 0, radius: 2 });
      const cloud2 = createPooledMicroWeatherGroup(kit, { type: 'local_thundercloud', x: 5, z: -2, radius: 2 });
      const spout = createPooledMicroWeatherGroup(kit, { type: 'waterspout', x: 2, z: 2, radius: 2 });
      const hail = createPooledMicroWeatherGroup(kit, { type: 'frost_hail', x: -3, z: 1, radius: 3 });

      const c1Mesh = cloud1.children[0] as THREE.Mesh;
      const c2Mesh = cloud2.children[0] as THREE.Mesh;
      expect(c1Mesh.geometry).toBe(c2Mesh.geometry);
      expect(c1Mesh.material).toBe(c2Mesh.material);

      for (const grp of [cloud1, cloud2, spout, hail]) {
        grp.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            expect(obj.castShadow).toBe(false);
            expect(obj.receiveShadow).toBe(false);
            expect(isSharedGeometry(obj.geometry)).toBe(true);
            expect((obj.material as THREE.Material).userData.sharedMat).toBe(true);
          }
        });
      }

      // Disposing one spawned zone must not destroy shared buffers.
      let geoDisposed = false;
      c1Mesh.geometry.addEventListener('dispose', () => {
        geoDisposed = true;
      });
      disposeObject3D(cloud1);
      expect(geoDisposed).toBe(false);
    } finally {
      disposeMicroWeatherPool(kit);
      kit.dispose();
    }
  });
});
