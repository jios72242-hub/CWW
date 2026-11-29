import { describe, expect, it } from 'vitest';
import { BUILDINGS, RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import { formatBuildingStats, getBuildingStatLines } from '../src/shared/config/buildingStats.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  placeBuilding,
  repairGearAtBench,
  upgradeBuilding,
  validateBuildingPlacement
} from '../src/shared/sim/shelterSim.ts';
import type { PlacedBuilding, ShelterState } from '../src/shared/types.ts';

const TILE = RAFT_GRID_CONFIG.tileSizeMeters;

function makeShelter(): ShelterState {
  const shelter = createInitialShelterState('PROG01');
  shelter.tutorial.completed = true;
  shelter.storage.push(
    { itemId: 'driftwood', qty: 99 },
    { itemId: 'polymer_scrap', qty: 99 },
    { itemId: 'scrap_alloy', qty: 99 },
    { itemId: 'copper_coil', qty: 99 },
    { itemId: 'titanium_frame', qty: 99 },
    { itemId: 'blueprint_chip', qty: 99 }
  );
  return shelter;
}

function addBuilding(shelter: ShelterState, kind: PlacedBuilding['kind'], gx: number, gz: number, level: 1 | 2 | 3 = 1): PlacedBuilding {
  const b: PlacedBuilding = {
    uid: `${kind}_${gx}_${gz}`,
    kind,
    gx,
    gz,
    level,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: BUILDINGS[kind].levels[level].maxHp,
    maxHp: BUILDINGS[kind].levels[level].maxHp
  };
  shelter.buildings.push(b);
  return b;
}

describe('Building upgrades increase real numbers (and are never falsely blocked)', () => {
  it('upgrades production facilities: faster interval / higher output per level', () => {
    const shelter = makeShelter();
    addBuilding(shelter, 'water_purifier', 1, 1);
    const purifier = shelter.buildings.find((b) => b.kind === 'water_purifier')!;
    expect(BUILDINGS.water_purifier.levels[1].productionIntervalSec).toBe(26);
    expect(BUILDINGS.water_purifier.levels[2].productionIntervalSec).toBe(18);
    expect(BUILDINGS.water_purifier.levels[3].outputQty).toBe(2);
    expect(upgradeBuilding(shelter, purifier.uid).ok).toBe(true);
    expect(purifier.level).toBe(2);
    expect(upgradeBuilding(shelter, purifier.uid).ok).toBe(true);
    expect(purifier.level).toBe(3);
    const stats = getBuildingStatLines('water_purifier', 3).map((s) => `${s.label}${s.value}`).join(' ');
    expect(stats).toContain('产出2件/12s');
    expect(formatBuildingStats('water_purifier', 1)).toContain('产出1件/26s');
  });

  it('upgrades storage / beacon / turret / bench stats visibly', () => {
    expect(getBuildingStatLines('storage_chest', 1).map((s) => `${s.label}${s.value}`).join(' ')).toContain('仓库+12格');
    expect(getBuildingStatLines('storage_chest', 3).map((s) => `${s.label}${s.value}`).join(' ')).toContain('仓库+40格');
    expect(getBuildingStatLines('respawn_beacon', 3).map((s) => `${s.label}${s.value}`).join(' ')).toContain('归航加速+40%');
    expect(getBuildingStatLines('defense_turret', 3).map((s) => `${s.label}${s.value}`).join(' ')).toContain('射程18m');
    expect(getBuildingStatLines('defense_turret', 3).map((s) => `${s.label}${s.value}`).join(' ')).toContain('伤害26');
    expect(getBuildingStatLines('gear_bench', 2).map((s) => `${s.label}${s.value}`).join(' ')).toContain('修理量+65');
  });

  it('gear bench level increases durability restored by one repair', () => {
    const shelter = makeShelter();
    addBuilding(shelter, 'gear_bench', 0, 1, 3);
    const gear = {
      hookLevel: 1 as const,
      oxygenLevel: 1 as const,
      weaponLevel: 1 as const,
      securePodSlots: 1,
      durability: 0,
      maxDurability: 100
    };
    expect(repairGearAtBench(shelter, gear as never).ok).toBe(true);
    expect(gear.durability).toBe(80);
  });

  it('never blocks an upgrade in a dense base (adjacent facilities) when materials exist', () => {
    const shelter = makeShelter();
    const center = addBuilding(shelter, 'defense_turret', 0, 0, 1);
    addBuilding(shelter, 'defense_turret', 1, 0, 3);
    addBuilding(shelter, 'storage_chest', -1, 0, 3);
    addBuilding(shelter, 'gear_bench', 0, 1, 2);
    expect(upgradeBuilding(shelter, center.uid).ok).toBe(true);
    expect(upgradeBuilding(shelter, center.uid).ok).toBe(true);
    expect(center.level).toBe(3);
    expect(center.maxHp).toBe(BUILDINGS.defense_turret.levels[3].maxHp);
  });

  it('fails only for a real reason: materials missing, and reports it clearly', () => {
    const shelter = createInitialShelterState('PROG02');
    shelter.tutorial.completed = true;
    addBuilding(shelter, 'water_purifier', 1, 1);
    const purifier = shelter.buildings.find((b) => b.kind === 'water_purifier')!;
    const res = upgradeBuilding(shelter, purifier.uid);
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('材料不足');
    expect(purifier.level).toBe(1);
  });

  it('exposes a pure placement validator for UI highlights (no material check)', () => {
    const shelter = makeShelter();
    const free = validateBuildingPlacement(shelter, 'salt_rack', 1, 1, { checkCosts: false });
    expect(free.ok).toBe(true);
    const occupiedGx = shelter.buildings[0].gx;
    const occupiedGz = shelter.buildings[0].gz;
    const occupied = validateBuildingPlacement(shelter, 'salt_rack', occupiedGx, occupiedGz, { checkCosts: false });
    expect(occupied.ok).toBe(false);
    const playerHere = validateBuildingPlacement(shelter, 'salt_rack', 1, 1, {
      checkCosts: false,
      avoidPoints: [{ x: TILE, z: TILE }]
    });
    expect(playerHere.ok).toBe(false);
    expect(playerHere.reason).toContain('玩家');
    const edgeRequired = validateBuildingPlacement(shelter, 'fishing_net', -1, -1, { checkCosts: false });
    expect(edgeRequired.ok).toBe(false);
    const placed = placeBuilding(shelter, 'salt_rack', 1, 1);
    expect(placed.ok).toBe(true);
  });
});
