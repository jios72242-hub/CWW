import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createInitialShelterState, createNewRoomSaveV2, migrateSaveData } from '../src/shared/save/saveMigration.ts';
import { placeWall, repairGearAtBench } from '../src/shared/sim/shelterSim.ts';
import { maxDurabilityForCamp } from '../src/shared/config/progression.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import { box, cyl, sphere } from '../src/client/render/buildingModels.ts';
import { createRaftWallModel } from '../src/client/render/wallModels.ts';
import { createHostileFishModel } from '../src/client/render/fishModels.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import { FileRoomSaveStore } from '../src/server/persistence.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { PROTOCOL_VERSION } from '../src/shared/protocol/messages.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import {
  AVATAR_PORTRAIT_URLS,
  HERO_SCENE_URL,
  HOOK_SLING_ICON_URL,
  RAFT_TILE_ICON_URLS,
  TUB_BOAT_ICON_URL,
  WEAPON_ICON_URLS,
  renderBuildingIconHtml,
  renderItemIconHtml
} from '../src/client/ui/comicIcons.ts';

describe('Optimization & stability regressions', () => {
  it('repairGearAtBench caps at scaled gear.maxDurability for Camp Lv.2+ instead of 100', () => {
    const shelter = createInitialShelterState('OPT01');
    shelter.storage = [
      { itemId: 'driftwood', qty: 20 },
      { itemId: 'scrap_alloy', qty: 20 }
    ];
    const camp5Max = maxDurabilityForCamp(5);
    expect(camp5Max).toBeGreaterThan(100);
    const gear = {
      hookLevel: 3 as const,
      oxygenLevel: 3 as const,
      weaponLevel: 3 as const,
      securePodSlots: 3 as const,
      durability: 110,
      maxDurability: camp5Max
    };
    const res = repairGearAtBench(shelter, gear);
    expect(res.ok).toBe(true);
    expect(gear.durability).toBeGreaterThan(110);
    expect(gear.durability).toBeLessThanOrEqual(camp5Max);
  });

  it('placeWall with autoDeck checks combined expand+wall costs atomically without leaking materials', () => {
    const shelter = createInitialShelterState('OPT02');
    // Enough driftwood for expandCost (4) or wood_wall (3) individually, but NOT their sum (7).
    shelter.storage = [
      { itemId: 'driftwood', qty: 5 },
      { itemId: 'polymer_scrap', qty: 10 },
      { itemId: 'scrap_alloy', qty: 10 }
    ];
    const beforeWood = countItemInStacks(shelter.storage, 'driftwood');
    const res = placeWall(shelter, 'scrap_seawall', 2, 0, 'E');
    expect(res.ok).toBe(false);
    // Materials must not be consumed on failed placement.
    expect(countItemInStacks(shelter.storage, 'driftwood')).toBe(beforeWood);
  });

  it('migrateSaveData preserves building construction and status fields across reloads', () => {
    const room = createNewRoomSaveV2('OPT03');
    room.shelter.buildings.push({
      uid: 'b_in_progress',
      kind: 'water_purifier',
      gx: 1,
      gz: 1,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: 80,
      maxHp: 80,
      constructionSec: 12,
      constructionTotalSec: 20,
      builderCaptiveUid: 'cap_1',
      linkedPowerUids: ['b_gen_1'],
      rustedSec: 5,
      frozenSec: 3
    });
    const migrated = migrateSaveData(JSON.parse(JSON.stringify(room)), 'OPT03');
    expect(migrated).not.toBeNull();
    const b = migrated!.shelter.buildings.find((x) => x.uid === 'b_in_progress');
    expect(b).toBeDefined();
    expect(b?.constructionSec).toBe(12);
    expect(b?.constructionTotalSec).toBe(20);
    expect(b?.builderCaptiveUid).toBe('cap_1');
    expect(b?.linkedPowerUids).toEqual(['b_gen_1']);
    expect(b?.rustedSec).toBe(5);
    expect(b?.frozenSec).toBe(3);
  });

  it('cached primitive geometries are flagged sharedGeo so disposal never breaks cached meshes', () => {
    expect(box(1, 1, 1).userData.sharedGeo).toBe(true);
    expect(cyl(0.2, 0.2, 1, 8).userData.sharedGeo).toBe(true);
    expect(sphere(0.3, 8, 6).userData.sharedGeo).toBe(true);
  });

  it('wall and hostile fish models reuse cached sharedGeo buffers across instances', () => {
    const toonGradient = new THREE.DataTexture(new Uint8Array([92, 165, 224, 255]), 4, 1, THREE.RedFormat);
    const toon = (color: number) => new THREE.MeshToonMaterial({ color, gradientMap: toonGradient });
    const basic = (color: number) => new THREE.MeshBasicMaterial({ color });
    const kit = {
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
    } as unknown as MaterialKit;

    const wallA = createRaftWallModel(kit, 'scrap_seawall', 1);
    const wallB = createRaftWallModel(kit, 'scrap_seawall', 1);
    const geosA: THREE.BufferGeometry[] = [];
    const geosB: THREE.BufferGeometry[] = [];
    wallA.traverse((o) => {
      if (o instanceof THREE.Mesh) geosA.push(o.geometry);
    });
    wallB.traverse((o) => {
      if (o instanceof THREE.Mesh) geosB.push(o.geometry);
    });
    expect(geosA.length).toBeGreaterThan(0);
    expect(geosA.length).toBe(geosB.length);
    for (let i = 0; i < geosA.length; i++) {
      expect(geosA[i]).toBe(geosB[i]);
      expect(geosA[i].userData.sharedGeo).toBe(true);
    }

    const fish = createHostileFishModel(kit, 'chainsaw_sawfish');
    let fishMeshCount = 0;
    fish.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        fishMeshCount += 1;
        expect(o.geometry.userData.sharedGeo).toBe(true);
      }
    });
    expect(fishMeshCount).toBeGreaterThan(0);
  });

  it('FileRoomSaveStore persists asynchronously without losing immediate reads or leaving tmp files', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cww-persist-'));
    try {
      const store = new FileRoomSaveStore(tmpDir);
      const room1 = createNewRoomSaveV2('ASYNC1');
      room1.shelter.totalRaidsCompleted = 1;
      const room2 = createNewRoomSaveV2('ASYNC1');
      room2.shelter.totalRaidsCompleted = 7;

      store.saveRoom(room1);
      store.saveRoom(room2);
      // Immediate read before flush must already see the latest coalesced payload.
      expect(store.loadRoom('ASYNC1')?.shelter.totalRaidsCompleted).toBe(7);

      await store.flush();
      const files = fs.readdirSync(tmpDir);
      expect(files).toContain('ASYNC1.json');
      expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);

      // Fresh store instance reads the flushed state from disk.
      const store2 = new FileRoomSaveStore(tmpDir);
      expect(store2.loadRoom('ASYNC1')?.shelter.totalRaidsCompleted).toBe(7);
      store2.deleteRoom('ASYNC1');
      expect(store2.loadRoom('ASYNC1')).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('AuthoritativeServerCore evicts idle offline rooms and reloads them seamlessly on reconnect', () => {
    let now = 1_700_000_000_000;
    const store = new MemorySaveStore();
    const core = new AuthoritativeServerCore({
      store,
      nowMsFn: () => now,
      idleRoomTtlMs: 30_000
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'evict-token-1',
      playerName: '离线回收测试',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const roomCode = core.getSession(pid)!.roomCode;
    core.getRoomSave(roomCode)!.shelter.totalRaidsCompleted = 4;
    expect(core.loadedRoomCount).toBe(1);

    core.handleDisconnect(pid);
    now += 40_000;
    // Trigger periodic 5s autosave + idle eviction pass.
    for (let i = 0; i < 105; i++) core.stepTick(0.05);
    expect(core.loadedRoomCount).toBe(0);

    // Reconnecting loads the persisted room back into memory with progress intact.
    const pid2 = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'evict-token-1',
      playerName: '离线回收测试',
      avatar: 'orange_diver',
      roomCode
    })!;
    expect(pid2).toBeTruthy();
    expect(core.loadedRoomCount).toBe(1);
    expect(core.getRoomSave(roomCode)?.shelter.totalRaidsCompleted).toBe(4);
  });

  it('all WebP art icon URLs referenced by comicIcons exist in public/', () => {
    const urls = new Set<string>([
      HERO_SCENE_URL,
      TUB_BOAT_ICON_URL,
      HOOK_SLING_ICON_URL,
      ...Object.values(RAFT_TILE_ICON_URLS),
      ...Object.values(AVATAR_PORTRAIT_URLS),
      ...Object.values(WEAPON_ICON_URLS)
    ]);
    for (const id of [
      'driftwood',
      'polymer_scrap',
      'scrap_alloy',
      'copper_coil',
      'titanium_frame',
      'blueprint_chip',
      'treasure_cask',
      'abyssal_core'
    ] as const) {
      const m = renderItemIconHtml(id).match(/src="([^"]+)"/);
      if (m) urls.add(m[1]);
    }
    for (const kind of [
      'water_purifier',
      'sea_purifier',
      'eel_generator',
      'crop_planter',
      'salt_rack',
      'storage_chest',
      'gear_bench',
      'respawn_beacon',
      'defense_turret'
    ] as const) {
      for (const lv of [1, 2, 3] as const) {
        const m = renderBuildingIconHtml(kind, lv).match(/src="([^"]+)"/);
        if (m) urls.add(m[1]);
      }
    }
    for (const rel of urls) {
      const diskPath = path.resolve(process.cwd(), 'public', rel.replace(/^\.\//, ''));
      expect(fs.existsSync(diskPath), `missing art asset: ${diskPath}`).toBe(true);
    }
  });
});
