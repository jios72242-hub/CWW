import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  box,
  createShelterBuildingModel,
  disposeShelterBuildingPrototypes
} from '../src/client/render/buildingModels.ts';
import { createRaftWallModel, disposeRaftWallPrototypes } from '../src/client/render/wallModels.ts';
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

describe('model prototype cache (P2)', () => {
  it('assembles a variant once and clones it for every further facility', () => {
    const kit = makeMockKit();
    const a = createShelterBuildingModel(kit, 'storage_chest', 2);
    const b = createShelterBuildingModel(kit, 'storage_chest', 2);

    expect(a).not.toBe(b);
    const ga = collectGeometries(a);
    const gb = collectGeometries(b);
    expect(ga.length).toBeGreaterThan(0);
    for (const g of ga) {
      expect(isSharedGeometry(g)).toBe(true);
      expect(gb).toContain(g);
    }
  });

  it('keeps animated sub-parts and transforms independent between instances', () => {
    const kit = makeMockKit();
    const a = createShelterBuildingModel(kit, 'sea_purifier', 1);
    const b = createShelterBuildingModel(kit, 'sea_purifier', 1);
    const spinA = a.getObjectByName('spinner');
    const spinB = b.getObjectByName('spinner');
    expect(spinA).toBeTruthy();
    expect(spinB).toBeTruthy();
    expect(spinA).not.toBe(spinB);

    spinA!.rotation.y = 1.5;
    a.scale.setScalar(2);
    expect(spinB!.rotation.y).toBe(0);
    expect(b.scale.x).toBe(1);
  });

  it('builds separate prototypes for different variants', () => {
    const kit = makeMockKit();
    const lv1 = new Set(collectGeometries(createShelterBuildingModel(kit, 'water_purifier', 1)));
    const lv2 = collectGeometries(createShelterBuildingModel(kit, 'water_purifier', 2));
    expect(lv2.some((g) => !lv1.has(g))).toBe(true);

    const idle = new Set(collectGeometries(createShelterBuildingModel(kit, 'pedal_generator', 1)));
    const worker = collectGeometries(createShelterBuildingModel(kit, 'pedal_generator', 1, { worker: true }));
    expect(worker.some((g) => !idle.has(g))).toBe(true);
  });

  it('frees prototype buffers only when the cache is released', () => {
    const kit = makeMockKit();
    const model = createShelterBuildingModel(kit, 'salt_rack', 3);
    const first = collectGeometries(model);

    // Tearing an instance down must not touch the prototype.
    expect(recordDisposals(() => disposeObject3D(model)).disposed).toHaveLength(0);

    const { disposed } = recordDisposals(() => disposeShelterBuildingPrototypes(kit));
    expect(disposed.length).toBeGreaterThan(0);
    for (const g of disposed) expect(first).toContain(g);

    // Cached primitives survive the release, and the next facility gets a freshly built prototype.
    expect(box(1, 2, 3).userData.sharedGeo).toBe(true);
    const rebuilt = createShelterBuildingModel(kit, 'salt_rack', 3);
    const rebuiltGeos = new Set(collectGeometries(rebuilt));
    expect(first.some((g) => rebuiltGeos.has(g))).toBe(false);
    expect(measureHeight(rebuilt)).toBeGreaterThan(0.5);
  });

  it('caches wall models per kind and level', () => {
    const kit = makeMockKit();
    const a = createRaftWallModel(kit, 'barrel_wall', 2);
    const b = createRaftWallModel(kit, 'barrel_wall', 2);
    const ga = collectGeometries(a);
    expect(ga.length).toBeGreaterThan(0);
    for (const g of ga) expect(collectGeometries(b)).toContain(g);

    const lv1 = new Set(collectGeometries(createRaftWallModel(kit, 'barrel_wall', 1)));
    expect(ga.some((g) => !lv1.has(g))).toBe(true);

    expect(recordDisposals(() => disposeObject3D(a)).disposed).toHaveLength(0);
    const { disposed } = recordDisposals(() => disposeRaftWallPrototypes(kit));
    expect(disposed.length).toBeGreaterThan(0);
    expect(measureHeight(createRaftWallModel(kit, 'barrel_wall', 2))).toBeGreaterThan(1);
  });
});
