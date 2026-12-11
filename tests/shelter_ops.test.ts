import { describe, expect, it } from 'vitest';
import { previewAdjacency } from '../src/shared/config/adjacency.ts';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { PROTOCOL_VERSION, parseClientMessage, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import {
  FEED_ALL_HUNGER_MIN,
  feedAllCaptives,
  planFeedAll,
  planRepairAll,
  repairAllShelter
} from '../src/shared/sim/shelterOps.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import type { BuildingKind, CaptiveState, PlacedBuilding, ShelterState } from '../src/shared/types.ts';

function makeShelter(): ShelterState {
  const shelter = createInitialShelterState('OPS01', false);
  shelter.tutorial.completed = true;
  shelter.storage = [];
  return shelter;
}

function addBuilding(
  shelter: ShelterState,
  kind: BuildingKind,
  gx: number,
  gz: number,
  level: 1 | 2 | 3 = 1
): PlacedBuilding {
  const b: PlacedBuilding = {
    uid: `b_${kind}_${gx}_${gz}`,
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

function addCaptive(shelter: ShelterState, uid: string, morale: number, hunger: number): CaptiveState {
  const c: CaptiveState = {
    uid,
    name: uid,
    tier: 1,
    morale,
    hunger,
    assignmentUid: null,
    workKind: null,
    capturedAtSec: 0
  };
  shelter.captives.push(c);
  return c;
}

function makeCore() {
  const sent: Array<{ pid: string; msg: ServerMessage }> = [];
  const core = new AuthoritativeServerCore({
    store: new MemorySaveStore(),
    sender: (pid, msg) => sent.push({ pid, msg }),
    nowMsFn: () => 1_700_000_000_000
  });
  const pid = core.handleRawPacket(null, {
    type: 'HELLO',
    protocolVersion: PROTOCOL_VERSION,
    authToken: 'ops-server-token',
    playerName: '运维测试员',
    avatar: 'orange_diver',
    createRoom: true
  })!;
  const session = core.getSession(pid)!;
  return { core, sent, pid, session, shelter: core.getRoomSave(session.roomCode)!.shelter };
}

describe('One-click base maintenance (P3-8)', () => {
  it('plans damaged tiles and walls most-damaged-first with a merged cost', () => {
    const shelter = makeShelter();
    shelter.tiles = [
      { gx: 0, gz: 0, tier: 1, hp: 100, maxHp: 100 },
      { gx: 1, gz: 0, tier: 1, hp: 60, maxHp: 100 },
      { gx: 2, gz: 0, tier: 1, hp: 20, maxHp: 100 }
    ];
    shelter.walls = [
      { uid: 'w1', kind: 'scrap_seawall', gx: 3, gz: 0, side: 'S', level: 1, hp: 50, maxHp: 100 },
      { uid: 'w2', kind: 'barrel_wall', gx: 4, gz: 0, side: 'S', level: 1, hp: 90, maxHp: 100 }
    ];
    const plan = planRepairAll(shelter);
    expect(plan.total).toBe(4);
    expect(plan.targets.map((t) => (t.kind === 'tile' ? t.tile!.gx : t.wall!.uid))).toEqual([
      2,
      'w1',
      1,
      'w2'
    ]);
    expect(plan.cost).toEqual(
      expect.arrayContaining([
        { itemId: 'driftwood', qty: 4 },
        { itemId: 'scrap_alloy', qty: 2 }
      ])
    );
    expect(plan.cost).toHaveLength(2);
    expect(plan.affordable).toBe(0);
  });

  it('repairs only what the storage can fund and reports the real spend', () => {
    const shelter = makeShelter();
    shelter.tiles = [
      { gx: 0, gz: 0, tier: 1, hp: 10, maxHp: 100 },
      { gx: 1, gz: 0, tier: 1, hp: 20, maxHp: 100 },
      { gx: 2, gz: 0, tier: 1, hp: 30, maxHp: 100 }
    ];
    shelter.walls = [
      { uid: 'w1', kind: 'barrel_wall', gx: 3, gz: 0, side: 'S', level: 1, hp: 10, maxHp: 100 }
    ];
    // Tiles need 1 driftwood each, the barrel wall needs 2 scrap alloy: only two tiles fit.
    shelter.storage = [
      { itemId: 'driftwood', qty: 2 },
      { itemId: 'scrap_alloy', qty: 1 }
    ];
    const plan = planRepairAll(shelter);
    expect(plan.affordable).toBe(2);

    const r = repairAllShelter(shelter);
    expect(r.ok).toBe(true);
    expect(r.repairedTiles).toBe(2);
    expect(r.repairedWalls).toBe(0);
    expect(r.skipped).toBe(2);
    expect(r.cost).toEqual([{ itemId: 'driftwood', qty: 2 }]);
    expect(shelter.tiles[0].hp).toBe(100);
    expect(shelter.tiles[1].hp).toBe(100);
    expect(shelter.tiles[2].hp).toBe(30);
    expect(shelter.walls[0].hp).toBe(10);
    expect(countItemInStacks(shelter.storage, 'driftwood')).toBe(0);
  });

  it('is a harmless no-op when nothing is damaged', () => {
    const shelter = makeShelter();
    shelter.tiles = [{ gx: 0, gz: 0, tier: 1, hp: 100, maxHp: 100 }];
    shelter.storage = [{ itemId: 'driftwood', qty: 5 }];
    const r = repairAllShelter(shelter);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('没有需要修补');
    expect(countItemInStacks(shelter.storage, 'driftwood')).toBe(5);
  });

  it('plans a one-click feed for hungry or low-morale captives only', () => {
    const shelter = makeShelter();
    addCaptive(shelter, 'full', 80, 10);
    addCaptive(shelter, 'hungry', 70, FEED_ALL_HUNGER_MIN + 5);
    addCaptive(shelter, 'sad', 25, 20);
    shelter.storage = [{ itemId: 'sea_greens', qty: 1 }];
    const plan = planFeedAll(shelter);
    // The miserable one needs food more (low morale outranks a moderately full belly).
    expect(plan.uids).toEqual(['sad', 'hungry']);
    expect(plan.foodAvailable).toBe(1);
    expect(plan.feedable).toBe(1);

    const r = feedAllCaptives(shelter);
    expect(r.ok).toBe(true);
    expect(r.fed).toBe(1);
    expect(r.skipped).toBe(1);
    expect(r.cost).toEqual([{ itemId: 'sea_greens', qty: 1 }]);
    const sad = shelter.captives.find((c) => c.uid === 'sad')!;
    expect(sad.hunger).toBe(0);
    expect(sad.morale).toBe(60);
    const hungry = shelter.captives.find((c) => c.uid === 'hungry')!;
    expect(hungry.hunger).toBe(FEED_ALL_HUNGER_MIN + 5);
    expect(countItemInStacks(shelter.storage, 'sea_greens')).toBe(0);
  });

  it('refuses to feed when the storage has no suitable food', () => {
    const shelter = makeShelter();
    addCaptive(shelter, 'hungry', 60, 90);
    shelter.storage = [{ itemId: 'driftwood', qty: 20 }];
    const r = feedAllCaptives(shelter);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('没有可以投喂的食物');
    expect(shelter.captives[0].hunger).toBe(90);
  });
});

describe('Adjacency placement preview (P3-8)', () => {
  it('lists the combos a facility would trigger on a cell', () => {
    const shelter = makeShelter();
    addBuilding(shelter, 'crop_planter', 1, 0);
    addBuilding(shelter, 'megaphone', 0, 1);
    addBuilding(shelter, 'golden_toilet', -1, 0);
    addBuilding(shelter, 'salt_rack', 5, 5);
    const hits = previewAdjacency(shelter.buildings, 'golden_toilet', 1, 0, 0);
    expect(hits.map((h) => h.rule.id)).toEqual(['organic_fertilizer']);
    expect(hits[0].selfIsSource).toBe(true);
    expect(hits[0].partner.kind).toBe('crop_planter');
    expect(hits[0].needsLevel).toBeNull();
    // The receiving side works too: a planter dropped between a toilet and a megaphone gets both.
    const planterHits = previewAdjacency(shelter.buildings, 'crop_planter', 1, 0, 0);
    expect(planterHits.map((h) => h.rule.id).sort()).toEqual(['disco_crops', 'organic_fertilizer']);
    expect(planterHits.every((h) => !h.selfIsSource)).toBe(true);
  });

  it('flags combos that are still gated by the source level', () => {
    const shelter = makeShelter();
    addBuilding(shelter, 'salt_rack', 1, 0);
    const lv1 = previewAdjacency(shelter.buildings, 'defense_turret', 1, 0, 0);
    expect(lv1).toHaveLength(1);
    expect(lv1[0].rule.id).toBe('wind_dry');
    expect(lv1[0].needsLevel).toBe(2);
    const lv2 = previewAdjacency(shelter.buildings, 'defense_turret', 2, 0, 0);
    expect(lv2).toHaveLength(1);
    expect(lv2[0].needsLevel).toBeNull();
  });

  it('ignores the old cell of a relocated building and finds nothing on empty water', () => {
    const shelter = makeShelter();
    const toilet = addBuilding(shelter, 'golden_toilet', 0, 0);
    addBuilding(shelter, 'crop_planter', 1, 0);
    expect(previewAdjacency(shelter.buildings, 'golden_toilet', 1, 0, 0)).toHaveLength(1);
    // Relocating the planter away leaves no partner behind at its old cell.
    expect(
      previewAdjacency(shelter.buildings, 'crop_planter', 1, 3, 3, { ignoreUid: 'b_crop_planter_1_0' })
    ).toHaveLength(0);
    // The toilet itself moving next to the planter still previews the combo.
    const hits = previewAdjacency(shelter.buildings, 'golden_toilet', 1, 2, 0, {
      ignoreUid: toilet.uid
    });
    expect(hits.map((h) => h.rule.id)).toEqual(['organic_fertilizer']);
    expect(hits[0].partner.uid).toBe('b_crop_planter_1_0');
  });
});

describe('Batch action protocol + server wiring (P3-8)', () => {
  it('accepts the batch actions and still requires a uid for single-captive actions', () => {
    const repairAll = parseClientMessage({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'REPAIR_ALL',
      gx: 0,
      gz: 0
    });
    expect(repairAll.ok).toBe(true);
    const feedAll = parseClientMessage({
      type: 'CAPTIVE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'FEED_ALL'
    });
    expect(feedAll.ok).toBe(true);
    if (feedAll.ok && feedAll.msg.type === 'CAPTIVE_ACTION') {
      expect(feedAll.msg.captiveUid).toBeUndefined();
    }
    const feedOne = parseClientMessage({
      type: 'CAPTIVE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'FEED'
    });
    expect(feedOne.ok).toBe(false);
  });

  it('repairs and feeds through one authoritative message each', () => {
    const { core, sent, pid, shelter } = makeCore();
    shelter.tiles.push({ gx: 9, gz: 9, tier: 1, hp: 12, maxHp: 100 });
    shelter.storage.push({ itemId: 'driftwood', qty: 3 }, { itemId: 'sea_greens', qty: 2 });
    addCaptive(shelter, 'c1', 30, 85);
    addCaptive(shelter, 'c2', 90, 10);

    core.handleRawPacket(pid, {
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'REPAIR_ALL',
      gx: 0,
      gz: 0
    });
    expect(shelter.tiles.find((t) => t.gx === 9 && t.gz === 9)!.hp).toBe(100);
    expect(
      sent.some((n) => n.msg.type === 'EVENT_NOTICE' && n.msg.text.includes('已修补甲板 1 块'))
    ).toBe(true);

    core.handleRawPacket(pid, {
      type: 'CAPTIVE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'FEED_ALL'
    });
    expect(shelter.captives.find((c) => c.uid === 'c1')!.hunger).toBe(40);
    expect(shelter.captives.find((c) => c.uid === 'c2')!.hunger).toBe(10);
    expect(
      sent.some((n) => n.msg.type === 'EVENT_NOTICE' && n.msg.text.includes('已投喂 1 名俘虏'))
    ).toBe(true);
  });
});
