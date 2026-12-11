import { describe, expect, it, vi } from 'vitest';
import { computeAdjacency } from '../src/shared/config/adjacency.ts';
import { CAPTIVE_CONFIG } from '../src/shared/config/power.ts';
import { PROTOCOL_VERSION, parseClientMessage } from '../src/shared/protocol/messages.ts';
import {
  createInitialShelterState,
  createNewRoomSaveV2,
  migrateSaveData
} from '../src/shared/save/saveMigration.ts';
import {
  assignCaptiveToSalvage,
  captiveFitForSalvage,
  releaseCaptiveStandby,
  setAutoDispatch,
  stepCaptives,
  unassignCaptive
} from '../src/shared/sim/powerSystem.ts';
import type { CaptiveState, ShelterState } from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('AUTO01', false);
  sh.captives = [];
  return sh;
}

function addCaptive(sh: ShelterState, uid: string, over: Partial<CaptiveState> = {}): CaptiveState {
  const c: CaptiveState = {
    uid,
    name: uid,
    tier: 1,
    morale: 60,
    hunger: 20,
    stamina: 80,
    health: 100,
    disease: null,
    assignmentUid: null,
    workKind: null,
    capturedAtSec: 0,
    ...over
  };
  sh.captives.push(c);
  return c;
}

describe('Idle captives dispatch themselves', () => {
  it('sends a fit idle captive out to salvage and marks the trip as self-dispatched', () => {
    const sh = makeShelter();
    const c = addCaptive(sh, 'c1');
    stepCaptives(sh, 0.5, computeAdjacency(sh.buildings));
    expect(c.workKind).toBe('salvage');
    expect(c.autoSalvage).toBe(true);
    expect(c.salvageProgressSec).toBeGreaterThan(0);
  });

  it('keeps a tired, hungry or sick captive in the dormitory', () => {
    const sh = makeShelter();
    const tired = addCaptive(sh, 'tired', { stamina: 30 });
    const hungry = addCaptive(sh, 'hungry', { hunger: 90 });
    const sick = addCaptive(sh, 'sick', { disease: 'flu' });
    expect(captiveFitForSalvage(tired)).toBe(false);
    expect(captiveFitForSalvage(hungry)).toBe(false);
    expect(captiveFitForSalvage(sick)).toBe(false);
    stepCaptives(sh, 0.5, computeAdjacency(sh.buildings));
    expect(tired.workKind).toBeNull();
    expect(hungry.workKind).toBeNull();
    expect(sick.workKind).toBeNull();
  });

  it('lets the switch keep every idle captive in the dormitory', () => {
    const sh = makeShelter();
    const c = addCaptive(sh, 'c1');
    setAutoDispatch(sh, false);
    stepCaptives(sh, 0.5, computeAdjacency(sh.buildings));
    expect(c.workKind).toBeNull();
    setAutoDispatch(sh, true);
    stepCaptives(sh, 0.5, computeAdjacency(sh.buildings));
    expect(c.workKind).toBe('salvage');
  });

  it('respects an explicit standby order until the player releases it', () => {
    const sh = makeShelter();
    const c = addCaptive(sh, 'c1');
    expect(unassignCaptive(sh, 'c1').ok).toBe(true);
    expect(c.standby).toBe(true);
    stepCaptives(sh, 0.5, computeAdjacency(sh.buildings));
    expect(c.workKind).toBeNull();
    expect(releaseCaptiveStandby(sh, 'c1').ok).toBe(true);
    stepCaptives(sh, 0.5, computeAdjacency(sh.buildings));
    expect(c.workKind).toBe('salvage');
  });

  it('marks a manual salvage order as not self-dispatched', () => {
    const sh = makeShelter();
    const c = addCaptive(sh, 'c1', { standby: true, autoSalvage: true });
    expect(assignCaptiveToSalvage(sh, 'c1').ok).toBe(true);
    expect(c.autoSalvage).toBe(false);
    expect(c.standby).toBe(false);
  });

  it('still loses a self-dispatched captive at sea, at a lower rate than an ordered trip', () => {
    expect(CAPTIVE_CONFIG.autoSalvageDeathChance).toBeGreaterThan(0);
    expect(CAPTIVE_CONFIG.autoSalvageDeathChance).toBeLessThan(CAPTIVE_CONFIG.salvageDeathChance);
    const sh = makeShelter();
    addCaptive(sh, 'c1', { workKind: 'salvage', autoSalvage: true, salvageProgressSec: 41.95 });
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0);
    stepCaptives(sh, 0.1, computeAdjacency(sh.buildings));
    spy.mockRestore();
    expect(sh.captives.some((x) => x.uid === 'c1')).toBe(false);
  });

  it('brings a self-dispatched haul home to the storage', () => {
    const sh = makeShelter();
    addCaptive(sh, 'c1', { workKind: 'salvage', autoSalvage: true, salvageProgressSec: 41.95 });
    const before = sh.storage.reduce((n, s) => n + s.qty, 0);
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0.9);
    stepCaptives(sh, 0.1, computeAdjacency(sh.buildings));
    spy.mockRestore();
    const after = sh.storage.reduce((n, s) => n + s.qty, 0);
    expect(after).toBeGreaterThan(before);
  });

  it('accepts the switch without a captive uid and still requires one to release a standby', () => {
    const sw = parseClientMessage({
      type: 'CAPTIVE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'SET_AUTO_DISPATCH',
      enabled: false
    });
    expect(sw.ok).toBe(true);
    if (sw.ok && sw.msg.type === 'CAPTIVE_ACTION') {
      expect(sw.msg.captiveUid).toBeUndefined();
      expect(sw.msg.enabled).toBe(false);
    }
    expect(
      parseClientMessage({
        type: 'CAPTIVE_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'RELEASE_STANDBY'
      }).ok
    ).toBe(false);
    expect(
      parseClientMessage({
        type: 'CAPTIVE_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'RELEASE_STANDBY',
        captiveUid: 'c1'
      }).ok
    ).toBe(true);
  });

  it('keeps the switch and the captive flags through a save round-trip', () => {
    const save = createNewRoomSaveV2('AUTOSAVE');
    save.shelter.autoDispatch = false;
    save.shelter.captives.push({
      uid: 'cap_a',
      name: '自发甲',
      tier: 1,
      morale: 60,
      hunger: 20,
      assignmentUid: null,
      workKind: 'salvage',
      autoSalvage: true,
      standby: false,
      capturedAtSec: 0
    });
    const migrated = migrateSaveData(JSON.parse(JSON.stringify(save)), 'AUTOSAVE')!;
    expect(migrated.shelter.autoDispatch).toBe(false);
    expect(migrated.shelter.captives[0].autoSalvage).toBe(true);
    expect(migrated.shelter.captives[0].standby).toBe(false);
    // A save that predates the switch defaults to on.
    const legacy = createNewRoomSaveV2('AUTOLEGACY');
    delete (legacy.shelter as { autoDispatch?: boolean }).autoDispatch;
    const legacyMigrated = migrateSaveData(JSON.parse(JSON.stringify(legacy)), 'AUTOLEGACY')!;
    expect(legacyMigrated.shelter.autoDispatch).toBe(true);
  });
});
