import { describe, expect, it } from 'vitest';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { ITEMS } from '../src/shared/config/items.ts';
import { NPC_QUESTLINES, NPC_QUEST_ORDER } from '../src/shared/config/npcEvents.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import {
  claimNpcQuestStep,
  createInitialNpcState,
  currentNpcQuestStep,
  normalizeNpcState,
  npcQuestEventId,
  npcQuestStepAffordable,
  openNpcQuests,
  parseNpcQuestEventId
} from '../src/shared/sim/npcEvents.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import type { BuildingKind, ShelterState } from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('QUEST01', false);
  sh.tutorial.completed = true;
  sh.storage = [];
  return sh;
}

function addBuilding(
  sh: ShelterState,
  kind: BuildingKind,
  level: 1 | 2 | 3 = 1,
  constructionSec = 0
): void {
  sh.buildings.push({
    uid: `b_${sh.buildings.length + 1}`,
    kind,
    gx: 0,
    gz: 0,
    level,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: 100,
    maxHp: 100,
    constructionSec
  });
}

describe('NPC questlines · three steps per NPC', () => {
  it('gives every NPC a three-step chain with valid items and buildings', () => {
    expect(NPC_QUEST_ORDER).toEqual(['lao_sui', 'tao_shen', 'cen_jie', 'a_wei']);
    const ids = new Set<string>();
    for (const npc of NPC_QUEST_ORDER) {
      const steps = NPC_QUESTLINES[npc];
      expect(steps.length).toBe(3);
      for (const step of steps) {
        expect(ids.has(step.id)).toBe(false);
        ids.add(step.id);
        expect(step.rewardXp).toBeGreaterThan(0);
        expect((step.cost?.length ?? 0) + (step.needsBuilding ? 1 : 0)).toBeGreaterThan(0);
        for (const stack of [...(step.cost ?? []), ...(step.rewardItems ?? [])]) {
          expect(ITEMS[stack.itemId]).toBeDefined();
          expect(stack.qty).toBeGreaterThan(0);
        }
        if (step.needsBuilding) expect(BUILDINGS[step.needsBuilding.kind]).toBeDefined();
      }
    }
    expect(ids.size).toBe(12);
  });

  it('claims an item step: consumes the cost, grants rewards and advances the chain', () => {
    const sh = makeShelter();
    sh.storage = [{ itemId: 'raw_fish', qty: 5 }];
    const res = claimNpcQuestStep(sh, 'lao_sui');
    expect(res.ok).toBe(true);
    expect(res.xp).toBe(30);
    expect(countItemInStacks(sh.storage, 'raw_fish')).toBe(1);
    expect(countItemInStacks(sh.storage, 'dried_fish')).toBe(4);
    expect(sh.npcEvents.questStep?.lao_sui).toBe(1);
    expect(currentNpcQuestStep(sh, 'lao_sui')?.id).toBe('sui_q2');
  });

  it('refuses an unaffordable step without consuming anything', () => {
    const sh = makeShelter();
    sh.storage = [{ itemId: 'raw_fish', qty: 2 }];
    const res = claimNpcQuestStep(sh, 'lao_sui');
    expect(res.ok).toBe(false);
    expect(countItemInStacks(sh.storage, 'raw_fish')).toBe(2);
    expect(sh.npcEvents.questStep?.lao_sui ?? 0).toBe(0);
  });

  it('gates a building step on a finished building', () => {
    const sh = makeShelter();
    sh.storage = [{ itemId: 'raw_fish', qty: 4 }];
    expect(claimNpcQuestStep(sh, 'lao_sui').ok).toBe(true);
    addBuilding(sh, 'salt_rack', 1, 30);
    expect(npcQuestStepAffordable(sh, NPC_QUESTLINES.lao_sui[1])).toBe(false);
    expect(claimNpcQuestStep(sh, 'lao_sui').ok).toBe(false);
    addBuilding(sh, 'salt_rack', 1, 0);
    const res = claimNpcQuestStep(sh, 'lao_sui');
    expect(res.ok).toBe(true);
    expect(countItemInStacks(sh.storage, 'sea_salt')).toBe(6);
  });

  it('requires the minimum building level (阿蔚 step 3 needs a Lv.2 turret)', () => {
    const sh = makeShelter();
    sh.npcEvents.questStep = { a_wei: 2 };
    addBuilding(sh, 'defense_turret', 1);
    expect(claimNpcQuestStep(sh, 'a_wei').ok).toBe(false);
    addBuilding(sh, 'defense_turret', 2);
    const res = claimNpcQuestStep(sh, 'a_wei');
    expect(res.ok).toBe(true);
    expect(countItemInStacks(sh.storage, 'industrial_core')).toBe(1);
    expect(res.xp).toBe(160);
  });

  it('finishes a chain after three claims and drops it from the open list', () => {
    const sh = makeShelter();
    sh.storage = [
      { itemId: 'raw_fish', qty: 4 },
      { itemId: 'sea_salt', qty: 4 },
      { itemId: 'dried_fish', qty: 4 }
    ];
    addBuilding(sh, 'salt_rack');
    expect(openNpcQuests(sh).map((q) => q.npc)).toContain('lao_sui');
    expect(claimNpcQuestStep(sh, 'lao_sui').ok).toBe(true);
    expect(claimNpcQuestStep(sh, 'lao_sui').ok).toBe(true);
    expect(claimNpcQuestStep(sh, 'lao_sui').ok).toBe(true);
    expect(sh.npcEvents.questStep?.lao_sui).toBe(3);
    expect(currentNpcQuestStep(sh, 'lao_sui')).toBeUndefined();
    expect(openNpcQuests(sh).map((q) => q.npc)).not.toContain('lao_sui');
    expect(claimNpcQuestStep(sh, 'lao_sui').ok).toBe(false);
    expect(countItemInStacks(sh.storage, 'sealed_crate')).toBe(1);
  });

  it('maps quest event ids and rejects everything else', () => {
    expect(npcQuestEventId('cen_jie')).toBe('quest:cen_jie');
    expect(parseNpcQuestEventId('quest:cen_jie')).toBe('cen_jie');
    expect(parseNpcQuestEventId('quest:nobody')).toBeNull();
    expect(parseNpcQuestEventId('sui_fish')).toBeNull();
    expect(parseNpcQuestEventId(undefined)).toBeNull();
  });

  it('normalizes quest progress from old or broken saves', () => {
    expect(createInitialNpcState().questStep).toEqual({});
    expect(normalizeNpcState(undefined).questStep).toEqual({});
    const restored = normalizeNpcState({
      nextEventSec: 30,
      activeEventId: null,
      activeRemainingSec: 0,
      completed: 0,
      lastEventId: null,
      questStep: { lao_sui: 2, tao_shen: 99, cen_jie: -4, a_wei: 'x', bogus: 3 }
    });
    expect(restored.questStep).toEqual({ lao_sui: 2, tao_shen: 3, cen_jie: 0 });
  });

  it('awards room XP through the authoritative NPC_ACTION handler', () => {
    const sent: Array<{ pid: string; msg: ServerMessage }> = [];
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: (pid, msg) => sent.push({ pid, msg }),
      nowMsFn: () => 1_700_000_000_000
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'quest-token',
      playerName: '委托测试员',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const room = core.getRoomSave(core.getSession(pid)!.roomCode)!;
    room.shelter.tutorial.completed = true;
    room.shelter.storage.push({ itemId: 'raw_fish', qty: 4 });
    const xpBefore = room.shelter.progression.totalXp;
    core.handleRawPacket(pid, {
      type: 'NPC_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      eventId: 'quest:lao_sui',
      optionId: 'claim'
    });
    expect(room.shelter.npcEvents.questStep?.lao_sui).toBe(1);
    expect(room.shelter.progression.totalXp).toBe(xpBefore + 30);
    expect(sent.some((n) => n.msg.type === 'EVENT_NOTICE' && n.msg.text.includes('老隋'))).toBe(true);
    core.handleRawPacket(pid, {
      type: 'NPC_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      eventId: 'quest:lao_sui',
      optionId: 'accept'
    });
    expect(room.shelter.npcEvents.questStep?.lao_sui).toBe(1);
  });
});
