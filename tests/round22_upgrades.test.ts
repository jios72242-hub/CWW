import { describe, expect, it } from 'vitest';
import { computeAdjacency } from '../src/shared/config/adjacency.ts';
import { BUILDINGS, RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import { boatTierConfig, GEAR_CONFIG, TIME_CONFIG } from '../src/shared/config/timeAndSurvival.ts';
import { parseClientMessage, PROTOCOL_VERSION } from '../src/shared/protocol/messages.ts';
import {
  createInitialShelterState,
  createNewRoomSaveV2,
  migrateSaveData
} from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { openSealedCrate } from '../src/shared/sim/crateSystem.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import {
  assignCaptive,
  assignCaptiveToAutoHarvest,
  assignCaptiveToMaintenance,
  stepCaptives,
  stepLightning
} from '../src/shared/sim/powerSystem.ts';
import {
  activateBoatSonar,
  activateBoatTurboBoost,
  addRaidPing,
  createSeaRaidRuntime,
  firePlayerHook,
  spawnPlayerInRaid,
  stepSeaRaidTick
} from '../src/shared/sim/seaRaidSim.ts';
import { stepShelterDefense } from '../src/shared/sim/shelterDefense.ts';
import {
  relocateBuilding,
  stepShelterTick,
  upgradeGearAtBench
} from '../src/shared/sim/shelterSim.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import type { ServerMessage } from '../src/shared/protocol/messages.ts';
import type { ClientInputState, PlayerSimState, ShelterState } from '../src/shared/types.ts';

