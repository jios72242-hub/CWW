import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BGM_DURATION_SEC, BGM_SECTIONS, BGM_TOTAL_BARS, BGM_BAR_SEC } from '../src/client/audio/bgmPlayer.ts';
import { createShelterBuildingModel } from '../src/client/render/buildingModels.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import { computeAdjacency } from '../src/shared/config/adjacency.ts';
import { BUILDINGS, RAFT_GRID_CONFIG, buildingCenter } from '../src/shared/config/buildings.ts';
import { getBuildingCollisionBox } from '../src/shared/config/buildingCollision.ts';
import { HOSTILE_FISH } from '../src/shared/config/hostileFish.ts';
import { SHELTER_DEFENSE_CONFIG } from '../src/shared/config/shelterDefense.ts';
import { SURVIVAL_CONFIG } from '../src/shared/config/timeAndSurvival.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { generatorOutputs } from '../src/shared/sim/powerSystem.ts';
import {
  canLinkBuildings,
  demolishBuilding,
  getFacilityLinkBonuses,
  isWalkableOnShelterDeck,
  placeBuilding,
  stepShelterTick,
  toggleFacilityLink
} from '../src/shared/sim/shelterSim.ts';
import { stepPlayerVitals } from '../src/shared/sim/survivalSim.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import type { ShelterState } from '../src/shared/types.ts';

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

function readyRichShelter(): ShelterState {
  const sh = createInitialShelterState('WIRE01', false);
  sh.tiles = [];
  for (let gx = -3; gx <= 3; gx++) {
    for (let gz = -3; gz <= 3; gz++) {
      sh.tiles.push({ gx, gz, tier: 2, hp: 200, maxHp: 200 });
    }
  }
  sh.storage.push(
    { itemId: 'driftwood', qty: 60 },
    { itemId: 'polymer_scrap', qty: 60 },
    { itemId: 'scrap_alloy', qty: 60 },
    { itemId: 'copper_coil', qty: 40 },
    { itemId: 'titanium_frame', qty: 20 },
    { itemId: 'blueprint_chip', qty: 10 },
    { itemId: 'raw_fish', qty: 20 }
  );
  return sh;
}

