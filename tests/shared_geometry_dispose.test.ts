import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { box, createShelterBuildingModel } from '../src/client/render/buildingModels.ts';
import { createRaftWallModel } from '../src/client/render/wallModels.ts';
import { createHostileFishModel } from '../src/client/render/fishModels.ts';
import { disposeObject3D, isSharedGeometry } from '../src/client/render/geometryOwnership.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';

function makeMockKit(): MaterialKit {
  const toonGradient = new THREE.DataTexture(new Uint8Array([92, 165, 224, 255]), 4, 1, THREE.RedFormat);
  const toon = (color: number) => new THREE.MeshToonMaterial({ color, gradientMap: toonGradient });
  const basic = (color: number) => new THREE.MeshBasicMaterial({ color });
  return {
    textures: [],
    toonGradient,
    outlineMat: new THREE.MeshBasicMaterial({ color: 0x111827, side: THREE.BackSide }),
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
    glassCyan: toon(0x67e8f9),
    glowCyan: basic(0x22d3ee),
    glowYellow: basic(0xfde047),
    barrelBlue: toon(0x3b82f6),
    barrelYellow: toon(0xeab308),
    ropeTan: toon(0xd6b88d),
    seabed: toon(0x475569),
    pirateHull: toon(0x3f2e24),
    portRed: basic(0xef4444),
    portBlue: basic(0x38bdf8),
    portYellow: basic(0xfacc15),
    dispose: () => {}
  };
}

function collectGeometries(root: THREE.Object3D): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  root.traverse((obj) => {
    const geo = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (geo) out.push(geo);
  });
  return out;
}

function measureHeight(obj: THREE.Object3D): number {
  obj.updateMatrixWorld(true);
  const size = new THREE.Vector3();
  new THREE.Box3().setFromObject(obj).getSize(size);
  return size.y;
}

/** Records every geometry disposed while `fn` runs, without changing dispose semantics. */
function recordDisposals<T>(fn: () => T): { result: T; disposed: THREE.BufferGeometry[] } {
  const disposed: THREE.BufferGeometry[] = [];
  const original = THREE.BufferGeometry.prototype.dispose;
  THREE.BufferGeometry.prototype.dispose = function patchedDispose(this: THREE.BufferGeometry) {
    disposed.push(this);
    return original.call(this);
  };
  try {
    return { result: fn(), disposed };
  } finally {
    THREE.BufferGeometry.prototype.dispose = original;
  }
}

