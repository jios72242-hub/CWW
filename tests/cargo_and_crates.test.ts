import { describe, expect, it, vi } from 'vitest';
import { ITEMS } from '../src/shared/config/items.ts';
import { LOOT_BANDS } from '../src/shared/config/lootTables.ts';
import { SHARK_CONFIG } from '../src/shared/config/threatsAndWeather.ts';
import { PROTOCOL_VERSION, parseClientMessage } from '../src/shared/protocol/messages.ts';
import { createDefaultPlayerProfile } from '../src/shared/save/saveMigration.ts';
import {
  createSeaRaidRuntime,
  jettisonCargo,
  spawnPlayerInRaid,
  stepSeaRaidTick
} from '../src/shared/sim/seaRaidSim.ts';
import { calcBoatLoad, countItemInStacks } from '../src/shared/sim/inventory.ts';
import { openSealedCrate } from '../src/shared/sim/crateSystem.ts';
import type { PlayerSimState, PlayerVitals, ShelterState } from '../src/shared/types.ts';

function makePlayer(id = 'p1'): PlayerSimState {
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

function makeRaid(player: PlayerSimState) {
  const runtime = createSeaRaidRuntime({
    raidId: 'raid_cargo',
    seed: 98765,
    teamIds: ['T1'],
    teamNames: { T1: '测试队' }
  });
  runtime.snapshot.pirates.length = 0;
  runtime.snapshot.sharks.length = 0;
  spawnPlayerInRaid(runtime, player);
  player.x = 0;
  player.z = 0;
  player.boatX = 0;
  player.boatZ = 0;
  player.spawnProtectionSec = 0;
  return runtime;
}

function makeVitals(hp = 100): PlayerVitals {
  return {
    hp,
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
}

describe('Module 3 · draft, jettison and sharks', () => {
  it('starts sinking at 50% load, reaches 60% speed and 0.22m draft at full load', () => {
    const player = makePlayer();
    player.inventory.backpack = [];
    player.inventory.maxWeightKg = 20;
    expect(calcBoatLoad(player.inventory)).toMatchObject({
      ratio: 0,
      speedMult: 1,
      draftMeters: 0,
      overloaded: false
    });
    // 10kg = exactly half the 20kg capacity.
    player.inventory.backpack = [{ itemId: 'driftwood', qty: 12.5 }];
    expect(calcBoatLoad(player.inventory).speedMult).toBeCloseTo(1, 5);
    expect(calcBoatLoad(player.inventory).draftMeters).toBeCloseTo(0, 5);
    // 20kg = full; 0.6x speed and max draft.
    player.inventory.backpack = [{ itemId: 'driftwood', qty: 25 }];
    const full = calcBoatLoad(player.inventory);
    expect(full.ratio).toBeCloseTo(1, 5);
    expect(full.speedMult).toBeCloseTo(0.6, 5);
    expect(full.draftMeters).toBeCloseTo(0.22, 5);
    expect(full.overloaded).toBe(true);
  });

  it('throws the cheapest cargo, leaves a chum bag and pulls sharks into FEED', () => {
    const player = makePlayer();
    const runtime = makeRaid(player);
    player.inventory.backpack = [
      { itemId: 'driftwood', qty: 3 },
      { itemId: 'polymer_scrap', qty: 2 }
    ];
    player.facingAngle = 0;
    runtime.snapshot.sharks.push({
      uid: 'shark_1',
      x: 4,
      z: 0,
      angle: 0,
      state: 'CHASE',
      targetPlayerId: 'p1',
      feedX: 0,
      feedZ: 0,
      feedSec: 0,
      biteCooldownSec: 1,
      hp: 180,
      maxHp: 180,
      vx: 0,
      vz: 0
    });
    const res = jettisonCargo(runtime, player);
    expect(res.ok).toBe(true);
    expect(res.itemId).toBe('driftwood');
    expect(countItemInStacks(player.inventory.backpack, 'driftwood')).toBe(2);
    expect(player.jettisonBoostSec).toBe(2);
    expect(runtime.snapshot.lootBags).toHaveLength(1);
    expect(runtime.snapshot.lootBags[0].items[0].itemId).toBe('driftwood');
    expect(runtime.snapshot.sharks[0].state).toBe('FEED');
    expect(runtime.snapshot.sharks[0].feedSec).toBe(5);
    expect(res.sharksFed).toBe(1);
  });

  it('bites the boat hull when a shark catches an unguarded boat', () => {
    const player = makePlayer();
    const runtime = makeRaid(player);
    runtime.snapshot.sharks.push({
      uid: 'shark_bite',
      x: 2,
      z: 0,
      angle: 0,
      state: 'CHASE',
      targetPlayerId: null,
      feedX: 0,
      feedZ: 0,
      feedSec: 0,
      biteCooldownSec: 0,
      hp: 180,
      maxHp: 180,
      vx: 0,
      vz: 0
    });
    const hullBefore = player.boatHp ?? 100;
    stepSeaRaidTick(runtime, 0.05, () => undefined);
    expect(player.boatHp).toBeLessThan(hullBefore);
    expect(player.vitals.hp).toBeLessThan(100);
  });

  it('lets the player gun kill a shark and leaves salvage behind', () => {
    const player = makePlayer();
    const runtime = makeRaid(player);
    runtime.snapshot.sharks.push({
      uid: 'shark_target',
      x: 4,
      z: 0,
      angle: 0,
      state: 'PATROL',
      targetPlayerId: null,
      feedX: 4,
      feedZ: 0,
      feedSec: 0,
      biteCooldownSec: 2,
      hp: 10,
      maxHp: 180,
      vx: 0,
      vz: 0
    });
    runtime.snapshot.projectiles.push({
      uid: 'shot_shark',
      ownerId: player.playerId,
      teamId: player.teamId,
      isPirate: false,
      x: 4,
      y: 0.2,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      damage: 40,
      ttlSec: 1
    });
    stepSeaRaidTick(runtime, 0.05, () => undefined);
    expect(runtime.snapshot.sharks.some((s) => s.uid === 'shark_target')).toBe(false);
    expect(runtime.snapshot.lootBags.some((b) => b.ownerName.includes('鲨鱼'))).toBe(true);
    expect(SHARK_CONFIG.biteDamage).toBeLessThan(10);
  });

  it('accepts the jettison raid action and rejects unknown raid actions', () => {
    const ok = parseClientMessage({
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'JETTISON',
      withBots: false
    });
    expect(ok.ok).toBe(true);
    const bad = parseClientMessage({
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'TELEPORT'
    });
    expect(bad.ok).toBe(false);
  });
});

describe('Module 3 · unidentified sealed crates', () => {
  it('floats basic flotsam and sinks advanced salvage', () => {
    const runtime = createSeaRaidRuntime({
      raidId: 'raid_layers',
      seed: 5551,
      teamIds: ['T1'],
      teamNames: { T1: '分层队' }
    });
    const surface = new Set([
      'driftwood',
      'polymer_scrap',
      'raw_fish',
      'sea_greens',
      'water_pouch',
      'seed_pack',
      'salted_fish',
      'dried_fish'
    ]);
    expect(runtime.snapshot.lootNodes.length).toBeGreaterThan(0);
    for (const node of runtime.snapshot.lootNodes) {
      if (surface.has(node.itemId)) {
        expect(node.y).toBe(0);
      } else {
        expect(node.y).toBeLessThanOrEqual(-2);
      }
    }
  });

  it('adds sealed crates to both deep-water loot tables', () => {
    expect(LOOT_BANDS[2].entries.some((e) => e.itemId === 'sealed_crate')).toBe(true);
    expect(LOOT_BANDS[3].entries.some((e) => e.itemId === 'sealed_crate')).toBe(true);
  });

  function shelterWithCrates(qty = 1): ShelterState {
    return {
      storage: [
        { itemId: 'sealed_crate', qty },
        { itemId: 'driftwood', qty: 10 }
      ]
    } as unknown as ShelterState;
  }

  it('rolls the 60% rare-material branch and consumes exactly one crate', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const shelter = shelterWithCrates(2);
    const vitals = makeVitals();
    const res = openSealedCrate(shelter, vitals);
    expect(res.ok).toBe(true);
    expect(res.kind).toBe('rare');
    expect(countItemInStacks(shelter.storage, 'sealed_crate')).toBe(1);
    expect(res.items!.length).toBeGreaterThan(0);
    expect(
      res.items!.every(
        (s) => ITEMS[s.itemId].category === 'material' || ITEMS[s.itemId].category === 'relic'
      )
    ).toBe(true);
    vi.restoreAllMocks();
  });

  it('rolls surprise and prank branches', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.7);
    const shelter = shelterWithCrates(2);
    const vitals = makeVitals();
    const surprise = openSealedCrate(shelter, vitals);
    expect(surprise.kind).toBe('surprise');
    expect(surprise.items!.reduce((n, s) => n + s.qty, 0)).toBeGreaterThanOrEqual(3);

    random.mockReturnValue(0.95);
    const hpBefore = vitals.hp;
    const prank = openSealedCrate(shelter, vitals);
    expect(prank.kind).toBe('prank');
    expect(prank.items).toEqual([]);
    expect(vitals.hp).toBe(hpBefore - 9);
    expect(countItemInStacks(shelter.storage, 'sealed_crate')).toBe(0);

    random.mockReturnValue(0.1);
    expect(openSealedCrate(shelter, vitals).ok).toBe(false);
    vi.restoreAllMocks();
  });

  it('parses OPEN_CRATE craft actions', () => {
    expect(
      parseClientMessage({
        type: 'CRAFT_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'OPEN_CRATE'
      }).ok
    ).toBe(true);
  });
});
