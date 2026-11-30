import { describe, expect, it } from 'vitest';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { POWER_CONFIG } from '../src/shared/config/power.ts';
import { STORM_CONFIG } from '../src/shared/config/threatsAndWeather.ts';
import { PROTOCOL_VERSION } from '../src/shared/protocol/messages.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { createInitialShelterState, createDefaultPlayerProfile } from '../src/shared/save/saveMigration.ts';
import { stepLightning } from '../src/shared/sim/powerSystem.ts';
import {
  createSeaRaidRuntime,
  spawnPlayerInRaid,
  stepSeaRaidTick
} from '../src/shared/sim/seaRaidSim.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import type { PlacedBuilding, PlayerSimState, ShelterState } from '../src/shared/types.ts';

function addBuilding(
  shelter: ShelterState,
  kind: 'lightning_rod' | 'water_purifier',
  gx: number,
  gz: number,
  level: 1 | 2 | 3 = 1
): PlacedBuilding {
  const spec = BUILDINGS[kind].levels[level];
  const b: PlacedBuilding = {
    uid: `b_${kind}`,
    kind,
    gx,
    gz,
    level,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: spec.maxHp,
    maxHp: spec.maxHp
  };
  shelter.buildings.push(b);
  return b;
}

function makePlayer(id: string): PlayerSimState {
  const profile = createDefaultPlayerProfile(id, id, id, 'orange_diver');
  return {
    playerId: id,
    teamId: 'T1',
    name: id,
    avatar: 'orange_diver',
    alive: true,
    extracted: false,
    inWater: false,
    aboardBoat: true,
    boatX: 0,
    boatZ: 0,
    boatFacing: 0,
    boatHp: 100,
    boatMaxHp: 100,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    facingAngle: 0,
    vitals: profile.vitals,
    gear: profile.gear,
    inventory: profile.inventory,
    hook: {
      active: false,
      returning: false,
      x: 0,
      y: 0,
      z: 0,
      targetX: 0,
      targetY: 0,
      targetZ: 0,
      speed: 0,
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

describe('Module 4 · copper lightning rod', () => {
  it('turns a storm bolt into battery charge when a rod is standing', () => {
    const shelter = createInitialShelterState('WX001');
    shelter.buildings = [];
    const rod = addBuilding(shelter, 'lightning_rod', 0, 0, 1);
    shelter.power.charge = 10;
    shelter.power.nextLightningSec = 0.01;
    shelter.weatherPhase = 'STORM_ACTIVE';
    stepLightning(shelter, 'STORM_ACTIVE', 0.1);
    expect(shelter.power.charge).toBeCloseTo(
      Math.min(100, 10 + POWER_CONFIG.lightningChargeByRodLevel[1]),
      5
    );
    expect(rod.hp).toBeLessThan(rod.maxHp);
    expect(shelter.power.lightningSeq).toBe(1);
    expect(shelter.power.lightningTargetUid).toBe(rod.uid);
    expect(shelter.defense.events.some((e) => e.text.includes('避雷针'))).toBe(true);
  });

  it('scorches a random facility when the raft has no rod', () => {
    const shelter = createInitialShelterState('WX002');
    shelter.buildings = [];
    const purifier = addBuilding(shelter, 'water_purifier', 0, 0);
    shelter.power.nextLightningSec = 0.01;
    const hpBefore = purifier.hp;
    stepLightning(shelter, 'STORM_ACTIVE', 0.1);
    expect(purifier.hp).toBe(hpBefore - POWER_CONFIG.lightningNoRodDamage);
    expect(shelter.power.lightningSeq).toBe(1);
    expect(shelter.power.charge).toBe(0);
    expect(shelter.defense.events.some((e) => e.text.includes('没有避雷针'))).toBe(true);
  });

  it('does not strike outside STORM_ACTIVE', () => {
    const shelter = createInitialShelterState('WX003');
    shelter.buildings = [];
    addBuilding(shelter, 'lightning_rod', 0, 0);
    shelter.power.nextLightningSec = 0.01;
    stepLightning(shelter, 'CLEAR', 0.5);
    expect(shelter.power.lightningSeq).toBe(0);
    expect(shelter.power.nextLightningSec).toBe(POWER_CONFIG.lightningIntervalSec);
  });
});

describe('Module 4 · trash tide and fog', () => {
  function makeRaid() {
    const player = makePlayer('wx');
    const runtime = createSeaRaidRuntime({
      raidId: 'raid_weather',
      seed: 4242,
      teamIds: ['T1'],
      teamNames: { T1: '气象队' }
    });
    runtime.snapshot.pirates.length = 0;
    runtime.snapshot.sharks.length = 0;
    spawnPlayerInRaid(runtime, player);
    player.spawnProtectionSec = 0;
    return runtime;
  }

  it('activates trash tide and fog as the storm warning rolls in', () => {
    const runtime = makeRaid();
    runtime.snapshot.timeRemainingSec = STORM_CONFIG.raidWarningTriggerRemainingSec - 1;
    stepSeaRaidTick(runtime, 0.05, () => undefined);
    expect(runtime.snapshot.weatherPhase).toBe('STORM_WARNING');
    expect(runtime.snapshot.trashTide).toBe(true);
    expect(runtime.snapshot.trashTideSec).toBeGreaterThan(0);
    expect(runtime.snapshot.fogIntensity).toBeCloseTo(0.55, 5);
  });

  it('thickens fog during the active storm', () => {
    const runtime = makeRaid();
    runtime.snapshot.timeRemainingSec =
      STORM_CONFIG.raidWarningTriggerRemainingSec - STORM_CONFIG.warningDurationSec - 1;
    stepSeaRaidTick(runtime, 0.05, () => undefined);
    expect(runtime.snapshot.weatherPhase).toBe('STORM_ACTIVE');
    expect(runtime.snapshot.fogIntensity).toBeCloseTo(0.85, 5);
    expect(runtime.snapshot.trashTide).toBe(true);
  });
});

describe('Module 4 · wok radar server flag', () => {
  it('marks the raid radar as owned when the shelter has a working wok radar', () => {
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: () => undefined,
      nowMsFn: () => 1_700_000_000_000
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'radar-token',
      playerName: '雷达测试员',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const session = core.getSession(pid)!;
    const room = core.getRoomSave(session.roomCode)!;
    room.shelter.buildings.push({
      uid: 'b_wok_radar',
      kind: 'wok_radar',
      gx: 0,
      gz: 0,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: 130,
      maxHp: 130
    });
    core.handleRawPacket(pid, {
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'START_RAID',
      withBots: false
    });
    const raid = core.getActiveRaid(core.getSession(pid)!.activeRaidId!)!;
    expect(raid.snapshot.radarOwned).toBe(true);
  });
});