describe('shared geometry ownership (P0)', () => {
  it('flags cached primitives as shared and hands out clones of one prototype per variant', () => {
    const kit = makeMockKit();
    expect(box(1, 2, 3).userData.sharedGeo).toBe(true);
    expect(box(1, 2, 3)).toBe(box(1, 2, 3));

    const first = createShelterBuildingModel(kit, 'water_purifier', 1);
    const second = createShelterBuildingModel(kit, 'water_purifier', 1);
    const firstGeos = collectGeometries(first);
    const secondGeos = collectGeometries(second);

    // Since the prototype cache (P2) every buffer is shared with the prototype, so an instance
    // owns no geometry of its own and both instances reference the very same buffers.
    expect(firstGeos.length).toBeGreaterThan(0);
    for (const g of firstGeos) {
      expect(isSharedGeometry(g)).toBe(true);
      expect(secondGeos).toContain(g);
    }
    // The node hierarchy is per instance, so animated sub-parts can move independently.
    expect(first).not.toBe(second);
    expect(first.children[0]).not.toBe(second.children[0]);
  });

  it('never disposes prototype geometry when a facility is torn down', () => {
    const kit = makeMockKit();
    const model = createShelterBuildingModel(kit, 'defense_turret', 2);
    const { disposed } = recordDisposals(() => disposeObject3D(model));

    // An instance only borrows the prototype buffers, so tearing it down frees nothing.
    expect(disposed).toHaveLength(0);
    const rebuilt = createShelterBuildingModel(kit, 'defense_turret', 2);
    expect(measureHeight(rebuilt)).toBeGreaterThan(0.8);
  });

  it('survives repeated create -> upgrade -> demolish cycles', () => {
    const kit = makeMockKit();
    const { disposed } = recordDisposals(() => {
      for (let round = 0; round < 3; round++) {
        for (const level of [1, 2, 3] as const) {
          disposeObject3D(createShelterBuildingModel(kit, 'fishing_net', level));
        }
      }
    });

    expect(disposed.filter(isSharedGeometry)).toHaveLength(0);
    expect(disposed.length).toBeGreaterThan(0);

    // The cache is still usable and still holds intact buffers.
    const rebuilt = createShelterBuildingModel(kit, 'fishing_net', 3);
    expect(measureHeight(rebuilt)).toBeGreaterThan(0.8);
    for (const g of collectGeometries(rebuilt).filter(isSharedGeometry)) {
      expect(g.getAttribute('position').count).toBeGreaterThan(0);
    }
  });

  it('releases merge inputs while building, without freeing anything the model keeps', () => {
    const kit = makeMockKit();
    const { result: model, disposed } = recordDisposals(() =>
      createShelterBuildingModel(kit, 'eel_generator', 3)
    );
    const live = new Set(collectGeometries(model));

    expect(disposed.length).toBeGreaterThan(0);
    for (const g of disposed) expect(live.has(g)).toBe(false);
    expect(collectGeometries(model).filter(isSharedGeometry).length).toBeGreaterThan(0);
  });

  it('keeps wall models leak-free and shared-safe', () => {
    const kit = makeMockKit();
    const { result: wall, disposed } = recordDisposals(() => createRaftWallModel(kit, 'spike_fortress', 2));
    const live = new Set(collectGeometries(wall));
    expect(disposed.length).toBeGreaterThan(0);
    for (const g of disposed) expect(live.has(g)).toBe(false);

    const { disposed: teardown } = recordDisposals(() => disposeObject3D(wall));
    expect(teardown.filter(isSharedGeometry)).toHaveLength(0);
    expect(measureHeight(createRaftWallModel(kit, 'spike_fortress', 2))).toBeGreaterThan(1);
  });

  it('keeps hostile fish template geometry alive across instance teardown', () => {
    const kit = makeMockKit();
    const first = createHostileFishModel(kit, 'storm_manta');
    const second = createHostileFishModel(kit, 'storm_manta');
    const firstGeos = collectGeometries(first);
    const secondGeos = collectGeometries(second);
    expect(firstGeos.length).toBeGreaterThan(0);
    for (const g of firstGeos) expect(secondGeos).toContain(g);

    const { disposed } = recordDisposals(() => disposeObject3D(first));
    expect(disposed.filter(isSharedGeometry)).toHaveLength(0);
  });

  it('disposeObject3D honours both flag locations and leaves shared materials alone', () => {
    const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
    sharedGeo.userData.sharedGeo = true;
    const ownedGeo = new THREE.BoxGeometry(1, 1, 1);
    const legacyFlaggedGeo = new THREE.BoxGeometry(1, 1, 1);

    const kitMat = new THREE.MeshBasicMaterial();
    const sharedMat = new THREE.MeshBasicMaterial();
    sharedMat.userData.sharedMat = true;
    const ownedMat = new THREE.MeshBasicMaterial();

    const root = new THREE.Group();
    root.add(new THREE.Mesh(sharedGeo, ownedMat));
    root.add(new THREE.Mesh(ownedGeo, kitMat));
    const legacy = new THREE.Mesh(legacyFlaggedGeo, sharedMat);
    legacy.userData.sharedGeo = true;
    root.add(legacy);

    const disposedGeo: THREE.BufferGeometry[] = [];
    const disposedMat: THREE.Material[] = [];
    for (const g of [sharedGeo, ownedGeo, legacyFlaggedGeo]) {
      const original = g.dispose.bind(g);
      g.dispose = () => {
        disposedGeo.push(g);
        original();
      };
    }
    for (const m of [kitMat, sharedMat, ownedMat]) {
      const original = m.dispose.bind(m);
      m.dispose = () => {
        disposedMat.push(m);
        original();
      };
    }

    disposeObject3D(root, new Set([kitMat]));

    expect(disposedGeo).toEqual([ownedGeo]);
    expect(disposedMat).toEqual([ownedMat]);
  });
});
