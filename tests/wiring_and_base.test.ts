import { describe, expect, it } from 'vitest';
import { getShelterStage } from '../src/data/balanceConfig.ts';
import { SHELTER_BASE_STAGE_META } from '../src/client/render/shelterBaseModel.ts';
import {
  canLinkBuildings,
  demolishBuilding,
  toggleFacilityLink
} from '../src/shared/sim/shelterSim.ts';
import {
  createInitialShelterDefenseState,
  strikeShelterFish
} from '../src/shared/sim/shelterDefense.ts';
import {
  createInitialShelterState,
  createNewRoomSaveV2,
  migrateSaveData
} from '../src/shared/save/saveMigration.ts';
import type { BuildingKind, ShelterFishState } from '../src/shared/types.ts';

function addTestBuilding(
  shelter: ReturnType<typeof createInitialShelterState>,
  uid: string,
  kind: BuildingKind,
  gx: number,
  gz: number,
  level: 1 | 2 | 3 = 1
) {
  if (!shelter.tiles.some((t) => t.gx === gx && t.gz === gz)) {
    shelter.tiles.push({ gx, gz, hp: 100, maxHp: 100, tier: 1 });
  }
  shelter.buildings.push({
    uid,
    kind,
    gx,
    gz,
    level,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: 100,
    maxHp: 100
  });
}

function makeFish(uid: string, x: number, z: number, hp = 80): ShelterFishState {
  return {
    uid,
    kind: 'darter',
    x,
    y: 0.1,
    z,
    angle: 0,
    hp,
    maxHp: hp,
    speed: 1.5,
    targetGx: 0,
    targetGz: 0,
    biteCooldownSec: 1,
    biteFlashSec: 0,
    collisionRadius: 0.55,
    attackKind: 'bite',
    attackAnimSec: 0,
    scale: 1
  };
}

describe('Utility wiring, shelter strike & base stages', () => {
  it('connects and disconnects compatible power and water links and rejects invalid links', () => {
    const shelter = createInitialShelterState('WIRE01', false);
    addTestBuilding(shelter, 'turret_1', 'defense_turret', 1, 0);
    addTestBuilding(shelter, 'gen_1', 'pedal_generator', 0, 1);
    addTestBuilding(shelter, 'purifier_1', 'water_purifier', -1, 0);
    addTestBuilding(shelter, 'crop_1', 'crop_planter', 0, -1);

    const selfCheck = canLinkBuildings(shelter, 'gen_1', 'gen_1');
    expect(selfCheck.ok).toBe(false);

    const mismatch = canLinkBuildings(shelter, 'gen_1', 'crop_1');
    expect(mismatch.ok).toBe(false);

    const pwrCheck = canLinkBuildings(shelter, 'gen_1', 'turret_1');
    expect(pwrCheck.ok).toBe(true);
    expect(pwrCheck.kind).toBe('power');

    const pwrConn = toggleFacilityLink(shelter, 'gen_1', 'turret_1');
    expect(pwrConn).toMatchObject({ ok: true, action: 'connected', kind: 'power' });
    expect(shelter.links?.length).toBe(1);

    const waterConn = toggleFacilityLink(shelter, 'purifier_1', 'crop_1');
    expect(waterConn).toMatchObject({ ok: true, action: 'connected', kind: 'water' });
    expect(shelter.links?.length).toBe(2);

    // Toggling the same pair again disconnects cleanly.
    const pwrDisc = toggleFacilityLink(shelter, 'turret_1', 'gen_1');
    expect(pwrDisc).toMatchObject({ ok: true, action: 'disconnected', kind: 'power' });
    expect(shelter.links?.length).toBe(1);

    // Demolishing a linked building prunes remaining links to it.
    const dem = demolishBuilding(shelter, 'purifier_1');
    expect(dem.ok).toBe(true);
    expect(shelter.links?.length ?? 0).toBe(0);
  });

  it('damages nearby hostile fish via strikeShelterFish and scales with weapon level', () => {
    const shelter = createInitialShelterState('STRIKE01', false);
    expect(strikeShelterFish(shelter, 0, 0, 1).ok).toBe(false);

    const fish1 = makeFish('f1', 3, 2, 100);
    const fish2 = makeFish('f2', 3, 2, 100);
    const farFish = makeFish('f_far', 30, 30, 100);
    const def = createInitialShelterDefenseState();
    def.phase = 'WAVE';
    def.fish = [fish1, farFish];
    shelter.defense = def;

    const r1 = strikeShelterFish(shelter, 0, 0, 1);
    expect(r1.ok).toBe(true);
    expect((r1.damage ?? 0) > 0).toBe(true);
    expect(fish1.hp).toBeLessThan(100);
    expect(farFish.hp).toBe(100);

    def.fish = [fish2];
    const r3 = strikeShelterFish(shelter, 0, 0, 3);
    expect(r3.ok).toBe(true);
    expect((r3.damage ?? 0) > (r1.damage ?? 0)).toBe(true);
  });

  it('maps shelter progression & camp_core levels to 0-3 base visual stages', () => {
    const shelter = createInitialShelterState('STAGE01', false);
    expect(getShelterStage(shelter)).toBe(0);
    expect(SHELTER_BASE_STAGE_META[0].name).toBeTruthy();

    addTestBuilding(shelter, 'core_1', 'camp_core', 0, 0, 1);
    expect(getShelterStage(shelter)).toBe(1);

    shelter.progression.campLevel = 2;
    shelter.buildings[0].level = 2;
    expect(getShelterStage(shelter)).toBe(2);

    shelter.progression.campLevel = 3;
    shelter.buildings[0].level = 3;
    expect(getShelterStage(shelter)).toBe(3);
    expect(SHELTER_BASE_STAGE_META[3].name).toBeTruthy();
  });

  it('preserves valid facility links and filters malformed links during save migration', () => {
    const save = createNewRoomSaveV2('MIG01', false);
    save.shelter.links = [
      { id: 'lnk_1', kind: 'power', fromUid: 'a', toUid: 'b' },
      { id: 'bad', kind: 'unknown' as 'power', fromUid: 123 as unknown as string, toUid: 'b' }
    ];
    const migrated = migrateSaveData(JSON.parse(JSON.stringify(save)), 'MIG01');
    expect(migrated).not.toBeNull();
    expect(migrated?.shelter.links).toEqual([
      { id: 'lnk_1', kind: 'power', fromUid: 'a', toUid: 'b' }
    ]);
  });
});