/** Steps the sim until every stone that is already in the air has landed and settled its damage. */
function stepUntilStonesLand(sh: ShelterState, dt = 0.05): void {
  const pending = new Set(
    sh.defense.shots.filter((s) => s.pendingDamage !== undefined && !s.landed).map((s) => s.id)
  );
  for (let i = 0; i < 40 && pending.size > 0; i++) {
    stepShelterDefense(sh, dt);
    for (const id of pending) {
      const shot = sh.defense.shots.find((s) => s.id === id);
      if (!shot || shot.landed) pending.delete(id);
    }
  }
  if (pending.size > 0) throw new Error('a thrown stone never landed');
}
function makeSimPlayer(id = 'p1', boatLevel: 1 | 2 | 3 = 1): PlayerSimState {
  return {
    playerId: id,
    teamId: 'T1',
    name: 'Tester',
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
      boatLevel,
      durability: 100,
      maxDurability: 100
    },
    inventory: {
      maxSlots: GEAR_CONFIG.backpackSlots,
      maxWeightKg: GEAR_CONFIG.backpackMaxWeightKg,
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
}

const IDLE_INPUT: ClientInputState = {
  seq: 1,
  moveX: 0,
  moveZ: 0,
  diveDelta: 0,
  sprint: false,
  extractHold: false
};

describe('Round 22 upgrades · Boat tiers, POIs, Bounties, Relocation, Automation & Audio/Net', () => {
  it('upgrades boat Lv2/Lv3, scales hull/weight/speed and triggers turbo boost & sonar pulse', () => {
    const shelter = createInitialShelterState('BOAT01');
    shelter.storage = [
      { itemId: 'driftwood', qty: 10 },
      { itemId: 'polymer_scrap', qty: 10 },
      { itemId: 'scrap_alloy', qty: 10 },
      { itemId: 'titanium_frame', qty: 10 },
      { itemId: 'copper_coil', qty: 10 },
      { itemId: 'blueprint_chip', qty: 5 }
    ];
    const p1 = makeSimPlayer('p1', 1);
    expect(upgradeGearAtBench(shelter, p1.gear, p1.vitals, 'boat:2').ok).toBe(true);
    expect(p1.gear.boatLevel).toBe(2);
    expect(upgradeGearAtBench(shelter, p1.gear, p1.vitals, 'boat:3').ok).toBe(true);
    expect(p1.gear.boatLevel).toBe(3);

    const rt = createSeaRaidRuntime({
      raidId: 'r_boat',
      seed: 42,
      teamIds: ['T1'],
      teamNames: { T1: '先锋号' },
      teaching: false
    });
    const lv1 = makeSimPlayer('lv1', 1);
    const lv3 = makeSimPlayer('lv3', 3);
    rt.snapshot.players.push(lv1, lv3);
    spawnPlayerInRaid(rt, lv1);
    spawnPlayerInRaid(rt, lv3);

    expect(lv1.boatMaxHp).toBe(boatTierConfig(1).maxHullHp);
    expect(lv3.boatMaxHp).toBe(boatTierConfig(3).maxHullHp);
    expect(lv3.inventory.maxWeightKg).toBe(
      GEAR_CONFIG.backpackMaxWeightKg + boatTierConfig(3).loadBonusKg
    );

    const boostRes = activateBoatTurboBoost(rt, lv3);
    expect(boostRes.ok).toBe(true);
    expect((lv3.boatBoostSec ?? 0) > 0).toBe(true);

    stepSeaRaidTick(rt, 0.25, (pid) =>
      pid === 'lv1' || pid === 'lv3'
        ? { ...IDLE_INPUT, moveZ: -1 }
        : IDLE_INPUT
    );
    expect(Math.hypot(lv3.vx, lv3.vz)).toBeGreaterThan(Math.hypot(lv1.vx, lv1.vz) * 1.4);

    // Put a rare underwater loot node near lv3 and run sonar
    rt.snapshot.lootNodes.push({
      uid: 'sonar_test_node',
      itemId: 'abyssal_core',
      qty: 1,
      x: lv3.x + 15,
      y: -15,
      z: lv3.z,
      band: 3,
      rarity: 'epic',
      collected: false
    });
    const sonarRes = activateBoatSonar(rt, lv3);
    expect(sonarRes.ok).toBe(true);
    expect(sonarRes.detectedCount).toBeGreaterThanOrEqual(1);
    expect((lv3.sonarPulseSec ?? 0) > 0).toBe(true);
  });

  it('spawns POIs and bounties in non-teaching raids only, channels POIs and pays out on extraction', () => {
    const teachRt = createSeaRaidRuntime({
      raidId: 'r_teach',
      seed: 9,
      teamIds: ['T1'],
      teamNames: { T1: '教学号' },
      teaching: true
    });
    expect(teachRt.snapshot.pois?.length ?? 0).toBe(0);
    expect(teachRt.snapshot.bounties?.length ?? 0).toBe(0);

    const rt = createSeaRaidRuntime({
      raidId: 'r_poi',
      seed: 101,
      teamIds: ['T1'],
      teamNames: { T1: '破浪号' },
      teaching: false
    });
    expect(rt.snapshot.pois?.length).toBe(3);
    expect(rt.snapshot.bounties?.length).toBe(2);

    const p = makeSimPlayer('p1', 2);
    rt.snapshot.players.push(p);
    spawnPlayerInRaid(rt, p);

    const poi = rt.snapshot.pois![0];
    p.x = poi.x;
    p.z = poi.z;
    p.boatX = poi.x;
    p.boatZ = poi.z;

    const beforeNodes = rt.snapshot.lootNodes.length;
    for (let i = 0; i < 120; i++) {
      stepSeaRaidTick(rt, 0.05, () => IDLE_INPUT);
      if (poi.looted) break;
    }
    expect(poi.looted).toBe(true);
    expect(rt.snapshot.lootNodes.length).toBeGreaterThan(beforeNodes);

    // Verify authoritative extraction delivers completed bounty rewards to shelter storage
    const sent: Array<{ pid: string; msg: ServerMessage }> = [];
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: (pid, msg) => sent.push({ pid, msg }),
      nowMsFn: () => 1_700_000_000_000
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'tok-bounty',
      playerName: '悬赏船长',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const session = core.getSession(pid)!;
    const roomSave = core.getRoomSave(session.roomCode)!;
    roomSave.shelter.tutorial.completed = true;
    roomSave.shelter.tutorial.step = 'COMPLETE';
    core.handleRawPacket(pid, {
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'START_RAID',
      withBots: false
    });
    const activeRaid = core.getActiveRaid(session.activeRaidId!)!;
    const bounties = activeRaid.snapshot.bounties!;
    expect(bounties.length).toBe(2);
    // Complete first bounty explicitly and extract from beacon
    const b0 = bounties[0];
    b0.progress = b0.target;
    b0.completed = true;
    const beforeQty = countItemInStacks(roomSave.shelter.storage, b0.rewardItemId);
    const beacon = activeRaid.snapshot.beacons[0];
    const simMe = activeRaid.snapshot.players.find((pl) => pl.playerId === session.playerId)!;
    simMe.x = beacon.x;
    simMe.z = beacon.z;
    simMe.boatX = beacon.x;
    simMe.boatZ = beacon.z;
    core.handleRawPacket(pid, {
      type: 'INPUT_FRAME',
      protocolVersion: PROTOCOL_VERSION,
      input: { ...IDLE_INPUT, extractHold: true }
    });
    core.stepTick(0.05);
    const afterQty = countItemInStacks(roomSave.shelter.storage, b0.rewardItemId);
    expect(afterQty).toBeGreaterThanOrEqual(beforeQty + b0.rewardQty);
    const raidResult = sent.find((s) => s.msg.type === 'RAID_RESULT')?.msg as
      | Extract<ServerMessage, { type: 'RAID_RESULT' }>
      | undefined;
    expect(raidResult?.summary.bountyRewards?.length).toBe(1);
  });

  it('relocates 1x1 and 2x2 buildings cleanly for free while respecting collisions and edges', () => {
    const shelter = createInitialShelterState('RELOC01', false);
    // Add 2x2 camp_core at (-1, -1) -> occupies (-1,-1),(0,-1),(-1,0),(0,0)
    shelter.buildings.push({
      uid: 'b_camp',
      kind: 'camp_core',
      gx: -1,
      gz: -1,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: 320,
      maxHp: 320
    });
    // Add a 1x1 purifier at (1, 1) with links and stored water
    shelter.buildings.push({
      uid: 'b_pur',
      kind: 'water_purifier',
      gx: 1,
      gz: 1,
      level: 2,
      rotation: 0,
      progressSec: 5,
      readyQty: 2,
      hp: 150,
      maxHp: 170,
      runState: 'RUNNING'
    });
    // Add fishing net (requiresEdgeWater) at (-2, 1)
    shelter.buildings.push({
      uid: 'b_net',
      kind: 'fishing_net',
      gx: -2,
      gz: 1,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: 100,
      maxHp: 100
    });
    shelter.links = [{ id: 'l_1', kind: 'power', fromUid: 'b_camp', toUid: 'b_pur' }];

    // Reject moving fishing net to an interior tile (0, 1) — wait (0,1) is edge of -2..1! Let's ensure (-1,0) is interior
    // Wait: -2..1 has gz=1 as south edge; interior tiles are (-1,0), (0,0), (-1,-1), (0,-1).
    // Let's relocate purifier to (-2, -2) (edge tile) and check preservation:
    const movePur = relocateBuilding(shelter, 'b_pur', -2, -2);
    expect(movePur.ok).toBe(true);
    expect(shelter.buildings.find((b) => b.uid === 'b_pur')?.gx).toBe(-2);
    expect(shelter.buildings.find((b) => b.uid === 'b_pur')?.readyQty).toBe(2);
    expect(shelter.links?.length).toBe(1);

    // Reject relocating 2x2 camp_core off the 4x4 deck (gx: 1, gz: 1 needs x=1..2)
    expect(relocateBuilding(shelter, 'b_camp', 1, 1).ok).toBe(false);
    // Reject relocating onto a tile where a player stands
    const playerAt = [{ x: -2 * RAFT_GRID_CONFIG.tileSizeMeters, z: -1 * RAFT_GRID_CONFIG.tileSizeMeters }];
    expect(relocateBuilding(shelter, 'b_pur', -2, -1, playerAt).ok).toBe(false);
  });

  it('supports captive auto_harvest, maintenance fire/repair, turret_gunner DPS & technology crate boost', () => {
    const shelter = createInitialShelterState('CAP01', false);
    shelter.tutorial.completed = true;
    shelter.buildings.push(
      {
        uid: 'b_crop',
        kind: 'crop_planter',
        gx: 0,
        gz: 0,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 3,
        hp: 110,
        maxHp: 110
      },
      {
        uid: 'b_tur',
        kind: 'defense_turret',
        gx: -2,
        gz: -2,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 0,
        hp: 80,
        maxHp: 150
      }
    );
    shelter.power.fires.push({ uid: 'b_tur', ageSec: 2 });
    shelter.captives = [
      {
        uid: 'cap_harv',
        name: '巡收甲',
        tier: 1,
        morale: 80,
        hunger: 10,
        stamina: 90,
        intelligence: 70,
        specialty: 'construction',
        health: 100,
        disease: null,
        assignmentUid: null,
        workKind: null,
        capturedAtSec: 0
      },
      {
        uid: 'cap_maint',
        name: '损管乙',
        tier: 1,
        morale: 80,
        hunger: 10,
        stamina: 90,
        intelligence: 70,
        specialty: 'construction',
        health: 100,
        disease: null,
        assignmentUid: null,
        workKind: null,
        capturedAtSec: 0
      },
      {
        uid: 'cap_gun',
        name: '炮手丙',
        tier: 2,
        morale: 80,
        hunger: 10,
        stamina: 90,
        intelligence: 70,
        specialty: 'defense',
        health: 100,
        disease: null,
        assignmentUid: null,
        workKind: null,
        capturedAtSec: 0
      }
    ];

    expect(assignCaptiveToAutoHarvest(shelter, 'cap_harv').ok).toBe(true);
    expect(assignCaptiveToMaintenance(shelter, 'cap_maint').ok).toBe(true);
    const gunRes = assignCaptive(shelter, 'cap_gun', 'b_tur');
    expect(gunRes.ok).toBe(true);
    expect(gunRes.workKind).toBe('turret_gunner');

    const beforeGreens = countItemInStacks(shelter.storage, 'sea_greens');
    const adj = computeAdjacency(shelter.buildings);
    // Run captives 15s: auto_harvest collects 3 sea_greens, maintenance extinguishes fire + heals turret
    for (let i = 0; i < 30; i++) {
      stepCaptives(shelter, 0.5, adj);
    }
    expect(countItemInStacks(shelter.storage, 'sea_greens')).toBe(beforeGreens + 3);
    expect(shelter.power.fires.length).toBe(0);
    expect(shelter.buildings.find((b) => b.uid === 'b_tur')!.hp).toBeGreaterThan(80);

    // Turret gunner boosts damage above unmanned baseline
    shelter.defense.phase = 'WAVE';
    shelter.defense.fish.push({
      uid: 'f_test',
      kind: 'darter',
      x: -2 * RAFT_GRID_CONFIG.tileSizeMeters + 3,
      y: 0,
      z: -2 * RAFT_GRID_CONFIG.tileSizeMeters,
      angle: 0,
      hp: 200,
      maxHp: 200,
      speed: 0,
      targetGx: -2,
      targetGz: -2,
      biteCooldownSec: 10,
      biteFlashSec: 0,
      collisionRadius: 0.6,
      attackKind: 'bite',
      attackAnimSec: 0,
      scale: 1
    });
    const turret = shelter.buildings.find((b) => b.uid === 'b_tur')!;
    turret.progressSec = 5;
    stepShelterDefense(shelter, 0.05);
    expect(shelter.defense.shots.length).toBeGreaterThanOrEqual(1);
    // The gunner's stone is still in the air: the bonus only shows up once it lands.
    expect(shelter.defense.fish[0].hp).toBe(200);
    stepUntilStonesLand(shelter);
    const dmgWithGunner = 200 - shelter.defense.fish[0].hp;
    expect(dmgWithGunner).toBeGreaterThan(10); // base Lv1 turret is 10

    // Tech captive grants crate bonus
    shelter.storage.push({ itemId: 'sealed_crate', qty: 1 });
    shelter.captives.push({
      uid: 'cap_tech',
      name: '科技丁',
      tier: 2,
      morale: 90,
      hunger: 10,
      stamina: 90,
      intelligence: 90,
      specialty: 'technology',
      health: 100,
      disease: null,
      assignmentUid: null,
      workKind: null,
      capturedAtSec: 0
    });
    const crateRes = openSealedCrate(shelter, makeSimPlayer().vitals, () => 0.65); // between 0.6 and 0.7 -> rare thanks to tech assist!
    expect(crateRes.ok).toBe(true);
    expect(crateRes.techAssisted).toBe(true);
    expect(crateRes.kind).toBe('rare');
  });

  it('triggers the 3 new adjacency combos including lightning salt burst', () => {
    const shelter = createInitialShelterState('ADJ22', false);
    shelter.buildings.push(
      {
        uid: 'b_dorm',
        kind: 'dormitory',
        gx: 0,
        gz: 0,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 0,
        hp: 220,
        maxHp: 220
      },
      {
        uid: 'b_toilet',
        kind: 'golden_toilet',
        gx: 1,
        gz: 0,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 0,
        hp: 100,
        maxHp: 100
      },
      {
        uid: 'b_mega',
        kind: 'megaphone',
        gx: -1,
        gz: 1,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 0,
        hp: 100,
        maxHp: 100
      },
      {
        uid: 'b_crop',
        kind: 'crop_planter',
        gx: 0,
        gz: 1,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 0,
        hp: 110,
        maxHp: 110
      },
      {
        uid: 'b_rod',
        kind: 'lightning_rod',
        gx: -2,
        gz: 0,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 0,
        hp: 140,
        maxHp: 140
      },
      {
        uid: 'b_salt',
        kind: 'salt_rack',
        gx: -1,
        gz: 0,
        level: 1,
        rotation: 0,
        progressSec: 0,
        readyQty: 0,
        hp: 110,
        maxHp: 110
      }
    );

    const adj = computeAdjacency(shelter.buildings);
    expect(adj.hasLuxurySuite).toBe(true);
    expect(adj.cropGrowthMult.get('b_crop')).toBeGreaterThan(1.3);
    expect(adj.saltSpeedMult.get('b_salt')).toBeGreaterThan(1.3);

    // Storm lightning hits the rod -> adjacent salt rack immediately gains +3 readyQty
    shelter.power.nextLightningSec = 0.01;
    stepLightning(shelter, 'STORM_ACTIVE', 0.05);
    expect(shelter.buildings.find((b) => b.uid === 'b_salt')!.readyQty).toBe(3);
  });

  it('validates new protocol messages, ping TTL expiry, and save migration', () => {
    expect(
      parseClientMessage({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'RELOCATE',
        gx: 1,
        gz: -1,
        uid: 'b_1'
      }).ok
    ).toBe(true);
    expect(
      parseClientMessage({
        type: 'CAPTIVE_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'ASSIGN_AUTO_HARVEST',
        captiveUid: 'cap_1'
      }).ok
    ).toBe(true);
    expect(
      parseClientMessage({
        type: 'RAID_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'SEND_PING',
        pingKind: 'loot',
        x: 12,
        z: -8
      }).ok
    ).toBe(true);

    const rt = createSeaRaidRuntime({
      raidId: 'r_ping',
      seed: 12,
      teamIds: ['T1'],
      teamNames: { T1: 'Ping' },
      teaching: false
    });
    const p = makeSimPlayer('p1', 1);
    rt.snapshot.players.push(p);
    spawnPlayerInRaid(rt, p);
    const ping = addRaidPing(rt, p, 'danger', 10, 20);
    expect(rt.snapshot.pings?.length).toBe(1);
    expect(ping.ttlSec).toBe(10);
    for (let i = 0; i < 210; i++) stepSeaRaidTick(rt, 0.05, () => IDLE_INPUT);
    expect(rt.snapshot.pings?.length).toBe(0);

    // Save migration preserves boatLevel=3 + scaled maxWeightKg + new CaptiveWorkKinds
    const save = createNewRoomSaveV2('MIG22');
    save.profiles['tok'] = {
      playerId: 'p1',
      authToken: 'tok',
      name: '老船长',
      avatar: 'cyan_ranger',
      gear: {
        hookLevel: 2,
        oxygenLevel: 2,
        weaponLevel: 2,
        securePodSlots: 2,
        boatLevel: 3,
        durability: 100,
        maxDurability: 100
      },
      vitals: {
        hp: 100,
        maxHp: 100,
        hunger: 100,
        maxHunger: 100,
        thirst: 100,
        maxThirst: 100,
        stamina: 100,
        maxStamina: 100,
        oxygen: 145,
        maxOxygen: 145
      },
      inventory: {
        maxSlots: 16,
        maxWeightKg: 28,
        backpack: [],
        securePod: []
      }
    };
    save.shelter.captives.push({
      uid: 'cap_m',
      name: '损管员',
      tier: 1,
      morale: 70,
      hunger: 20,
      assignmentUid: null,
      workKind: 'maintenance',
      capturedAtSec: 0
    });
    const migrated = migrateSaveData(JSON.parse(JSON.stringify(save)), 'MIG22')!;
    expect(migrated.profiles['tok'].gear.boatLevel).toBe(3);
    expect(migrated.profiles['tok'].inventory.maxWeightKg).toBe(
      GEAR_CONFIG.backpackMaxWeightKg + boatTierConfig(3).loadBonusKg
    );
    expect(migrated.shelter.captives[0].workKind).toBe('maintenance');
    expect(TIME_CONFIG.raidDurationSec).toBeGreaterThan(0);
    expect(BUILDINGS.camp_core.kind).toBe('camp_core');
  });
});
