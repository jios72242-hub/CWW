import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createSeaSharkModel, createLootBagModel, createPirateBoatModel, createPlayerRaftActor, createReturnBeaconModel } from '../src/client/render/entityModels.ts';
import { createShelterBuildingModel } from '../src/client/render/buildingModels.ts';
import { createHostileFishModel } from '../src/client/render/fishModels.ts';
import { createNpcModel } from '../src/client/render/npcModels.ts';
import { createMooredBoatModel } from '../src/client/render/sceneryModels.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { PROTOCOL_VERSION } from '../src/shared/protocol/messages.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import {
  activateBoatTurboBoost,
  createSeaRaidRuntime,
  spawnPlayerInRaid,
  stepSeaRaidTick
} from '../src/shared/sim/seaRaidSim.ts';
import { placeBuilding } from '../src/shared/sim/shelterSim.ts';
import type { ClientInputState, HostileFishId, NpcId, PlayerSimState } from '../src/shared/types.ts';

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

function measureSize(obj: THREE.Object3D): THREE.Vector3 {
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  const size = new THREE.Vector3();
  box.getSize(size);
  return size;
}

describe('Round 23: 3D Modeling Upgrades & Bug Fixes', () => {
  it('instantiates all upgraded entity, NPC, boat, and hostile fish models without errors', () => {
    const kit = makeMockKit();

    const raftActor = createPlayerRaftActor(kit, 'orange_diver', false);
    expect(measureSize(raftActor.boatGroup).length()).toBeGreaterThan(1);
    expect(raftActor.boatLv2Group).toBeTruthy();
    expect(raftActor.boatLv3Group).toBeTruthy();
    expect(raftActor.boatBoostFlame).toBeTruthy();

    const moored = createMooredBoatModel(kit);
    expect(measureSize(moored).length()).toBeGreaterThan(1);

    const shark = createSeaSharkModel(kit);
    const sharkSize = measureSize(shark);
    expect(sharkSize.z).toBeGreaterThan(sharkSize.x);
    expect(shark.getObjectByName('tailFin')).toBeTruthy();

    for (const tier of [1, 2, 3] as const) {
      for (const faction of ['salt_crew', 'rust_fleet'] as const) {
        const pirate = createPirateBoatModel(kit, tier, faction);
        expect(measureSize(pirate).length()).toBeGreaterThan(2);
      }
    }

    const beacon = createReturnBeaconModel('#facc15', kit);
    expect(measureSize(beacon).y).toBeGreaterThan(2);

    const loot = createLootBagModel(kit);
    expect(measureSize(loot).length()).toBeGreaterThan(0.5);

    const npcs: NpcId[] = ['lao_sui', 'tao_shen', 'cen_jie', 'a_wei'];
    for (const npc of npcs) {
      const npcGroup = createNpcModel(kit, npc);
      expect(measureSize(npcGroup).y).toBeGreaterThan(1.0);
    }

    const allFish: HostileFishId[] = [
      'storm_manta',
      'chainsaw_sawfish',
      'acid_archerfish',
      'vortex_swordfish',
      'mine_puffer',
      'frost_hail_whale'
    ];
    for (const fk of allFish) {
      const fishGroup = createHostileFishModel(kit, fk);
      expect(measureSize(fishGroup).length()).toBeGreaterThan(0.5);
    }

    // Elongated fish & shark must orient forward along +Z rather than sideways along X
    const forwardOriented: HostileFishId[] = [
      'chainsaw_sawfish',
      'acid_archerfish',
      'vortex_swordfish',
      'frost_hail_whale'
    ];
    for (const fk of forwardOriented) {
      const size = measureSize(createHostileFishModel(kit, fk));
      expect(size.z).toBeGreaterThan(size.x);
    }
  });

  it('clears boatBoostSec immediately when diving off the boat', () => {
    const rt = createSeaRaidRuntime({
      raidId: 'r_dive_boost',
      seed: 77,
      teamIds: ['T1'],
      teamNames: { T1: 'Test' },
      teaching: false
    });
    const p: PlayerSimState = {
      playerId: 'p1',
      teamId: 'T1',
      name: 'Diver',
      avatar: 'orange_diver',
      alive: true,
      extracted: false,
      inWater: false,
      aboardBoat: true,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      facingAngle: 0,
      vitals: {
        hp: 100,
        maxHp: 100,
        hunger: 100,
        maxHunger: 100,
        thirst: 100,
        maxThirst: 100,
        stamina: 100,
        maxStamina: 100,
        oxygen: 100,
        maxOxygen: 100
      },
      gear: {
        hookLevel: 1,
        oxygenLevel: 1,
        weaponLevel: 1,
        securePodSlots: 1,
        boatLevel: 2,
        durability: 100,
        maxDurability: 100
      },
      inventory: {
        maxSlots: 8,
        maxWeightKg: 20,
        backpack: [],
        securePod: []
      },
      hook: {
        active: false,
        returning: false,
        x: 0,
        y: 0,
        z: 0,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
        speed: 30,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
        dist: 0,
        latchedNodeUid: null
      },
      fireCooldownSec: 0,
      attackCooldownSec: 0,
      extractionProgressSec: 0,
      spawnProtectionSec: 0,
      lastDamagerId: null,
      lastDeathReason: null
    };
    rt.snapshot.players.push(p);
    spawnPlayerInRaid(rt, p);

    const boostRes = activateBoatTurboBoost(rt, p);
    expect(boostRes.ok).toBe(true);
    expect(p.boatBoostSec).toBeGreaterThan(0);

    const diveInput: ClientInputState = {
      seq: 1,
      moveX: 0,
      moveZ: 0,
      diveDelta: -1,
      sprint: false,
      extractHold: false
    };
    stepSeaRaidTick(rt, 0.05, () => diveInput);
    expect(p.aboardBoat).toBe(false);
    expect(p.boatBoostSec).toBe(0);
  });

  it('RELOCATE preserves utility links and clamps nearby shelter player onto walkable deck', () => {
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: () => {},
      nowMsFn: () => 1_700_000_000_000
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'tok-reloc',
      playerName: '搬迁工匠',
      avatar: 'lime_tinker',
      createRoom: true
    })!;
    const session = core.getSession(pid)!;
    const room = core.getRoomSave(session.roomCode)!;
    room.shelter.tutorial.completed = true;
    room.shelter.tutorial.step = 'COMPLETE';
    for (const [gx, gz] of [
      [2, 0],
      [2, 1],
      [-2, 0]
    ] as const) {
      if (!room.shelter.tiles.some((t) => t.gx === gx && t.gz === gz)) {
        room.shelter.tiles.push({ gx, gz, tier: 1, hp: 100, maxHp: 100 });
      }
    }
    room.shelter.storage.push(
      { itemId: 'driftwood', qty: 100 },
      { itemId: 'polymer_scrap', qty: 100 },
      { itemId: 'scrap_alloy', qty: 100 },
      { itemId: 'copper_coil', qty: 20 }
    );

    const placed = placeBuilding(room.shelter, 'pedal_generator', 2, 0);
    expect(placed.ok).toBe(true);
    const uid = placed.building!.uid;
    placed.building!.constructionSec = 0;

    const targetPurUid = 'b_test_pur';
    room.shelter.buildings.push({
      uid: targetPurUid,
      kind: 'water_purifier',
      gx: 2,
      gz: 1,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: 100,
      maxHp: 100
    });
    room.shelter.links = [{ id: 'l_test_reloc', kind: 'power', fromUid: uid, toUid: targetPurUid }];

    // Position player nearby on deck, then relocate away
    session.mode = 'SHELTER';
    session.shelterPos.x = 0;
    session.shelterPos.z = 0;

    core.handleRawPacket(pid, {
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'RELOCATE',
      uid,
      gx: -2,
      gz: 0
    });

    const moved = room.shelter.buildings.find((b) => b.uid === uid)!;
    expect(moved.gx).toBe(-2);
    expect(moved.gz).toBe(0);
    expect(room.shelter.links?.length).toBe(1);
    expect(Number.isFinite(session.shelterPos.x)).toBe(true);
    expect(Number.isFinite(session.shelterPos.z)).toBe(true);
  });

  it('builds 5 distinct Camp Core evolution stages (Lv1-Lv5) within collision footprint and strict height growth', () => {
    const kit = makeMockKit();
    const heights: number[] = [];
    for (const stage of [1, 2, 3, 4, 5] as const) {
      const mesh = createShelterBuildingModel(kit, 'camp_core', Math.min(3, stage) as 1 | 2 | 3, {
        campStage: stage
      });
      const size = measureSize(mesh);
      expect(size.x / 2).toBeLessThanOrEqual(2.65);
      expect(size.z / 2).toBeLessThanOrEqual(2.65);
      heights.push(size.y);
    }
    expect(heights[0]).toBeLessThan(heights[1]);
    expect(heights[1]).toBeLessThan(heights[2]);
    expect(heights[2]).toBeLessThan(heights[3]);
    expect(heights[3]).toBeLessThan(heights[4]);
    expect(heights[4]).toBeGreaterThanOrEqual(heights[0] * 2.2);
  });

  it('builds redesigned dormitory, storage_chest, and water_purifier Lv1-Lv3 with clear progression', () => {
    const kit = makeMockKit();
    for (const kind of ['dormitory', 'storage_chest', 'water_purifier'] as const) {
      const h1 = measureSize(createShelterBuildingModel(kit, kind, 1)).y;
      const h2 = measureSize(createShelterBuildingModel(kit, kind, 2)).y;
      const h3 = measureSize(createShelterBuildingModel(kit, kind, 3)).y;
      expect(h1).toBeGreaterThan(0.8);
      expect(h2).toBeGreaterThan(h1);
      expect(h3).toBeGreaterThan(h2);
    }
  });
});
