import { describe, expect, it } from 'vitest';
import {
  addExperience,
  buildingUpgradeRequirement,
  canUpgradeBuildingLevel,
  canUpgradeCamp,
  canUpgradeGear,
  campUpgradeCost,
  createInitialProgression,
  enemyPowerMultiplier,
  isBuildingUnlocked,
  maxDurabilityForCamp,
  xpToNextLevel
} from '../src/shared/config/progression.ts';
import { campUpgrade } from '../src/shared/sim/progression.ts';
import { createInitialShelterState, createLevel10TestSave, createNewRoomSaveV2 } from '../src/shared/save/saveMigration.ts';
import { shelterFishStats } from '../src/shared/config/shelterDefense.ts';

describe('Progression · captain levels, camp tiers and unlocks', () => {
  it('uses a rising XP curve and rolls multiple levels in one award', () => {
    expect(xpToNextLevel(2)).toBeGreaterThan(xpToNextLevel(1));
    expect(xpToNextLevel(9)).toBeGreaterThan(xpToNextLevel(5));
    const p = createInitialProgression();
    const result = addExperience(p, 2500);
    expect(result.levelAfter).toBeGreaterThanOrEqual(8);
    expect(p.level).toBe(result.levelAfter);
    expect(p.totalXp).toBe(2500);
  });

  it('requires captain level 10/20 for big-camp tiers and consumes materials', () => {
    const shelter = createInitialShelterState('PROG001');
    shelter.progression.level = 9;
    expect(canUpgradeCamp(shelter.progression)).toBe(false);
    shelter.progression.level = 10;
    expect(canUpgradeCamp(shelter.progression)).toBe(true);
    shelter.storage = campUpgradeCost(1).map((c) => ({ ...c }));
    const res = campUpgrade(shelter);
    expect(res.ok).toBe(true);
    expect(shelter.progression.campLevel).toBe(2);
    expect(shelter.storage.every((s) => s.qty === 0)).toBe(true);
  });

  it('gates buildings by captain level and camp level', () => {
    const p = createInitialProgression();
    expect(isBuildingUnlocked('water_purifier', p)).toBe(true);
    expect(isBuildingUnlocked('defense_turret', p)).toBe(false);
    p.level = 6;
    expect(isBuildingUnlocked('defense_turret', p)).toBe(true);
    expect(isBuildingUnlocked('lightning_rod', p)).toBe(false);
    p.level = 10;
    p.campLevel = 2;
    expect(isBuildingUnlocked('lightning_rod', p)).toBe(true);
    expect(isBuildingUnlocked('wok_radar', p)).toBe(false);
    p.level = 12;
    expect(isBuildingUnlocked('wok_radar', p)).toBe(true);
  });

  it('gates building Lv2/Lv3 upgrades and scales durability/enemy power', () => {
    const p = createInitialProgression();
    expect(canUpgradeBuildingLevel(p, 2)).toBe(false);
    p.level = 6;
    expect(canUpgradeBuildingLevel(p, 2)).toBe(true);
    expect(buildingUpgradeRequirement(3)).toEqual({ level: 16, campLevel: 3 });
    p.level = 16;
    p.campLevel = 3;
    expect(canUpgradeBuildingLevel(p, 3)).toBe(true);
    expect(canUpgradeGear(createInitialProgression(), 'weapon', 2)).toBe(false);
    expect(canUpgradeGear({ level: 4, xp: 0, totalXp: 0, campLevel: 1 }, 'weapon', 2)).toBe(true);
    expect(canUpgradeGear({ level: 9, xp: 0, totalXp: 0, campLevel: 1 }, 'hook', 3)).toBe(false);

    expect(maxDurabilityForCamp(1)).toBe(100);
    expect(maxDurabilityForCamp(3)).toBeGreaterThan(maxDurabilityForCamp(2));

    const shelter = createInitialShelterState('PROG002');
    const basePower = enemyPowerMultiplier(shelter);
    shelter.progression.level = 20;
    shelter.progression.campLevel = 3;
    expect(enemyPowerMultiplier(shelter)).toBeGreaterThan(basePower);
    const base = shelterFishStats('chainsaw_sawfish', 1);
    const hard = shelterFishStats('chainsaw_sawfish', 1, 'CLEAR', 1.5);
    expect(hard.hp).toBeGreaterThan(base.hp);
    expect(hard.damageMult).toBeGreaterThan(base.damageMult);
  });

  it('starts new games bare and ships a usable level-10 test save', () => {
    const bare = createNewRoomSaveV2('BARE01', false);
    expect(bare.shelter.buildings).toHaveLength(0);
    expect(isBuildingUnlocked('camp_core', bare.shelter.progression)).toBe(true);
    const test10 = createLevel10TestSave('TEST10', 'tok10');
    expect(test10.shelter.progression.level).toBe(10);
    expect(test10.shelter.progression.campLevel).toBe(2);
    expect(test10.shelter.buildings.some((b) => b.kind === 'camp_core')).toBe(true);
    expect(test10.shelter.buildings.some((b) => b.kind === 'defense_turret')).toBe(true);
    expect(test10.profiles.tok10.gear.weaponLevel).toBe(2);
    expect(test10.shelter.tutorial.completed).toBe(true);
  });
});