describe('Camp collision symmetry, utility wiring, new facilities, sleep & rebalance', () => {
  it('fixes camp_core 2x2 collision center so all 4 sides have symmetric clearance', () => {
    const sh = readyRichShelter();
    const res = placeBuilding(sh, 'camp_core', -2, -2);
    expect(res.ok).toBe(true);
    const camp = res.building!;
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const c = buildingCenter(camp.gx, camp.gz, 'camp_core', step);
    expect(c.x).toBeCloseTo(-1.5 * step, 4);
    expect(c.z).toBeCloseTo(-1.5 * step, 4);

    const box = getBuildingCollisionBox('camp_core', 1);
    const clearMarginX = box.halfX + 0.42;
    const clearMarginZ = box.halfZ + 0.42;

    // Outside just past the box on all 4 sides must be walkable equally!
    expect(isWalkableOnShelterDeck(sh, c.x - clearMarginX, c.z)).toBe(true);
    expect(isWalkableOnShelterDeck(sh, c.x + clearMarginX, c.z)).toBe(true);
    expect(isWalkableOnShelterDeck(sh, c.x, c.z - clearMarginZ)).toBe(true);
    expect(isWalkableOnShelterDeck(sh, c.x, c.z + clearMarginZ)).toBe(true);

    // Inside the real center and corners must be blocked equally!
    expect(isWalkableOnShelterDeck(sh, c.x, c.z)).toBe(false);
    expect(isWalkableOnShelterDeck(sh, c.x - (box.halfX - 0.1), c.z)).toBe(false);
    expect(isWalkableOnShelterDeck(sh, c.x + (box.halfX - 0.1), c.z)).toBe(false);
  });

  it('supports eel_generator, sea_purifier, power/water wiring bonuses, and link cleanup on demolish', () => {
    const sh = readyRichShelter();
    const eel = placeBuilding(sh, 'eel_generator', 0, 0);
    const sea = placeBuilding(sh, 'sea_purifier', 1, 0);
    const crop = placeBuilding(sh, 'crop_planter', 2, 0);
    expect(eel.ok && sea.ok && crop.ok).toBe(true);

    // Eel generator supplies passive power without assigning captives
    const outs = generatorOutputs(sh, computeAdjacency(sh.buildings));
    expect(outs.get(eel.building!.uid)).toBeGreaterThan(2.5);

    // Power wiring: eel_generator -> sea_purifier (+45% speed boost)
    const canPwr = canLinkBuildings(sh, eel.building!.uid, sea.building!.uid);
    expect(canPwr).toMatchObject({
      ok: true,
      kind: 'power',
      fromUid: eel.building!.uid,
      toUid: sea.building!.uid
    });
    expect(toggleFacilityLink(sh, eel.building!.uid, sea.building!.uid)).toMatchObject({
      ok: true,
      action: 'connected',
      kind: 'power'
    });

    // Water wiring: sea_purifier -> crop_planter (+30% speed boost)
    expect(toggleFacilityLink(sh, sea.building!.uid, crop.building!.uid, 'water')).toMatchObject({
      ok: true,
      action: 'connected',
      kind: 'water'
    });
    expect(getFacilityLinkBonuses(sh, sea.building!.uid).powered).toBe(true);
    expect(getFacilityLinkBonuses(sh, crop.building!.uid).watered).toBe(true);

    // Verify wired production runs faster than unwired baseline
    const unlinkedSh = readyRichShelter();
    const seaBare = placeBuilding(unlinkedSh, 'sea_purifier', 1, 0).building!;
    stepShelterTick(sh, 10);
    stepShelterTick(unlinkedSh, 10);
    expect(sea.building!.progressSec).toBeGreaterThan(seaBare.progressSec * 1.35);

    // Toggling existing link disconnects cleanly
    expect(toggleFacilityLink(sh, eel.building!.uid, sea.building!.uid)).toMatchObject({
      ok: true,
      action: 'disconnected',
      kind: 'power'
    });
    expect(getFacilityLinkBonuses(sh, sea.building!.uid).powered).toBe(false);

    // Demolishing a facility prunes attached links
    expect(demolishBuilding(sh, sea.building!.uid).ok).toBe(true);
    expect(sh.links?.length ?? 0).toBe(0);
  });

  it('builds cel-shaded 3D models for eel_generator and sea_purifier (Lv 1-3)', () => {
    const kit = makeStubKit();
    try {
      for (const kind of ['eel_generator', 'sea_purifier'] as const) {
        for (const lv of [1, 2, 3] as const) {
          const m = createShelterBuildingModel(kit, kind, lv);
          m.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(m);
          expect(box.getSize(new THREE.Vector3()).y).toBeGreaterThan(1.4);
          expect(m.getObjectByName('pulse')).toBeDefined();
          if (kind === 'eel_generator') {
            expect(m.getObjectByName('arc')).toBeDefined();
          } else {
            expect(m.getObjectByName('spinner')).toBeDefined();
          }
        }
      }
    } finally {
      kit.dispose();
    }
  });

  it('drains stamina slowly at sea and restores rapidly when sleeping inside camp_core', () => {
    const vitals = {
      hp: 65,
      maxHp: 100,
      hunger: 80,
      maxHunger: 100,
      thirst: 80,
      maxThirst: 100,
      stamina: 100,
      maxStamina: 100,
      oxygen: 100,
      maxOxygen: 100
    };
    const gear = {
      hookLevel: 1 as const,
      oxygenLevel: 1 as const,
      weaponLevel: 1 as const,
      securePodSlots: 1 as const,
      durability: 100,
      maxDurability: 100
    };

    // 1. Sailing/diving at sea drains stamina gradually without killing at 0
    for (let i = 0; i < 60; i++) {
      stepPlayerVitals(vitals, gear, 0.5, {
        inRaid: true,
        submergedDepthMeters: 0,
        wantsSprint: false,
        isMoving: true
      });
    }
    expect(vitals.stamina).toBeLessThan(95);
    expect(vitals.stamina).toBeGreaterThan(SURVIVAL_CONFIG.lowStaminaThreshold);

    // Server SLEEP_CAMP & WAKE_CAMP + stamina recovery
    const notices: string[] = [];
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: (_pid: string, msg: ServerMessage) => {
        if (msg.type === 'EVENT_NOTICE') notices.push(msg.text);
      }
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'tok_sleep',
      playerName: '休整测试',
      avatar: 'orange_diver'
    })!;
    expect(pid).toBeTruthy();

    // Build camp_core at (-2, -2) using starter resources, move player near its center
    core.handleRawPacket(pid, {
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'PLACE',
      kind: 'camp_core',
      gx: -2,
      gz: -2
    });
    const playerSess = core.getSession(pid)!;
    const roomSave = core.getRoomSave(playerSess.roomCode)!;
    const campBuilding = roomSave.shelter.buildings.find((b) => b.kind === 'camp_core')!;
    expect(campBuilding).toBeDefined();
    // Finish the initial construction timer so SLEEP_CAMP recognizes the built cabin
    campBuilding.constructionSec = 0;
    playerSess.profile.vitals.stamina = 20;
    playerSess.profile.vitals.hp = 60;
    playerSess.shelterPos.x = -2.0;
    playerSess.shelterPos.z = -2.0;

    core.handleRawPacket(pid, {
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'SLEEP_CAMP',
      gx: 0,
      gz: 0
    });
    expect(playerSess.sleepingInCamp).toBe(true);

    for (let i = 0; i < 40; i++) core.stepTick(0.05); // 2 seconds sleeping (+44 stamina, +12 hp)
    expect(playerSess.profile.vitals.stamina).toBeGreaterThan(60);
    expect(playerSess.profile.vitals.hp).toBeGreaterThan(70);
    expect(notices.some((n) => n.includes('休息'))).toBe(true);

    // Moving wakes up the survivor immediately
    core.handleRawPacket(pid, {
      type: 'INPUT_FRAME',
      protocolVersion: PROTOCOL_VERSION,
      input: { seq: 10, moveX: 1, moveZ: 0, diveDelta: 0, sprint: false, extractHold: false }
    });
    core.stepTick(0.05);
    expect(playerSess.sleepingInCamp).toBe(false);
  });

  it('rebalances fish waves lower and configures a seamless 3-minute (180s) BGM loop', () => {
    expect(SHELTER_DEFENSE_CONFIG.maxFishAlive).toBeLessThanOrEqual(16);
    expect(SHELTER_DEFENSE_CONFIG.fishBiteIntervalSec).toBeGreaterThanOrEqual(1.6);
    expect(HOSTILE_FISH.acid_archerfish.cooldownSec).toBeGreaterThanOrEqual(3.8);
    expect(HOSTILE_FISH.frost_hail_whale.damage).toBeLessThanOrEqual(25);

    expect(BGM_DURATION_SEC).toBe(180);
    expect(BGM_TOTAL_BARS * BGM_BAR_SEC).toBe(180);
    expect(BGM_SECTIONS[0].startBar).toBe(0);
    expect(BGM_SECTIONS[BGM_SECTIONS.length - 1].endBar).toBe(BGM_TOTAL_BARS);
    expect(BUILDINGS.eel_generator.name).toBe('电鳗发电机');
    expect(BUILDINGS.sea_purifier.name).toBe('海水净化器');
  });
});
