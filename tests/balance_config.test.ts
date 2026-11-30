import { describe, expect, it } from 'vitest';
import {
  BASIC_FISH_BALANCE,
  COUNTER_MULTIPLIERS,
  HOSTILE_FISH_BALANCE,
  PIRATE_TIER_BALANCE,
  SHARK_BALANCE,
  SHELTER_STAGE_BALANCE,
  calcExpectedDefenseCost,
  calcExpectedKillLootValue,
  calcExpectedPirateLootValue,
  getShelterStage
} from '../src/data/balanceConfig.ts';
import { BUILDINGS, RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import { HOSTILE_FISH_ORDER } from '../src/shared/config/hostileFish.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { stepShelterDefense } from '../src/shared/sim/shelterDefense.ts';
import type { PlacedBuilding, ShelterFishKind, ShelterFishState, ShelterState } from '../src/shared/types.ts';

function makeBaseShelter(stage: 0 | 1 | 2 | 3): ShelterState {
  const sh = createInitialShelterState(`BAL_${stage}`);
  sh.buildings = [];
  sh.defense.phase = 'WAVE';
  sh.defense.wave = 1;
  sh.tutorial.completed = true;
  if (stage >= 1) {
    const lv = (stage === 3 ? 3 : stage === 2 ? 2 : 1) as 1 | 2 | 3;
    sh.progression.campLevel = lv;
    const spec = BUILDINGS.camp_core.levels[lv];
    sh.buildings.push({
      uid: 'camp_core_1',
      kind: 'camp_core',
      gx: 0,
      gz: 0,
      level: lv,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: spec.maxHp,
      maxHp: spec.maxHp
    });
  }
  return sh;
}

describe('Task 4 · Numerical Balance Config & Combat-Economy Closed Loop', () => {
  it('validates all hostile fish, basic fish, pirates and sharks have finite positive stats', () => {
    for (const id of HOSTILE_FISH_ORDER) {
      const f = HOSTILE_FISH_BALANCE[id];
      expect(Number.isFinite(f.hp) && f.hp > 0).toBe(true);
      expect(Number.isFinite(f.speed) && f.speed > 0).toBe(true);
      expect(Number.isFinite(f.damage) && f.damage > 0).toBe(true);
      expect(Number.isFinite(f.collisionRadius) && f.collisionRadius > 0).toBe(true);
      expect(f.killLoot.length).toBeGreaterThan(0);
    }
    for (const [kind, b] of Object.entries(BASIC_FISH_BALANCE)) {
      expect(Number.isFinite(b.hpMult) && b.hpMult > 0, `${kind} hpMult`).toBe(true);
      expect(Number.isFinite(b.damageMult) && b.damageMult > 0, `${kind} damageMult`).toBe(true);
      expect(b.killLoot.length).toBeGreaterThan(0);
    }
    for (const tier of [1, 2, 3] as const) {
      const p = PIRATE_TIER_BALANCE[tier];
      expect(Number.isFinite(p.maxHp) && p.maxHp > 0).toBe(true);
      expect(Number.isFinite(p.attackDamage) && p.attackDamage > 0).toBe(true);
      expect(p.drops.length).toBeGreaterThan(0);
    }
    expect(Number.isFinite(SHARK_BALANCE.maxHp) && SHARK_BALANCE.maxHp > 0).toBe(true);
  });

  it('keeps early-stage fish DPS safe against Lv1 deck durability and scales smoothly across stages 0..3', () => {
    const lv1TileHp = RAFT_GRID_CONFIG.tileMaxHpLv1;
    const sawfish = HOSTILE_FISH_BALANCE.chainsaw_sawfish;
    const stage0 = SHELTER_STAGE_BALANCE[0];
    const effectiveSawDps = sawfish.damage * stage0.enemyDamageMult;
    // Lv1 tile must survive at least 8 seconds of uninterrupted Lv0 sawfish sawing
    expect(lv1TileHp / effectiveSawDps).toBeGreaterThan(8);

    expect(SHELTER_STAGE_BALANCE[0].maxConcurrentFish).toBeLessThan(
      SHELTER_STAGE_BALANCE[1].maxConcurrentFish
    );
    expect(SHELTER_STAGE_BALANCE[1].maxConcurrentFish).toBeLessThan(
      SHELTER_STAGE_BALANCE[2].maxConcurrentFish
    );
    expect(SHELTER_STAGE_BALANCE[2].maxConcurrentFish).toBeLessThan(
      SHELTER_STAGE_BALANCE[3].maxConcurrentFish
    );
    expect(getShelterStage(makeBaseShelter(0))).toBe(0);
    expect(getShelterStage(makeBaseShelter(1))).toBe(1);
    expect(getShelterStage(makeBaseShelter(2))).toBe(2);
    expect(getShelterStage(makeBaseShelter(3))).toBe(3);
  });

  it('guarantees positive economic return (kill loot value > expected repair & ammo cost) for all enemies', () => {
    const allFishKinds: ShelterFishKind[] = [
      ...(Object.keys(BASIC_FISH_BALANCE) as Array<keyof typeof BASIC_FISH_BALANCE>),
      ...HOSTILE_FISH_ORDER
    ];
    for (const kind of allFishKinds) {
      const lootVal = calcExpectedKillLootValue(kind);
      const costVal = calcExpectedDefenseCost(kind, 6);
      expect(lootVal, `${kind} loot=${lootVal} vs cost=${costVal}`).toBeGreaterThan(costVal);
    }
    for (const tier of [1, 2, 3] as const) {
      const pirateVal = calcExpectedPirateLootValue(tier);
      expect(pirateVal).toBeGreaterThan(10);
    }
  });

  it('enforces all 3 combat counter multipliers in live simulation and grants positive fish kill loot', () => {
    // 1. Iron deck (tier >= 2) cuts chainsaw_sawfish damage by 50% vs base tier 2
    const shSaw1 = makeBaseShelter(1);
    const shSaw2 = makeBaseShelter(1);
    shSaw1.tiles = [{ gx: 0, gz: 0, tier: 2, hp: 200, maxHp: 200 }];
    shSaw2.tiles = [{ gx: 0, gz: 0, tier: 2, hp: 200, maxHp: 200 }];
    const sawfish: ShelterFishState = {
      uid: 'saw1',
      kind: 'chainsaw_sawfish',
      x: 2.8,
      y: 0.2,
      z: 0,
      angle: 0,
      hp: 120,
      maxHp: 120,
      speed: 3,
      targetGx: 0,
      targetGz: 0,
      biteCooldownSec: 0,
      biteFlashSec: 0,
      collisionRadius: 1.65,
      attackKind: 'saw',
      attackAnimSec: 0,
      scale: 2.4
    };
    const mutant: ShelterFishState = {
      ...sawfish,
      uid: 'mut1',
      kind: 'mutant',
      attackKind: 'bite',
      collisionRadius: 0.62
    };
    shSaw1.defense.fish.push(sawfish);
    shSaw2.defense.fish.push(mutant);
    stepShelterDefense(shSaw1, 0.5);
    stepShelterDefense(shSaw2, 0.5);
    // Sawfish on tier 2 deck has the 0.5x ironDeckVsSawfishMult applied
    expect(COUNTER_MULTIPLIERS.ironDeckVsSawfishMult).toBe(0.5);
    expect(shSaw1.tiles[0].hp).toBeGreaterThan(200 - 15);

    // 2. Wet + Electric 2.0x multiplier & Thermal vs Frost Whale 2.0x multiplier + kill loot
    const shCounter = makeBaseShelter(3);
    shCounter.power.overload = true;
    shCounter.power.charge = 100;
    const turret: PlacedBuilding = {
      uid: 't1',
      kind: 'defense_turret',
      gx: 0,
      gz: 0,
      level: 3,
      rotation: 0,
      progressSec: 10,
      readyQty: 0,
      hp: 300,
      maxHp: 300
    };
    shCounter.buildings.push(turret);
    const wetWhale: ShelterFishState = {
      uid: 'whale1',
      kind: 'frost_hail_whale',
      x: 6,
      y: 0.2,
      z: 0,
      angle: 0,
      hp: 600,
      maxHp: 600,
      speed: 0,
      targetGx: 0,
      targetGz: 0,
      biteCooldownSec: 5,
      biteFlashSec: 0,
      collisionRadius: 2.1,
      attackKind: 'frost',
      attackAnimSec: 0,
      wetSec: 6,
      scale: 4.2
    };
    shCounter.defense.fish.push(wetWhale);
    stepShelterDefense(shCounter, 0.05);
    // Overloaded Lv3 turret base dmg = 26 * 1.5 = 39; wet+electric (2x) * thermal vs whale (2x) = 156!
    expect(wetWhale.hp).toBeLessThanOrEqual(600 - 150);

    // 3. Killing a fish awards positive loot into shelter storage
    wetWhale.hp = 1;
    turret.progressSec = 10;
    shCounter.storage = [];
    stepShelterDefense(shCounter, 0.05);
    stepShelterDefense(shCounter, 0.05);
    expect(shCounter.defense.kills).toBe(1);
    expect(shCounter.storage.length).toBeGreaterThan(0);
  });
});
