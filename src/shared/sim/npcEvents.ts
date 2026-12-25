import {
  NPC_EVENTS,
  NPC_EVENT_CONFIG,
  NPC_QUESTLINES,
  NPC_QUEST_ORDER,
  findNpcEvent,
  type NpcEventDef,
  type NpcOptionDef,
  type NpcQuestStepDef
} from '../config/npcEvents.ts';
import type { NpcId, PlayerVitals, ShelterNpcState, ShelterState } from '../types.ts';
import {
  addItemToUnlimitedStacks,
  consumeRequiredItems,
  hasRequiredItems
} from './inventory.ts';

export function createInitialNpcState(): ShelterNpcState {
  return {
    nextEventSec: NPC_EVENT_CONFIG.firstDelaySec,
    activeEventId: null,
    activeRemainingSec: 0,
    completed: 0,
    lastEventId: null,
    questStep: {}
  };
}

export function normalizeNpcState(raw: unknown): ShelterNpcState {
  const base = createInitialNpcState();
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Partial<ShelterNpcState>;
  const active = findNpcEvent(typeof r.activeEventId === 'string' ? r.activeEventId : null);
  return {
    nextEventSec:
      typeof r.nextEventSec === 'number' && Number.isFinite(r.nextEventSec)
        ? Math.max(0, r.nextEventSec)
        : NPC_EVENT_CONFIG.firstDelaySec,
    activeEventId: active ? active.id : null,
    activeRemainingSec: active
      ? Math.max(
          1,
          Math.min(
            NPC_EVENT_CONFIG.activeDurationSec,
            typeof r.activeRemainingSec === 'number' && Number.isFinite(r.activeRemainingSec)
              ? r.activeRemainingSec
              : NPC_EVENT_CONFIG.activeDurationSec
          )
        )
      : 0,
    completed:
      typeof r.completed === 'number' && Number.isFinite(r.completed)
        ? Math.max(0, Math.floor(r.completed))
        : 0,
    lastEventId: typeof r.lastEventId === 'string' ? r.lastEventId : null,
    questStep: normalizeQuestStep(r.questStep)
  };
}

export function activeNpcEvent(shelter: ShelterState): NpcEventDef | undefined {
  return findNpcEvent(shelter.npcEvents?.activeEventId ?? null);
}

export function npcOptionAffordable(shelter: ShelterState, option: NpcOptionDef): boolean {
  return !option.cost || hasRequiredItems(shelter.storage, option.cost);
}

function scheduleNext(state: ShelterNpcState, rng: () => number): void {
  state.nextEventSec =
    NPC_EVENT_CONFIG.intervalMinSec +
    rng() * (NPC_EVENT_CONFIG.intervalMaxSec - NPC_EVENT_CONFIG.intervalMinSec);
}

function pickWeighted(candidates: readonly NpcEventDef[], rng: () => number): NpcEventDef {
  const total = candidates.reduce((n, e) => n + Math.max(0, e.weight), 0);
  if (total <= 0) return candidates[0];
  let roll = rng() * total;
  for (const e of candidates) {
    roll -= Math.max(0, e.weight);
    if (roll <= 0) return e;
  }
  return candidates[candidates.length - 1];
}

/** Steps the rotating NPC offer clock. Only runs in the shelter after the tutorial. */
export function stepNpcEvents(shelter: ShelterState, dt: number, rng: () => number = Math.random): void {
  if (!shelter.tutorial?.completed) return;
  if (!shelter.npcEvents) shelter.npcEvents = createInitialNpcState();
  const npc = shelter.npcEvents;
  if (npc.activeEventId) {
    npc.activeRemainingSec = Math.max(0, npc.activeRemainingSec - dt);
    if (npc.activeRemainingSec <= 0) {
      npc.activeEventId = null;
      scheduleNext(npc, rng);
    }
    return;
  }
  npc.nextEventSec = Math.max(0, npc.nextEventSec - dt);
  if (npc.nextEventSec > 0) return;
  const candidates = NPC_EVENTS.filter(
    (e) => e.id !== npc.lastEventId && (!e.onlyWithGoods || npcOptionAffordable(shelter, e.options[0]))
  );
  const event = pickWeighted(candidates.length > 0 ? candidates : NPC_EVENTS, rng);
  npc.activeEventId = event.id;
  npc.activeRemainingSec = NPC_EVENT_CONFIG.activeDurationSec;
  npc.lastEventId = event.id;
}

