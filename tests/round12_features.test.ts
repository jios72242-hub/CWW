import { describe, expect, it } from 'vitest';
import {
  PIRATE_FACTIONS,
  PIRATE_SPAWN_CONFIG,
  PIRATE_TIERS
} from '../src/shared/config/threatsAndWeather.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { createInitialShelterState, migrateSaveData, createNewRoomSaveV2 } from '../src/shared/save/saveMigration.ts';
import { stepPiratesAi } from '../src/shared/sim/pirateAi.ts';
import { stepShelterTick } from '../src/shared/sim/shelterSim.ts';
import type { PirateState, ProjectileState, ReturnBeaconState } from '../src/shared/types.ts';

function makePirate(uid: string, faction: PirateState['faction'], x: number, z: number): PirateState {
  return {
    uid,
    tier: 1,
    name: `${PIRATE_FACTIONS[faction].shortName}·测试艇`,
    faction,
    aiState: 'PATROL',
    x,
    z,
    homeX: x,
    homeZ: z,
    vx: 0,
    vz: 0,
    facingAngle: 0,
    hp: 60,
    maxHp: 60,
    targetPlayerId: null,
    targetPirateUid: null,
    attackCooldownSec: 0,
    stateTimerSec: 0
  };
}

const beacons: ReturnBeaconState[] = [
  { teamId: 'T1', name: '安全圈', x: 0, z: 0, safeRadius: 8, interactRadius: 4, color: '#fff' }
];

describe('Round 12 · sea factions and early-game calm', () => {
  it('ships two distinct pirate factions and a smaller fleet', () => {
    expect(Object.keys(PIRATE_FACTIONS).sort()).toEqual(['rust_fleet', 'salt_crew']);
    expect(PIRATE_SPAWN_CONFIG.targetMaxPirates).toBe(6);
    expect(PIRATE_TIERS[1].attackDamage).toBeLessThan(12);
    expect(PIRATE_TIERS[3].attackDamage).toBeLessThan(25);
  });

  it('lets rival factions acquire and fire at each other', () => {
    const pirates = [
      makePirate('salt1', 'salt_crew', 0, 0),
      makePirate('rust1', 'rust_fleet', 10, 0)
    ];
    const projectiles: ProjectileState[] = [];
    for (let i = 0; i < 16; i++) {
      stepPiratesAi({
        pirates,
        players: [],
        beacons,
        projectiles,
        dt: 0.1,
        rng: { range: () => 0.5, pickWeighted: () => PIRATE_TIERS[1].drops[0], int: () => 1 } as never,
        allocUid: (prefix) => `${prefix}_${i}`
      });
    }
    expect(pirates.some((p) => p.targetPirateUid)).toBe(true);
    expect(projectiles.some((p) => p.isPirate && p.faction && p.ownerId)).toBe(true);
  });

  it('does not damage factions with their own projectiles in the AI target picker', () => {
    const pirates = [
      makePirate('salt1', 'salt_crew', 0, 0),
      makePirate('salt2', 'salt_crew', 6, 0)
    ];
    const projectiles: ProjectileState[] = [];
    stepPiratesAi({
      pirates,
      players: [],
      beacons,
      projectiles,
      dt: 0.1,
      rng: { range: () => 0.5, pickWeighted: () => PIRATE_TIERS[1].drops[0], int: () => 1 } as never,
      allocUid: (prefix) => prefix
    });
    expect(projectiles).toHaveLength(0);
    expect(pirates.every((p) => p.targetPirateUid === null)).toBe(true);
  });

  it('keeps random storm lightning off the first raid', () => {
    const shelter = createInitialShelterState('EARLY001');
    shelter.weatherPhase = 'STORM_ACTIVE';
    shelter.weatherTimerSec = 999;
    shelter.totalRaidsCompleted = 0;
    shelter.power.nextLightningSec = 0;
    stepShelterTick(shelter, 0.1, { defense: true });
    expect(shelter.power.lightningSeq).toBe(0);

    shelter.totalRaidsCompleted = 1;
    shelter.power.nextLightningSec = 0;
    stepShelterTick(shelter, 0.1, { defense: true });
    expect(shelter.power.lightningSeq).toBe(1);
  });

  it('deletes a room save through the shared save store', () => {
    const store = new MemorySaveStore();
    const save = createNewRoomSaveV2('DEL001');
    store.saveRoom(save);
    expect(store.loadRoom('DEL001')).not.toBeNull();
    store.deleteRoom?.('DEL001');
    expect(store.loadRoom('DEL001')).toBeNull();
    expect(migrateSaveData(JSON.parse(JSON.stringify(save)), 'DEL001')?.roomCode).toBe('DEL001');
  });
});
