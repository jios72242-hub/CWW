import { describe, expect, it } from 'vitest';
import { ITEMS } from '../src/shared/config/items.ts';
import { evaluateDistanceLootBand, SEA_MAP_CONFIG } from '../src/shared/config/lootTables.ts';
import { TIME_CONFIG } from '../src/shared/config/timeAndSurvival.ts';
import { SeededRng } from '../src/shared/rng.ts';
import { createDefaultPlayerProfile } from '../src/shared/save/saveMigration.ts';
import {
  addItemToBackpack,
  calcOverloadSpeedMultiplier,
  moveItemBetweenContainers,
  resolveDeathDrop
} from '../src/shared/sim/inventory.ts';
import {
  createSeaRaidRuntime,
  firePlayerHook,
  killPlayerInRaid,
  spawnLootNodesForSea,
  spawnPlayerInRaid,
  stepSeaRaidTick,
  type RaidCompletionEvent,
  type RaidNotice
} from '../src/shared/sim/seaRaidSim.ts';
import type { LootBandId, PlayerSimState } from '../src/shared/types.ts';

function makeSimPlayer(id: string, teamId: string): PlayerSimState {
  const prof = createDefaultPlayerProfile(id, id, id, 'orange_diver');
  return {
    playerId: id,
    teamId,
    name: id,
    avatar: 'orange_diver',
    alive: true,
    extracted: false,
    inWater: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    facingAngle: 0,
    vitals: prof.vitals,
    gear: prof.gear,
    inventory: prof.inventory,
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

describe('M1 Distance-Tiered Loot, Backpack/SecurePod, Death Drop & Extraction', () => {
  it('enforces near-zero loot near beacons and strictly higher density & value farther away', () => {
    const rng = new SeededRng(424242);
    const beacons = [
      { x: 220, z: 0 },
      { x: -220, z: 0 },
      { x: 0, z: 220 }
    ];
    const stats: Record<LootBandId, { samples: number; spawns: number; valueSum: number }> = {
      0: { samples: 0, spawns: 0, valueSum: 0 },
      1: { samples: 0, spawns: 0, valueSum: 0 },
      2: { samples: 0, spawns: 0, valueSum: 0 },
      3: { samples: 0, spawns: 0, valueSum: 0 }
    };

    for (let i = 0; i < 4000; i++) {
      const x = rng.range(-SEA_MAP_CONFIG.halfSize + 5, SEA_MAP_CONFIG.halfSize - 5);
      const z = rng.range(-SEA_MAP_CONFIG.halfSize + 5, SEA_MAP_CONFIG.halfSize - 5);
      const ev = evaluateDistanceLootBand(x, z, beacons);
      stats[ev.band].samples++;
      if (rng.next() <= ev.config.densityProb) {
        stats[ev.band].spawns++;
        const entry = rng.pickWeighted(ev.config.entries);
        const qty = rng.int(entry.minQty, entry.maxQty);
        stats[ev.band].valueSum += ITEMS[entry.itemId].value * qty;
      }
    }

    const density = (b: LootBandId) => stats[b].spawns / stats[b].samples;
    const expectedVal = (b: LootBandId) => stats[b].valueSum / stats[b].samples;

    expect(density(0)).toBeLessThan(0.08);
    expect(density(1)).toBeGreaterThan(density(0));
    expect(density(2)).toBeGreaterThan(density(1));
    expect(density(3)).toBeGreaterThan(density(2));

    expect(expectedVal(1)).toBeGreaterThan(expectedVal(0));
    expect(expectedVal(2)).toBeGreaterThan(expectedVal(1));
    expect(expectedVal(3)).toBeGreaterThan(expectedVal(2));
  });

  it('enforces backpack weight overload & securePod weight exclusion, dropping backpack on death', () => {
    const p = makeSimPlayer('p1', 'TEAM1');
    // Heavy relic fits in backpack but cannot be stored in secure pod
    expect(addItemToBackpack(p.inventory, 'abyssal_core', 1)).toBe(1);
    expect(addItemToBackpack(p.inventory, 'blueprint_chip', 1)).toBe(1);

    const denyCore = moveItemBetweenContainers({
      inv: p.inventory,
      gear: p.gear,
      storage: [],
      maxStorageSlots: 20,
      inRaid: true,
      from: 'backpack',
      to: 'securePod',
      itemId: 'abyssal_core',
      qty: 1
    });
    expect(denyCore.ok).toBe(false);

    const allowChip = moveItemBetweenContainers({
      inv: p.inventory,
      gear: p.gear,
      storage: [],
      maxStorageSlots: 20,
      inRaid: true,
      from: 'backpack',
      to: 'securePod',
      itemId: 'blueprint_chip',
      qty: 1
    });
    expect(allowChip.ok).toBe(true);

    // Fill backpack beyond 70% capacity (26kg * 0.7 = 18.2kg) -> overload speed reduction
    addItemToBackpack(p.inventory, 'treasure_cask', 3); // +15kg => 21kg
    expect(calcOverloadSpeedMultiplier(p.inventory)).toBeLessThan(1);

    // Death drop removes backpack to dropped array, keeps securePod, reduces durability
    const drop = resolveDeathDrop(p.inventory, p.gear);
    expect(drop.dropped.some((s) => s.itemId === 'abyssal_core')).toBe(true);
    expect(drop.secured.some((s) => s.itemId === 'blueprint_chip')).toBe(true);
    expect(p.inventory.backpack.length).toBe(0);
    expect(drop.durabilityLost).toBe(25);
    expect(p.gear.durability).toBe(75);
  });

  it('hooks world loot and extracts smoothly after 5s inside own return beacon', () => {
    const raid = createSeaRaidRuntime({
      raidId: 'test_raid',
      seed: 99,
      teamIds: ['TEAM1'],
      teamNames: { TEAM1: '一号队' }
    });
    const p = makeSimPlayer('p1', 'TEAM1');
    spawnPlayerInRaid(raid, p);

    // P0-1: spawn is 18m away from the beacon (outside the interaction radius), so return
    // to the beacon before testing the extraction channel.
    const homeBeacon = raid.snapshot.beacons.find((b) => b.teamId === 'TEAM1')!;
    p.x = homeBeacon.x;
    p.z = homeBeacon.z;
    p.boatX = p.x;
    p.boatZ = p.z;

    // Place a surface node nearby and fire hook
    raid.snapshot.lootNodes.push({
      uid: 'target_node',
      itemId: 'copper_coil',
      qty: 2,
      x: p.x + 8,
      y: 0,
      z: p.z,
      band: 1,
      rarity: 'uncommon',
      collected: false
    });
    const grab = firePlayerHook(raid, p, p.x + 8, p.z);
    expect(grab.ok).toBe(true);
    expect(grab.collected.some((c) => c.itemId === 'copper_coil')).toBe(true);

    let extractedEvent = false;
    const steps = Math.ceil((TIME_CONFIG.extractionChannelSec + 1.5) / 0.05);
    for (let i = 0; i < steps; i++) {
      // P0-1: extraction requires actively holding the return input (R / touch hold).
      const res = stepSeaRaidTick(raid, 0.05, () => ({
        seq: i,
        moveX: 0,
        moveZ: 0,
        diveDelta: 0,
        sprint: false,
        extractHold: true
      }));
      if (res.completions.some((c) => c.playerId === 'p1' && c.outcome === 'EXTRACTED')) {
        extractedEvent = true;
        break;
      }
    }
    expect(extractedEvent).toBe(true);
    expect(p.extracted).toBe(true);

    // Also confirm killPlayerInRaid creates loot bag
    const p2 = makeSimPlayer('p2', 'TEAM2');
    spawnPlayerInRaid(raid, p2);
    addItemToBackpack(p2.inventory, 'scrap_alloy', 3);
    const notices: RaidNotice[] = [];
    const comps: RaidCompletionEvent[] = [];
    killPlayerInRaid(raid, p2, '测试阵亡', notices, comps);
    expect(raid.snapshot.lootBags.length).toBeGreaterThanOrEqual(1);
    expect(comps[0].outcome).toBe('DIED');
  });

  it('allows unbounded sea sailing, parks the boat on dive until returning, and grabs loot in a circle', () => {
    const raid = createSeaRaidRuntime({
      raidId: 'unbounded_dive',
      seed: 321,
      teamIds: ['T1'],
      teamNames: { T1: '探索队' }
    });
    const p = makeSimPlayer('diver1', 'T1');
    spawnPlayerInRaid(raid, p);
    expect(p.aboardBoat).toBe(true);

    // Sail well beyond old halfSize=300 boundary
    for (let i = 0; i < 600; i++) {
      stepSeaRaidTick(raid, 0.05, () => ({
        seq: i,
        moveX: 1,
        moveZ: 0,
        diveDelta: 0,
        sprint: true,
        extractHold: false
      }));
    }
    expect(p.x).toBeGreaterThan(420);
    expect(p.aboardBoat).toBe(true);
    expect(p.boatX).toBeCloseTo(p.x, 2);

    // Replenish loot around distant sailing position
    spawnLootNodesForSea(raid, SEA_MAP_CONFIG.maxWorldLootNodes);
    const nearbyLoot = raid.snapshot.lootNodes.filter(
      (n) => !n.collected && Math.hypot(n.x - p.x, n.z - p.z) < 145
    );
    expect(nearbyLoot.length).toBeGreaterThan(5);

    // Circular salvage grab (product-owner revision): instantly grabs nodes inside the circle.
    raid.snapshot.lootNodes.push({
      uid: 'magnet_node',
      itemId: 'scrap_alloy',
      qty: 1,
      x: p.x + 12,
      y: 0,
      z: p.z + 2.8,
      band: 2,
      rarity: 'common',
      collected: false
    });
    const grab = firePlayerHook(raid, p, p.x + 12, p.z + 2.8);
    expect(grab.ok).toBe(true);
    expect(grab.collected.some((c) => c.itemId === 'scrap_alloy')).toBe(true);
    expect(raid.snapshot.lootNodes.find((n) => n.uid === 'magnet_node')!.collected).toBe(true);

    // Dive: boat stays parked at parkedX while diver swims 25m away underwater
    const parkedX = p.boatX!;
    const parkedZ = p.boatZ!;
    for (let i = 0; i < 80; i++) {
      stepSeaRaidTick(raid, 0.05, () => ({
        seq: 1000 + i,
        moveX: 0,
        moveZ: 1,
        diveDelta: -1,
        sprint: false,
        extractHold: false
      }));
    }
    expect(p.aboardBoat).toBe(false);
    expect(p.inWater).toBe(true);
    expect(p.boatX).toBeCloseTo(parkedX, 3);
    expect(p.boatZ).toBeCloseTo(parkedZ, 3);
    expect(Math.hypot(p.x - parkedX, p.z - parkedZ)).toBeGreaterThan(15);

    // Surface and swim back to the parked boat -> re-boards cleanly
    for (let i = 0; i < 160; i++) {
      const dx = parkedX - p.x;
      const dz = parkedZ - p.z;
      const d = Math.hypot(dx, dz) || 1;
      stepSeaRaidTick(raid, 0.05, () => ({
        seq: 2000 + i,
        moveX: dx / d,
        moveZ: dz / d,
        diveDelta: 1,
        sprint: false,
        extractHold: false
      }));
      if (p.aboardBoat) break;
    }
    expect(p.aboardBoat).toBe(true);
    expect(p.inWater).toBe(false);
  });
});
