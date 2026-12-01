import { describe, expect, it } from 'vitest';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  placeBarricade,
  placeBuilding,
  placeWall
} from '../src/shared/sim/shelterSim.ts';
import type { ShelterState } from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('WALL23');
  sh.storage.push(
    { itemId: 'driftwood', qty: 200 },
    { itemId: 'polymer_scrap', qty: 200 },
    { itemId: 'scrap_alloy', qty: 200 }
  );
  return sh;
}

describe('wall and building overlap rules', () => {
  it('cannot build a wall on any cell of the 2x2 camp', () => {
    const sh = makeShelter();
    expect(placeBuilding(sh, 'camp_core', -2, -2).ok).toBe(true);
    expect(placeWall(sh, 'scrap_seawall', -2, -2, 'W').ok).toBe(false);
    expect(placeWall(sh, 'scrap_seawall', -1, -1, 'S').ok).toBe(false);
  });

  it('cannot build on a cell that already has a wall', () => {
    const sh = makeShelter();
    expect(placeWall(sh, 'scrap_seawall', 1, 1, 'S').ok).toBe(true);
    expect(placeBuilding(sh, 'storage_chest', 1, 1).ok).toBe(false);
    expect(placeBuilding(sh, 'camp_core', 0, 0).ok).toBe(false);
  });

  it('cannot place a wall or barricade on an existing building', () => {
    const sh = makeShelter();
    expect(placeBuilding(sh, 'camp_core', -2, -2).ok).toBe(true);
    expect(placeWall(sh, 'scrap_seawall', -1, -1, 'S').ok).toBe(false);
    expect(placeBarricade(sh, -2, -2, 'W').ok).toBe(false);
  });

  it('cannot attach a barricade to a wall cell', () => {
    const sh = makeShelter();
    expect(placeWall(sh, 'scrap_seawall', 1, 1, 'S').ok).toBe(true);
    expect(placeBarricade(sh, 1, 1, 'S').ok).toBe(false);
  });
});
