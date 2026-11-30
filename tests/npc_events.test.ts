import { describe, expect, it } from 'vitest';
import { NPC_EVENT_CONFIG } from '../src/shared/config/npcEvents.ts';
import { PROTOCOL_VERSION, parseClientMessage } from '../src/shared/protocol/messages.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  createInitialNpcState,
  normalizeNpcState,
  resolveNpcOption,
  stepNpcEvents
} from '../src/shared/sim/npcEvents.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import type { ShelterState } from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('NPC001');
  sh.tutorial.completed = true;
  sh.storage = [
    { itemId: 'raw_fish', qty: 8 },
    { itemId: 'driftwood', qty: 30 },
    { itemId: 'sea_greens', qty: 8 },
    { itemId: 'copper_coil', qty: 6 },
    { itemId: 'titanium_frame', qty: 3 },
    { itemId: 'blueprint_chip', qty: 2 }
  ];
  return sh;
}

function activate(sh: ShelterState, eventId: string): void {
  sh.npcEvents = {
    ...createInitialNpcState(),
    activeEventId: eventId,
    activeRemainingSec: NPC_EVENT_CONFIG.activeDurationSec,
    lastEventId: eventId
  };
}

describe('Module 5 · NPC event rotation', () => {
  it('spawns one timed offer after the first delay and does not stack offers', () => {
    const sh = makeShelter();
    stepNpcEvents(sh, 10, () => 0.5);
    expect(sh.npcEvents.activeEventId).toBeNull();
    stepNpcEvents(sh, NPC_EVENT_CONFIG.firstDelaySec, () => 0.5);
    expect(sh.npcEvents.activeEventId).not.toBeNull();
    expect(sh.npcEvents.activeRemainingSec).toBe(NPC_EVENT_CONFIG.activeDurationSec);
    const id = sh.npcEvents.activeEventId;
    stepNpcEvents(sh, 30, () => 0.5);
    expect(sh.npcEvents.activeEventId).toBe(id);
    expect(sh.npcEvents.activeRemainingSec).toBeLessThan(NPC_EVENT_CONFIG.activeDurationSec);
  });

  it('expires an ignored offer and schedules the next one', () => {
    const sh = makeShelter();
    activate(sh, 'sui_fish');
    sh.npcEvents.activeRemainingSec = 0.02;
    stepNpcEvents(sh, 0.05, () => 0.5);
    expect(sh.npcEvents.activeEventId).toBeNull();
    expect(sh.npcEvents.nextEventSec).toBeGreaterThanOrEqual(NPC_EVENT_CONFIG.intervalMinSec);
  });

  it('trades fish with 老隋, consumes the cost and clears the card', () => {
    const sh = makeShelter();
    activate(sh, 'sui_fish');
    const res = resolveNpcOption(sh, 'sui_fish', 'accept', {
      hp: 100,
      maxHp: 100,
      hunger: 80,
      maxHunger: 100,
      thirst: 80,
      maxThirst: 100,
      stamina: 100,
      maxStamina: 100,
      oxygen: 100,
      maxOxygen: 100
    });
    expect(res.ok).toBe(true);
    expect(res.success).toBe(true);
    expect(countItemInStacks(sh.storage, 'raw_fish')).toBe(2);
    expect(countItemInStacks(sh.storage, 'scrap_alloy')).toBe(5);
    expect(countItemInStacks(sh.storage, 'dried_fish')).toBe(2);
    expect(sh.npcEvents.activeEventId).toBeNull();
    expect(sh.npcEvents.completed).toBe(1);
    expect(sh.npcEvents.nextEventSec).toBeGreaterThanOrEqual(NPC_EVENT_CONFIG.intervalMinSec);
  });

  it('refuses unaffordable trades without consuming anything', () => {
    const sh = makeShelter();
    sh.storage = [{ itemId: 'raw_fish', qty: 1 }];
    activate(sh, 'sui_fish');
    const res = resolveNpcOption(sh, 'sui_fish', 'accept', {
      hp: 100,
      maxHp: 100,
      hunger: 80,
      maxHunger: 100,
      thirst: 80,
      maxThirst: 100,
      stamina: 100,
      maxStamina: 100,
      oxygen: 100,
      maxOxygen: 100
    });
    expect(res.ok).toBe(false);
    expect(countItemInStacks(sh.storage, 'raw_fish')).toBe(1);
    expect(sh.npcEvents.activeEventId).toBe('sui_fish');
  });

  it('rolls the risky 岑姐 deal into success or a crab bite', () => {
    const vitals = {
      hp: 100,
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
    const successShelter = makeShelter();
    activate(successShelter, 'cen_risk');
    const success = resolveNpcOption(successShelter, 'cen_risk', 'accept', { ...vitals }, () => 0.1);
    expect(success.success).toBe(true);
    expect(countItemInStacks(successShelter.storage, 'sealed_crate')).toBe(1);
    expect(countItemInStacks(successShelter.storage, 'copper_coil')).toBe(3);

    const failShelter = makeShelter();
    activate(failShelter, 'cen_risk');
    const fail = resolveNpcOption(failShelter, 'cen_risk', 'accept', { ...vitals }, () => 0.99);
    expect(fail.success).toBe(false);
    expect(fail.prankDamage).toBe(6);
    expect(countItemInStacks(failShelter.storage, 'sealed_crate')).toBe(0);
  });

  it('normalizes an old save without NPC state', () => {
    const state = normalizeNpcState(undefined);
    expect(state.activeEventId).toBeNull();
    expect(state.nextEventSec).toBe(NPC_EVENT_CONFIG.firstDelaySec);
    const restored = normalizeNpcState({
      nextEventSec: 30,
      activeEventId: 'tao_crate',
      activeRemainingSec: 20,
      completed: 2,
      lastEventId: 'tao_crate'
    });
    expect(restored.activeEventId).toBe('tao_crate');
    expect(restored.activeRemainingSec).toBe(20);
    expect(normalizeNpcState({ activeEventId: 'not-a-real-event' }).activeEventId).toBeNull();
  });

  it('parses NPC_ACTION messages', () => {
    const ok = parseClientMessage({
      type: 'NPC_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      eventId: 'sui_fish',
      optionId: 'accept'
    });
    expect(ok.ok).toBe(true);
    const bad = parseClientMessage({
      type: 'NPC_ACTION',
      protocolVersion: PROTOCOL_VERSION
    });
    expect(bad.ok).toBe(false);
  });
});
