import { describe, expect, it } from 'vitest';
import { GEAR_CONFIG } from '../src/shared/config/timeAndSurvival.ts';
import { parseClientMessage, PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import { buildRaidReport } from '../src/shared/sim/raidReport.ts';
import {
  createSeaRaidRuntime,
  emergencyEvacuate,
  pickupNearbyInRaid,
  requestEmergencyEvac,
  spawnPlayerInRaid,
  stepSeaRaidTick,
  type RaidCompletionEvent,
  type RaidNotice
} from '../src/shared/sim/seaRaidSim.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import type { ClientInputState, PirateState, PlayerSimState } from '../src/shared/types.ts';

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

describe('P0 · 紧急撤离止损出口 + 本次战报', () => {
  it('grades a raid from net value, kills and salvage', () => {
    const rich = buildRaidReport({
      outcome: 'EXTRACTED',
      bankedValue: 800,
      lostValue: 0,
      piratesKilled: 3,
      sharksKilled: 1,
      salvageQty: 14,
      bountyCount: 2,
      durationSec: 120
    });
    expect(rich.netValue).toBe(800);
    expect(rich.rating).toBe('S');
    expect(rich.highlights.join(' ')).toContain('击沉 3 艘海盗船');
    expect(rich.highlights.join(' ')).toContain('净收益 +800');

    const empty = buildRaidReport({
      outcome: 'EXTRACTED',
      bankedValue: 0,
      lostValue: 0,
      piratesKilled: 0,
      sharksKilled: 0,
      salvageQty: 0,
      bountyCount: 0,
      durationSec: 60
    });
    expect(empty.rating).toBe('C');
    expect(empty.netValue).toBe(0);
  });

  it('never hands a top grade to a death, a timeout or an emergency evac', () => {
    const base = {
      bankedValue: 900,
      lostValue: 0,
      piratesKilled: 4,
      sharksKilled: 2,
      salvageQty: 20,
      bountyCount: 2,
      durationSec: 90
    };
    expect(buildRaidReport({ ...base, outcome: 'EXTRACTED' }).rating).toBe('S');
    expect(buildRaidReport({ ...base, outcome: 'EXTRACTED', emergency: true }).rating).toBe('B');
    expect(buildRaidReport({ ...base, outcome: 'DIED', lostValue: 900 }).rating).toBe('C');
    const dead = buildRaidReport({
      outcome: 'DIED',
      bankedValue: 0,
      lostValue: 900,
      piratesKilled: 0,
      sharksKilled: 0,
      salvageQty: 0,
      bountyCount: 0,
      durationSec: 60
    });
    expect(dead.netValue).toBe(-900);
    expect(dead.rating).toBe('D');
    expect(dead.highlights.join(' ')).toContain('海上阵亡');
  });

  it('dumps the backpack and keeps the secure pod on an emergency evac', () => {
    const rt = createSeaRaidRuntime({
      raidId: 'r_evac',
      seed: 7,
      teamIds: ['T1'],
      teamNames: { T1: '破浪号' },
      teaching: true
    });
    const p = makeSimPlayer('p1');
    spawnPlayerInRaid(rt, p);
    p.inventory.backpack = [{ itemId: 'driftwood', qty: 4 }, { itemId: 'scrap_alloy', qty: 2 }];
    p.inventory.securePod = [{ itemId: 'blueprint_chip', qty: 1 }];
    const notices: RaidNotice[] = [];
    const completions: RaidCompletionEvent[] = [];
    emergencyEvacuate(rt, p, notices, completions);
    expect(p.extracted).toBe(true);
    expect(p.inventory.backpack.length).toBe(0);
    expect(p.inventory.securePod.length).toBe(0);
    expect(completions.length).toBe(1);
    expect(completions[0].outcome).toBe('EXTRACTED');
    expect(completions[0].emergency).toBe(true);
    expect(completions[0].extractedItems.length).toBe(0);
    expect(completions[0].lostItems.find((s) => s.itemId === 'driftwood')?.qty).toBe(4);
    expect(completions[0].securedItems[0].itemId).toBe('blueprint_chip');
    expect(completions[0].totalValue).toBeGreaterThan(0);
    expect(notices.some((n) => n.text.includes('紧急撤离'))).toBe(true);
  });

  it('resolves a requested evac on the next tick and ends the raid', () => {
    const rt = createSeaRaidRuntime({
      raidId: 'r_evac2',
      seed: 11,
      teamIds: ['T1'],
      teamNames: { T1: '破浪号' },
      teaching: true
    });
    const p = makeSimPlayer('p1');
    spawnPlayerInRaid(rt, p);
    p.inventory.backpack = [{ itemId: 'driftwood', qty: 2 }];
    expect(requestEmergencyEvac(rt, p).ok).toBe(true);
    const res = stepSeaRaidTick(rt, 0.05, () => IDLE_INPUT);
    expect(res.completions.length).toBe(1);
    expect(res.completions[0].emergency).toBe(true);
    expect(p.extracted).toBe(true);
    expect(res.finished).toBe(true);
    // A second request after the evac must be rejected instead of double-settling.
    expect(requestEmergencyEvac(rt, p).ok).toBe(false);
  });

  it('counts salvage and pirate kills for the battle report', () => {
    const rt = createSeaRaidRuntime({
      raidId: 'r_stats',
      seed: 23,
      teamIds: ['T1'],
      teamNames: { T1: '破浪号' },
      teaching: true
    });
    const p = makeSimPlayer('p1');
    spawnPlayerInRaid(rt, p);

    const node = rt.snapshot.lootNodes.find((n) => !n.collected)!;
    p.x = node.x;
    p.y = node.y;
    p.z = node.z;
    const picked = pickupNearbyInRaid(rt, p, node.uid);
    expect(picked.ok).toBe(true);
    expect(rt.stats.get('p1')?.salvageQty).toBe(picked.itemsAdded);

    const pirate: PirateState = {
      uid: 'pirate_test',
      tier: 1,
      name: '测试海盗',
      faction: 'salt_crew',
      aiState: 'PATROL',
      x: p.x + 6,
      z: p.z,
      homeX: p.x + 6,
      homeZ: p.z,
      vx: 0,
      vz: 0,
      facingAngle: 0,
      hp: 1,
      maxHp: 60,
      targetPlayerId: null,
      attackCooldownSec: 0,
      stateTimerSec: 0
    };
    rt.snapshot.pirates.push(pirate);
    rt.snapshot.projectiles.push({
      uid: 'proj_test',
      ownerId: p.playerId,
      teamId: p.teamId,
      isPirate: false,
      x: pirate.x,
      y: 0.5,
      z: pirate.z,
      vx: 0,
      vy: 0,
      vz: 0,
      damage: 50,
      ttlSec: 1
    });
    stepSeaRaidTick(rt, 0.05, () => IDLE_INPUT);
    expect(rt.snapshot.pirates.length).toBe(0);
    expect(rt.stats.get('p1')?.pirates).toBe(1);
  });

  it('accepts EMERGENCY_EVAC and rejects unknown raid actions', () => {
    const ok = parseClientMessage({
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'EMERGENCY_EVAC'
    });
    expect(ok.ok).toBe(true);
    const bad = parseClientMessage({
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'NOPE'
    });
    expect(bad.ok).toBe(false);
  });

  it('settles an emergency evac through the authoritative core with a battle report', () => {
    const sent: Array<{ pid: string; msg: ServerMessage }> = [];
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: (pid, msg) => sent.push({ pid, msg }),
      nowMsFn: () => 1_700_000_000_000
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'tok-evac',
      playerName: '撤离船长',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const session = core.getSession(pid)!;
    const roomSave = core.getRoomSave(session.roomCode)!;
    roomSave.shelter.tutorial.completed = true;
    roomSave.shelter.tutorial.step = 'COMPLETE';
    const woodBefore = countItemInStacks(roomSave.shelter.storage, 'driftwood');
    const alloyBefore = countItemInStacks(roomSave.shelter.storage, 'scrap_alloy');
    core.handleRawPacket(pid, {
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'START_RAID',
      withBots: false
    });
    const raid = core.getActiveRaid(session.activeRaidId!)!;
    const me = raid.snapshot.players.find((pl) => pl.playerId === session.playerId)!;
    me.inventory.backpack = [{ itemId: 'driftwood', qty: 3 }];
    me.inventory.securePod = [{ itemId: 'scrap_alloy', qty: 2 }];
    core.handleRawPacket(pid, {
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'EMERGENCY_EVAC'
    });
    core.stepTick(0.05);
    const result = sent.find((s) => s.msg.type === 'RAID_RESULT')?.msg as
      | Extract<ServerMessage, { type: 'RAID_RESULT' }>
      | undefined;
    expect(result).toBeDefined();
    expect(result!.summary.emergency).toBe(true);
    expect(result!.summary.extractedItems.length).toBe(0);
    expect(result!.summary.lostItems.some((s) => s.itemId === 'driftwood')).toBe(true);
    expect(result!.summary.rating).toBeDefined();
    expect(typeof result!.summary.netValue).toBe('number');
    expect(typeof result!.summary.score).toBe('number');
    expect(Array.isArray(result!.summary.highlights)).toBe(true);
    // Only the secure pod reached the shelter; the backpack stayed on the sea.
    expect(countItemInStacks(roomSave.shelter.storage, 'scrap_alloy')).toBe(alloyBefore + 2);
    expect(countItemInStacks(roomSave.shelter.storage, 'driftwood')).toBe(woodBefore);
    expect(session.mode).toBe('SHELTER');
  });
});