export interface NpcResolveResult {
  ok: boolean;
  reason?: string;
  text: string;
  success: boolean;
  rewards?: { itemId: string; qty: number }[];
  prankDamage?: number;
  /** Captain XP granted to the room (questline claims only). */
  xp?: number;
}

/**
 * Resolves the player's chosen option: validates and consumes the cost, rolls risk, grants
 * rewards/power/HP, then clears the offer and schedules the next NPC.
 */
export function resolveNpcOption(
  shelter: ShelterState,
  eventId: string,
  optionId: string,
  vitals: PlayerVitals,
  rng: () => number = Math.random
): NpcResolveResult {
  if (!shelter.npcEvents) shelter.npcEvents = createInitialNpcState();
  const npc = shelter.npcEvents;
  if (npc.activeEventId !== eventId) {
    return { ok: false, reason: '这个 NPC 已经离开了', text: '这个 NPC 已经离开了', success: false };
  }
  const event = findNpcEvent(eventId);
  const option = event?.options.find((o) => o.id === optionId);
  if (!event || !option) {
    return { ok: false, reason: '没有这个选项', text: '没有这个选项', success: false };
  }
  if (!npcOptionAffordable(shelter, option)) {
    return { ok: false, reason: '仓库里的物资不够', text: '仓库里的物资不够', success: false };
  }
  if (option.cost && option.cost.length > 0) {
    if (!consumeRequiredItems(shelter.storage, option.cost)) {
      return { ok: false, reason: '仓库里的物资不够', text: '仓库里的物资不够', success: false };
    }
  }

  const success = option.successChance === undefined || rng() < option.successChance;
  const rewards: { itemId: string; qty: number }[] = [];
  let text = option.resultText;
  let prankDamage: number | undefined;

  if (success) {
    for (const item of option.rewardItems ?? []) {
      addItemToUnlimitedStacks(shelter.storage, item.itemId, item.qty);
      rewards.push({ itemId: item.itemId, qty: item.qty });
    }
    if (option.powerCharge && option.powerCharge > 0) {
      shelter.power.charge = Math.min(100, shelter.power.charge + option.powerCharge);
    }
    if (option.hpDelta) {
      vitals.hp = Math.max(1, Math.min(vitals.maxHp, vitals.hp + option.hpDelta));
    }
  } else {
    text = option.failText ?? '事情没有按计划发展。';
    if (option.failHp) {
      prankDamage = Math.abs(option.failHp);
      vitals.hp = Math.max(1, vitals.hp - prankDamage);
    }
    for (const item of option.failItems ?? []) {
      addItemToUnlimitedStacks(shelter.storage, item.itemId, item.qty);
      rewards.push({ itemId: item.itemId, qty: item.qty });
    }
  }

  npc.activeEventId = null;
  npc.activeRemainingSec = 0;
  npc.completed += 1;
  scheduleNext(npc, rng);
  return { ok: true, text, success, rewards, prankDamage };
}

// ---------------------------------------------------------------------------
// NPC questlines: one three-step chain per NPC, claimed in order.
// ---------------------------------------------------------------------------

export const NPC_QUEST_EVENT_PREFIX = 'quest:';

export function npcQuestEventId(npcId: NpcId): string {
  return `${NPC_QUEST_EVENT_PREFIX}${npcId}`;
}

export function parseNpcQuestEventId(eventId: string | null | undefined): NpcId | null {
  if (typeof eventId !== 'string' || !eventId.startsWith(NPC_QUEST_EVENT_PREFIX)) return null;
  const id = eventId.slice(NPC_QUEST_EVENT_PREFIX.length) as NpcId;
  return NPC_QUEST_ORDER.includes(id) ? id : null;
}

