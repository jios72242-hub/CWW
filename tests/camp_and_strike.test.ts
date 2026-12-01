import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createShelterBuildingModel } from '../src/client/render/buildingModels.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  createInitialShelterDefenseState,
  strikeShelterFish
} from '../src/shared/sim/shelterDefense.ts';
import type { ShelterFishState } from '../src/shared/types.ts';

function makeFish(uid: string, x: number, z: number, hp = 80, kind: ShelterFishState['kind'] = 'darter'): ShelterFishState {
  return {
    uid,
    kind,
    x,
    y: 0.1,
    z,
    angle: 0,
    hp,
    maxHp: hp,
    speed: 1.5,
    targetGx: 0,
    targetGz: 0,
    biteCooldownSec: 1,
    biteFlashSec: 0,
    collisionRadius: 0.55,
    attackKind: 'bite',
    attackAnimSec: 0,
    scale: 1
  };
}

function makeStubKit(): MaterialKit {
  const toonGradient = new THREE.DataTexture(new Uint8Array([92, 165, 224, 255]), 4, 1, THREE.RedFormat);
  const makeToon = (color: number) => {
    const m = new THREE.MeshToonMaterial({ color, gradientMap: toonGradient });
    m.userData.sharedMat = true;
    return m;
  };
  const makeBasic = (color: number, side: THREE.Side = THREE.FrontSide) => {
    const m = new THREE.MeshBasicMaterial({ color, side });
    m.userData.sharedMat = true;
    return m;
  };
  return {
    textures: [toonGradient],
    toonGradient,
    outlineMat: makeBasic(0x1b242c, THREE.BackSide),
    woodDeck: makeToon(0xd9914c),
    woodTrim: makeToon(0x9b5a25),
    rustIron: makeToon(0x93a3b5),
    steel: makeToon(0x8ea2b8),
    darkSteel: makeToon(0x3b4958),
    hullRed: makeToon(0xef4444),
    ceramicWhite: makeToon(0xfef3c7),
    brassGold: makeToon(0xfacc15),
    copper: makeToon(0xea580c),
    hazard: makeToon(0xfbbf24),
    glassCyan: makeToon(0x38bdf8),
    glowCyan: makeBasic(0x22d3ee),
    glowYellow: makeBasic(0xfde047),
    barrelBlue: makeToon(0x2596ff),
    barrelYellow: makeToon(0xfbbf24),
    ropeTan: makeToon(0xd6b07a),
    seabed: makeToon(0x157496),
    pirateHull: makeToon(0x334155),
    portRed: makeBasic(0xef4444),
    portBlue: makeBasic(0x0ea5e9),
    portYellow: makeBasic(0xfacc15),
    dispose: () => {
      toonGradient.dispose();
    }
  };
}

describe('2x2 Blue camp_core modeling & shelter fish strike', () => {
  it('damages/kills nearby fish via strikeShelterFish, interrupts vortex_swordfish, and grants loot', () => {
    const shelter = createInitialShelterState('STRIKE_V2');
    expect(strikeShelterFish(shelter, 0, 0, 1).ok).toBe(false);

    const def = createInitialShelterDefenseState();
    def.phase = 'WAVE';
    const f1 = makeFish('f1', 3, 2, 100, 'darter');
    const far = makeFish('far', 25, 25, 100, 'darter');
    def.fish = [f1, far];
    shelter.defense = def;

    const r1 = strikeShelterFish(shelter, 0, 0, 1);
    expect(r1.ok).toBe(true);
    expect((r1.damage ?? 0) > 0).toBe(true);
    expect(f1.hp).toBeLessThan(100);
    expect(far.hp).toBe(100);

    // Weapon Lv3 hits harder, kills low-HP shark, grants raw_fish + scrap_alloy, and interrupts swordfish
    const f2 = makeFish('f2', 2, 1, 20, 'shark');
    def.fish = [f2];
    const fishBefore = shelter.storage.find((s) => s.itemId === 'raw_fish')?.qty ?? 0;
    const alloyBefore = shelter.storage.find((s) => s.itemId === 'scrap_alloy')?.qty ?? 0;
    const rKill = strikeShelterFish(shelter, 0, 0, 3);
    expect(rKill).toMatchObject({ ok: true, killed: true });
    expect((rKill.damage ?? 0) > (r1.damage ?? 0)).toBe(true);
    expect(def.kills).toBe(1);
    expect((shelter.storage.find((s) => s.itemId === 'raw_fish')?.qty ?? 0)).toBeGreaterThan(fishBefore);
    expect((shelter.storage.find((s) => s.itemId === 'scrap_alloy')?.qty ?? 0)).toBeGreaterThan(alloyBefore);

    const sword = makeFish('sw1', 3, 0, 200, 'vortex_swordfish');
    sword.aiState = 'TELEGRAPH';
    def.fish = [sword];
    strikeShelterFish(shelter, 0, 0, 2);
    expect(sword.aiState).toBe('STUNNED');
  });

  it('builds native 1:1 2x2 camp_core models (Lv 1-3) with growing height and batched meshes', () => {
    const kit = makeStubKit();
    try {
      const heights: number[] = [];
      for (const lv of [1, 2, 3] as const) {
        const model = createShelterBuildingModel(kit, 'camp_core', lv);
        model.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(model);
        const size = bounds.getSize(new THREE.Vector3());
        expect(size.x).toBeGreaterThanOrEqual(4.6);
        expect(size.x).toBeLessThanOrEqual(6.2);
        expect(size.z).toBeGreaterThanOrEqual(4.6);
        expect(size.z).toBeLessThanOrEqual(6.2);
        heights.push(bounds.max.y);

        let meshCount = 0;
        model.traverse((o) => {
          if (o instanceof THREE.Mesh) meshCount += 1;
        });
        expect(meshCount).toBeGreaterThan(4);
        expect(meshCount).toBeLessThanOrEqual(35);
      }
      expect(heights[2]).toBeGreaterThanOrEqual(heights[0]);
    } finally {
      kit.dispose();
    }
  });
});
