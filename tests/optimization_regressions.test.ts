import { describe, expect, it } from 'vitest';
import { createInitialShelterState, createNewRoomSaveV2, migrateSaveData } from '../src/shared/save/saveMigration.ts';
import { placeWall, repairGearAtBench } from '../src/shared/sim/shelterSim.ts';
import { maxDurabilityForCamp } from '../src/shared/config/progression.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';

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
});