function normalizeQuestStep(raw: unknown): Partial<Record<NpcId, number>> {
  const out: Partial<Record<NpcId, number>> = {};
  if (typeof raw !== 'object' || raw === null) return out;
  const r = raw as Record<string, unknown>;
  for (const npc of NPC_QUEST_ORDER) {
    const v = r[npc];
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[npc] = Math.max(0, Math.min(NPC_QUESTLINES[npc].length, Math.floor(v)));
    }
  }
  return out;
}

/** How many steps of this NPC questline are already claimed (clamped to the chain length). */
export function npcQuestStepIndex(shelter: ShelterState, npcId: NpcId): number {
  const raw = shelter.npcEvents?.questStep?.[npcId];
  const total = NPC_QUESTLINES[npcId].length;
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.max(0, Math.min(total, Math.floor(raw)))
    : 0;
}

export function currentNpcQuestStep(shelter: ShelterState, npcId: NpcId): NpcQuestStepDef | undefined {
  return NPC_QUESTLINES[npcId][npcQuestStepIndex(shelter, npcId)];
}

/** True when a finished, standing building satisfies the step requirement. */
export function npcQuestBuildingMet(shelter: ShelterState, step: NpcQuestStepDef): boolean {
  const need = step.needsBuilding;
  if (!need) return true;
  const minLevel = need.level ?? 1;
  return shelter.buildings.some(
    (b) =>
      b.kind === need.kind &&
      b.level >= minLevel &&
      b.hp > 0 &&
      (b.constructionSec ?? 0) <= 0
  );
}

export function npcQuestStepAffordable(shelter: ShelterState, step: NpcQuestStepDef): boolean {
  if (!npcQuestBuildingMet(shelter, step)) return false;
  return !step.cost || hasRequiredItems(shelter.storage, step.cost);
}

export interface NpcQuestView {
  npc: NpcId;
  stepIndex: number;
  total: number;
  step: NpcQuestStepDef;
  buildingMet: boolean;
  affordable: boolean;
}

/** Every NPC whose questline still has an unclaimed step, in display order. */
export function openNpcQuests(shelter: ShelterState): NpcQuestView[] {
  const out: NpcQuestView[] = [];
  for (const npc of NPC_QUEST_ORDER) {
    const total = NPC_QUESTLINES[npc].length;
    const stepIndex = npcQuestStepIndex(shelter, npc);
    if (stepIndex >= total) continue;
    const step = NPC_QUESTLINES[npc][stepIndex];
    out.push({
      npc,
      stepIndex,
      total,
      step,
      buildingMet: npcQuestBuildingMet(shelter, step),
      affordable: npcQuestStepAffordable(shelter, step)
    });
  }
  return out;
}

/**
 * Claims the current step of an NPC questline: validates the building/item requirement,
 * consumes the cost, grants the rewards and advances the chain by one step.
 */
export function claimNpcQuestStep(shelter: ShelterState, npcId: NpcId): NpcResolveResult {
  if (!shelter.npcEvents) shelter.npcEvents = createInitialNpcState();
  const npc = shelter.npcEvents;
  if (!npc.questStep) npc.questStep = {};
  const total = NPC_QUESTLINES[npcId].length;
  const stepIndex = npcQuestStepIndex(shelter, npcId);
  if (stepIndex >= total) {
    return { ok: false, reason: '这条委托已经全部完成', text: '这条委托已经全部完成', success: false };
  }
  const step = NPC_QUESTLINES[npcId][stepIndex];
  if (!npcQuestBuildingMet(shelter, step)) {
    return { ok: false, reason: '还缺一座对应的建筑', text: '还缺一座对应的建筑', success: false };
  }
  if (step.cost && step.cost.length > 0 && !consumeRequiredItems(shelter.storage, step.cost)) {
    return { ok: false, reason: '仓库里的物资不够', text: '仓库里的物资不够', success: false };
  }
  const rewards: { itemId: string; qty: number }[] = [];
  for (const item of step.rewardItems ?? []) {
    addItemToUnlimitedStacks(shelter.storage, item.itemId, item.qty);
    rewards.push({ itemId: item.itemId, qty: item.qty });
  }
  npc.questStep[npcId] = stepIndex + 1;
  return { ok: true, text: step.resultText, success: true, rewards, xp: step.rewardXp };
}
