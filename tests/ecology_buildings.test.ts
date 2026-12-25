import { describe, expect, it, vi } from 'vitest';
import { ADJACENCY_RULES, computeAdjacency, previewAdjacency } from '../src/shared/config/adjacency.ts';
import { BUILDINGS, BUILDING_ORDER, buildingFootprint, buildingStockCap } from '../src/shared/config/buildings.ts';
import { CRAB_FINDS } from '../src/shared/config/ecology.ts';
import { CRAFT_RECIPES, ITEMS } from '../src/shared/config/items.ts';
import { NPC_EVENTS } from '../src/shared/config/npcEvents.ts';
import { BUILDING_UNLOCKS, buildingUpgradeRequirement } from '../src/shared/config/progression.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { encodeShelterWire } from '../src/shared/protocol/snapshotWire.ts';
import { createInitialShelterState, migrateSaveData } from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { crabBins, ecologyHalt, openWaterSide } from '../src/shared/sim/ecologyOps.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import { createInitialNpcState, resolveNpcOption, stepNpcEvents } from '../src/shared/sim/npcEvents.ts';
import {
  collectShelterProductionDetailed,
  craftAtBench,
  getBuildingUtilityPorts,
  stepShelterTick
} from '../src/shared/sim/shelterSim.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { frontNets } from '../src/client/render/captiveActors.ts';
import { renderBuildDrawer } from '../src/client/ui/drawers/buildDrawer.ts';
import { getItemIconTextureUrl, renderBuildingIconHtml } from '../src/client/ui/comicIcons.ts';
import type { BuildingKind, ItemId, PlacedBuilding, PlayerVitals, ShelterState } from '../src/shared/types.ts';

const KINDS = ['sponge_filter', 'crab_salvage', 'oyster_farm'] as const;
const LEVELS = [1, 2, 3] as const;
const costs = (list: { itemId: ItemId; qty: number }[]) => Object.fromEntries(list.map((c) => [c.itemId, c.qty]));

/** A 6x6 raft at noon in calm weather with nothing on it. */
function raft(): ShelterState {
  const shelter = createInitialShelterState('ECO01', false);
  shelter.tutorial.completed = true;
  shelter.buildings = [];
  shelter.tiles = [];
  shelter.storage = [];
  shelter.weatherTimerSec = 1e9;
  for (let gx = -3; gx < 3; gx++) for (let gz = -3; gz < 3; gz++) shelter.tiles.push({ gx, gz, tier: 1, hp: 100, maxHp: 100 });
  return shelter;
}

function place(shelter: ShelterState, kind: BuildingKind, gx: number, gz: number, more: Partial<PlacedBuilding> = {}): PlacedBuilding {
  const hp = BUILDINGS[kind].levels[more.level ?? 1].maxHp;
  const b: PlacedBuilding = { uid: `t_${kind}_${gx}_${gz}`, kind, gx, gz, level: 1, rotation: 0, progressSec: 0, readyQty: 0, hp, maxHp: hp, ...more };
  shelter.buildings.push(b);
  return b;
}

/** Runs only what the test needs of the shelter clock. */
function run(shelter: ShelterState, seconds: number, rng: () => number = () => 0.1): void {
  for (let t = 0; t < seconds - 1e-6; t += 0.5) stepShelterTick(shelter, 0.5, { defense: false, rng });
}

function world(captainLevel = 8, campLevel = 1) {
  const notices: string[] = [];
  const core = new AuthoritativeServerCore({
    store: new MemorySaveStore(),
    sender: (_pid, msg: ServerMessage) => { if ('text' in msg && typeof msg.text === 'string') notices.push(msg.text); },
    nowMsFn: () => 1_700_000_000_000
  });
  const pid = core.handleRawPacket(null, { type: 'HELLO', protocolVersion: PROTOCOL_VERSION, authToken: 'eco_owner_token', playerName: 'eco', avatar: 'orange_diver', createRoom: true })!;
  const code = core.getSession(pid)!.roomCode;
  const shelter = core.getRoomSave(code)!.shelter;
  Object.assign(shelter, { buildings: [], tiles: raft().tiles });
  shelter.tutorial.completed = true;
  shelter.progression.level = captainLevel;
  shelter.progression.campLevel = campLevel;
  shelter.storage = (['driftwood', 'polymer_scrap', 'scrap_alloy', 'copper_coil', 'titanium_frame', 'sea_salt'] as const).map((itemId) => ({ itemId, qty: 60 }));
  const act = (action: string, more: object = {}) =>
    core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action, gx: 0, gz: 0, ...more });
  const of = (kind: BuildingKind) => shelter.buildings.filter((b) => b.kind === kind);
  return { core, code, pid, shelter, act, of, notices };
}

describe('ecology buildings: the agreed terms', () => {
  it('cost, open and stand as agreed', () => {
    const table = {
      sponge_filter: { level: 4, build: { driftwood: 3, polymer_scrap: 3, scrap_alloy: 1 }, two: { scrap_alloy: 3, polymer_scrap: 3 }, three: { copper_coil: 2, titanium_frame: 1 }, hp: [120, 170, 240], edge: false },
      crab_salvage: { level: 5, build: { driftwood: 5, scrap_alloy: 3, polymer_scrap: 2 }, two: { scrap_alloy: 4, copper_coil: 2 }, three: { titanium_frame: 2, copper_coil: 2 }, hp: [140, 200, 280], edge: true },
      oyster_farm: { level: 8, build: { driftwood: 5, polymer_scrap: 3, sea_salt: 2 }, two: { driftwood: 4, polymer_scrap: 3, scrap_alloy: 2 }, three: { copper_coil: 2, titanium_frame: 1 }, hp: [110, 160, 220], edge: true }
    };
    for (const kind of KINDS) {
      const def = BUILDINGS[kind];
      const want = table[kind];
      expect(BUILDING_UNLOCKS[kind]).toEqual({ level: want.level, campLevel: 1 });
      expect(costs(def.buildCosts)).toEqual(want.build);
      expect(costs(def.levels[2].upgradeCosts)).toEqual(want.two);
      expect(costs(def.levels[3].upgradeCosts)).toEqual(want.three);
      expect(LEVELS.map((l) => def.levels[l].maxHp)).toEqual(want.hp);
      expect(def.requiresEdgeWater).toBe(want.edge);
      expect(buildingFootprint(kind)).toBe(1);
      expect(BUILDING_ORDER).toContain(kind);
      // No power or water ports: they run on nobody's grid.
      expect(Object.values(getBuildingUtilityPorts(kind)).some(Boolean)).toBe(false);
    }
    expect([buildingUpgradeRequirement(2), buildingUpgradeRequirement(3)]).toEqual([{ level: 6, campLevel: 1 }, { level: 16, campLevel: 3 }]);
  });

  it('produce at the agreed pace into the agreed store', () => {
    const pace = (kind: BuildingKind) => LEVELS.map((l) => {
      const s = BUILDINGS[kind].levels[l];
      return [s.outputQty, s.productionIntervalSec, buildingStockCap(kind, l)];
    });
    expect(pace('sponge_filter')).toEqual([[1, 90, 10], [1, 75, 10], [1, 60, 10]]);
    expect(pace('crab_salvage')).toEqual([[1, 40, 10], [2, 36, 10], [3, 32, 10]]);
    expect(pace('oyster_farm')).toEqual([[1, 70, 3], [1, 50, 6], [1, 38, 8]]);
    for (const l of LEVELS) expect(CRAB_FINDS[l].reduce((a, b) => a + b, 0)).toBe(100);
    expect([CRAB_FINDS[1][2], CRAB_FINDS[1][3], CRAB_FINDS[2][2], CRAB_FINDS[2][3], CRAB_FINDS[3][3]]).toEqual([0, 0, 15, 0, 25]);
  });

  it('leaves the store of every other building at ten', () => {
    for (const kind of BUILDING_ORDER) if (kind !== 'oyster_farm') for (const l of LEVELS) expect(buildingStockCap(kind, l), kind).toBe(10);
  });
});

describe('sponge filter', () => {
  const twins = (sponges: Partial<PlacedBuilding>[], kind: 'sea_purifier' | 'water_purifier' = 'sea_purifier') => {
    const shelter = raft();
    const target = place(shelter, kind, 0, 0, { runState: kind === 'water_purifier' ? 'RUNNING' : undefined });
    const cells = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    sponges.forEach((s, i) => place(shelter, 'sponge_filter', cells[i][0], cells[i][1], s));
    return { shelter, target, mult: () => computeAdjacency(shelter.buildings).waterSpeedMult.get(target.uid) ?? 1 };
  };

  it('speeds up both purifiers by its level, and only the best of several counts', () => {
    for (const kind of ['sea_purifier', 'water_purifier'] as const) {
      expect(LEVELS.map((level) => twins([{ level }], kind).mult())).toEqual([1.25, 1.35, 1.5]);
    }
    expect(twins([{ level: 1 }, { level: 3 }, { level: 2 }, { level: 1 }]).mult()).toBe(1.5);
    const bare = twins([]);
    const helped = twins([{ level: 2 }]);
    run(bare.shelter, 10);
    run(helped.shelter, 10);
    expect(helped.target.progressSec).toBeCloseTo(bare.target.progressSec * 1.35);
  });

  it('does nothing diagonally, apart, while being built or beside a building site', () => {
    const shelter = raft();
    const target = place(shelter, 'sea_purifier', 0, 0);
    const far = place(shelter, 'sponge_filter', 1, 1);
    run(shelter, 200);
    expect(far).toMatchObject({ readyQty: 0, progressSec: 0 });
    expect(ecologyHalt(shelter, far, computeAdjacency(shelter.buildings))).toBe('no_purifier');
    expect(twins([{ constructionSec: 5 }]).mult()).toBe(1);
    far.gz = 0;
    target.constructionSec = 5;
    expect(computeAdjacency(shelter.buildings).fedSpongeUids.size).toBe(0);
  });

  it('collects polymer, stops helping when its box is full and goes on once it is emptied', () => {
    const { shelter, mult } = twins([{ readyQty: 9, progressSec: 89 }]);
    const sponge = shelter.buildings[1];
    expect(mult()).toBe(1.25);
    run(shelter, 1);
    expect(sponge.readyQty).toBe(10);
    expect(mult()).toBe(1);
    run(shelter, 300);
    expect(sponge).toMatchObject({ readyQty: 10, progressSec: 0 });
    const picks = collectShelterProductionDetailed(shelter).filter((p) => p.buildingKind === 'sponge_filter');
    expect(picks.map((p) => [p.itemId, p.qty])).toEqual([['polymer_scrap', 10]]);
    expect(mult()).toBe(1.25);
    run(shelter, 90);
    expect(sponge.readyQty).toBe(1);
  });

  it('shows its real strength in the placement preview', () => {
    const shelter = raft();
    place(shelter, 'sea_purifier', 0, 0);
    const hits = previewAdjacency(shelter.buildings, 'sponge_filter', 3, 1, 0);
    expect(hits.map((h) => [h.value, h.selfIsSource, h.needsLevel])).toEqual([[0.5, true, null]]);
    // The older combos keep their single value.
    for (const rule of ADJACENCY_RULES) if (rule.effect !== 'water_prefilter') expect(rule.bonusByLevel).toBeUndefined();
  });
});

describe('crab salvage station', () => {
  it('rolls each find by the odds of its level', () => {
    for (const level of LEVELS) {
      const shelter = raft();
      const crab = place(shelter, 'crab_salvage', 0, 2, { level });
      const seen = [0, 0, 0, 0];
      let n = 0;
      const rounds = 400;
      for (let i = 0; i < rounds; i++) {
        crab.progressSec = 40;
        stepShelterTick(shelter, 0.01, { defense: false, rng: () => ((n++ * 37) % 100 + 0.5) / 100 });
        crabBins(crab).forEach((q, k) => { seen[k] += q; });
        crab.crabStock = [0, 0, 0, 0];
        crab.readyQty = 0;
      }
      const total = rounds * BUILDINGS.crab_salvage.levels[level].outputQty!;
      seen.forEach((q, k) => expect(q / total).toBeCloseTo(CRAB_FINDS[level][k] / 100, 5));
      expect(crab.crabTrips).toBe(rounds);
    }
  });

  it('holds ten pieces, waits, and hands over exactly what lies in its bins', () => {
    const shelter = raft();
    const crab = place(shelter, 'crab_salvage', 0, 2, { level: 3, readyQty: 8, crabStock: [3, 2, 1, 2], crabTrips: 3 });
    let n = 0;
    run(shelter, 32, () => [0.1, 0.99][n++ % 2]);
    expect(crab.readyQty).toBe(10);
    expect(crab.crabStock).toEqual([4, 2, 1, 3]);
    run(shelter, 200);
    expect(crab).toMatchObject({ readyQty: 10, progressSec: 0, crabTrips: 4 });
    const picks = collectShelterProductionDetailed(shelter);
    expect(Object.fromEntries(picks.map((p) => [p.itemId, p.qty]))).toEqual({ driftwood: 4, polymer_scrap: 2, copper_coil: 1, scrap_alloy: 3 });
    expect(countItemInStacks(shelter.storage, 'scrap_alloy')).toBe(3);
    expect(crab).toMatchObject({ readyQty: 0, crabStock: [0, 0, 0, 0] });
    expect(collectShelterProductionDetailed(shelter)).toEqual([]);
  });

  it('is limited to two per raft; the third costs nothing and moving one is still fine', () => {
    const w = world();
    for (const gx of [-2, 0, 2]) w.act('PLACE', { kind: 'crab_salvage', gx, gz: 2 });
    expect(w.of('crab_salvage')).toHaveLength(2);
    expect(countItemInStacks(w.shelter.storage, 'driftwood')).toBe(50);
    expect(w.notices.at(-1)).toContain('最多 2 座');
    const [crab] = w.of('crab_salvage');
    crab.constructionSec = 0;
    w.act('RELOCATE', { uid: crab.uid, gx: -3, gz: 0 });
    expect([crab.gx, crab.gz]).toEqual([-3, 0]);
    w.act('DEMOLISH', { uid: crab.uid });
    w.act('PLACE', { kind: 'crab_salvage', gx: 2, gz: 2 });
    expect(w.of('crab_salvage')).toHaveLength(2);
  });
});

describe('oyster rack', () => {
  it.each([[1, 3, 70], [2, 6, 50], [3, 8, 38]] as const)('level %i stores %i pearls, one every %i seconds, then waits', (level, cap, pace) => {
    const shelter = raft();
    const rack = place(shelter, 'oyster_farm', 0, 2, { level });
    const seen: number[] = [];
    for (let i = 0; i < 10; i++) {
      run(shelter, pace);
      seen.push(rack.readyQty);
    }
    const steps = level === 3 ? [1, 2, 3, 4, 5, 6, 8] : Array.from({ length: cap }, (_, i) => i + 1);
    expect(seen).toEqual([...steps, ...Array(10 - steps.length).fill(cap)]);
    expect(rack.progressSec).toBe(0);
    expect(collectShelterProductionDetailed(shelter).map((p) => [p.itemId, p.qty])).toEqual([['pearl', cap]]);
    expect(rack.readyQty).toBe(0);
  });

  it('keeps its pearls through an upgrade', () => {
    const w = world(16, 3);
    w.act('PLACE', { kind: 'oyster_farm', gx: 0, gz: 2 });
    const [rack] = w.of('oyster_farm');
    rack.constructionSec = 0;
    rack.readyQty = 3;
    w.act('UPGRADE', { uid: rack.uid });
    expect([rack.level, rack.readyQty, rack.maxHp]).toEqual([2, 3, 160]);
  });
});

describe('open water', () => {
  it('is any free side except the outer east one, where the boat lies', () => {
    const shelter = raft();
    expect(openWaterSide(shelter, 0, 2)).toBe('S');
    expect(openWaterSide(shelter, -3, 0)).toBe('W');
    expect(openWaterSide(shelter, 0, -3)).toBe('N');
    expect(openWaterSide(shelter, 2, 0)).toBeNull();
    expect(openWaterSide(shelter, 2, 2)).toBe('S');
    expect(openWaterSide(shelter, 0, 0)).toBeNull();
    // An inlet that faces east is fine: the boat lies further out.
    shelter.tiles = shelter.tiles.filter((t) => t.gx < 0 || t.gz !== 2);
    shelter.tiles = shelter.tiles.filter((t) => !(t.gx === -1 && t.gz === 1));
    expect(openWaterSide(shelter, -2, 1)).toBe('E');
  });

  it('is needed to build and to move there, and refusals cost nothing', () => {
    const w = world();
    for (const kind of ['crab_salvage', 'oyster_farm'] as const) {
      const before = JSON.stringify(w.shelter.storage);
      for (const [gx, gz] of [[0, 0], [2, 0]]) w.act('PLACE', { kind, gx, gz });
      expect(w.of(kind)).toEqual([]);
      expect(JSON.stringify(w.shelter.storage)).toBe(before);
    }
    w.act('PLACE', { kind: 'oyster_farm', gx: 0, gz: 2 });
    const [rack] = w.of('oyster_farm');
    rack.constructionSec = 0;
    w.act('RELOCATE', { uid: rack.uid, gx: 2, gz: 1 });
    expect([rack.gx, rack.gz]).toEqual([0, 2]);
    expect(w.notices.at(-1)).toContain('停船');
  });

  it('stops the work when deck or a boom closes the last side, and resumes when it opens', () => {
    const shelter = raft();
    const rack = place(shelter, 'oyster_farm', 0, 2);
    shelter.tiles.push({ gx: 0, gz: 3, tier: 1, hp: 100, maxHp: 100 });
    run(shelter, 100);
    expect(rack).toMatchObject({ readyQty: 0, progressSec: 0 });
    expect(ecologyHalt(shelter, rack, computeAdjacency(shelter.buildings))).toBe('no_water');
    shelter.tiles.pop();
    const boom = { uid: 'w', kind: 'water_boom', gx: 0, gz: 3, side: 'S', level: 1, hp: 50, maxHp: 50 } as ShelterState['walls'][number];
    shelter.walls = [boom];
    expect(openWaterSide(shelter, 0, 2)).toBeNull();
    shelter.walls = [];
    run(shelter, 70);
    expect(rack.readyQty).toBe(1);
  });

  it('keeps moored rafts away from cages and racks over the front edge', () => {
    const shelter = raft();
    place(shelter, 'crab_salvage', -1, 2);
    place(shelter, 'oyster_farm', 1, 2);
    place(shelter, 'crab_salvage', -3, 0);
    place(shelter, 'sponge_filter', 0, 2);
    expect(frontNets(shelter, 2)).toEqual([-3, 3]);
  });
});

describe('pearls', () => {
  const vitals = { hp: 50, maxHp: 100 } as PlayerVitals;
  const offers = (pearls: number) => {
    const shelter = raft();
    shelter.storage = pearls ? [{ itemId: 'pearl', qty: pearls }] : [];
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) {
      shelter.npcEvents = { ...createInitialNpcState(), nextEventSec: 0 };
      stepNpcEvents(shelter, 0.1, () => (i + 0.5) / 400);
      seen.add(shelter.npcEvents.activeEventId!);
    }
    return seen;
  };

  it('bring their two trades only while the storage holds enough of them', () => {
    const others = NPC_EVENTS.filter((e) => !e.onlyWithGoods).map((e) => e.id).sort();
    expect([...offers(0)].sort()).toEqual(others);
    expect([...offers(3)].sort()).toEqual(others);
    expect([...offers(4)].sort()).toEqual([...others, 'tao_pearl'].sort());
    expect([...offers(6)].sort()).toEqual([...others, 'cen_pearl', 'tao_pearl'].sort());
  });

  it('leave the odds of the other visitors as they were without pearls', () => {
    const shelter = raft();
    const old = NPC_EVENTS.filter((e) => !['tao_pearl', 'cen_pearl'].includes(e.id));
    const total = old.reduce((n, e) => n + e.weight, 0);
    let from = 0;
    for (const e of old) {
      shelter.npcEvents = { ...createInitialNpcState(), nextEventSec: 0 };
      stepNpcEvents(shelter, 0.1, () => (from + e.weight / 2) / total);
      expect(shelter.npcEvents.activeEventId).toBe(e.id);
      from += e.weight;
    }
  });

  it('trade at the agreed price', () => {
    for (const [id, pay, gain] of [['tao_pearl', 4, { copper_coil: 2, scrap_alloy: 3 }], ['cen_pearl', 6, { blueprint_chip: 1, titanium_frame: 1 }]] as const) {
      const shelter = raft();
      shelter.storage = [{ itemId: 'pearl', qty: 7 }];
      shelter.npcEvents = { ...createInitialNpcState(), activeEventId: id, activeRemainingSec: 9 };
      expect(resolveNpcOption(shelter, id, 'accept', vitals).ok).toBe(true);
      expect(countItemInStacks(shelter.storage, 'pearl')).toBe(7 - pay);
      for (const [itemId, qty] of Object.entries(gain)) expect(countItemInStacks(shelter.storage, itemId as ItemId)).toBe(qty);
    }
  });

  it('make one healing gel with sea greens at the bench', () => {
    const recipe = CRAFT_RECIPES.find((r) => r.id === 'craft_pearl_gel')!;
    expect([costs(recipe.inputs), recipe.output]).toEqual([{ pearl: 1, sea_greens: 1 }, { itemId: 'med_gel', qty: 1 }]);
    const shelter = raft();
    place(shelter, 'gear_bench', 0, 0);
    shelter.storage = [{ itemId: 'pearl', qty: 2 }, { itemId: 'sea_greens', qty: 1 }];
    expect(craftAtBench(shelter, 'craft_pearl_gel').ok).toBe(true);
    expect([countItemInStacks(shelter.storage, 'pearl'), countItemInStacks(shelter.storage, 'med_gel')]).toEqual([1, 1]);
    expect(craftAtBench(shelter, 'craft_pearl_gel').ok).toBe(false);
    expect(ITEMS.pearl).toMatchObject({ category: 'material', maxStack: 20, value: 22 });
  });
});

describe('ecology buildings: saves and snapshots', () => {
  const load = (buildings: unknown[]) => {
    const w = world();
    const raw = JSON.parse(JSON.stringify(w.core.getRoomSave(w.code))) as { shelter: { buildings: unknown[] } };
    raw.shelter.buildings = buildings;
    return migrateSaveData(raw)!.shelter.buildings;
  };

  it('come back as they were saved', () => {
    const shelter = raft();
    place(shelter, 'crab_salvage', 0, 2, { level: 3, readyQty: 6, crabStock: [1, 2, 0, 3], crabTrips: 5, progressSec: 12 });
    place(shelter, 'oyster_farm', 1, 2, { level: 3, readyQty: 8 });
    place(shelter, 'sponge_filter', 0, 0, { readyQty: 4 });
    expect(load(shelter.buildings)).toEqual(shelter.buildings.map((b) => ({ ...b, runState: undefined })));
  });

  it('are brought back inside their limits when the numbers are broken', () => {
    const base = { uid: 'b', gx: 0, gz: 2, level: 1, rotation: 0, progressSec: 0, hp: 9, maxHp: 9 };
    const [crab, bare, rack] = load([
      { ...base, kind: 'crab_salvage', readyQty: 99, crabStock: [8, -4, 'x', 7], crabTrips: 'many' },
      { ...base, kind: 'crab_salvage', readyQty: 5 },
      { ...base, kind: 'oyster_farm', readyQty: 50 }
    ]);
    expect(crab).toMatchObject({ readyQty: 10, crabStock: [8, 0, 0, 2], crabTrips: 0 });
    expect(bare).toMatchObject({ readyQty: 0, crabStock: [0, 0, 0, 0] });
    expect(rack.readyQty).toBe(3);
  });

  it('add nothing to other buildings', () => {
    const chest = { uid: 'c', kind: 'storage_chest', gx: 0, gz: 0, level: 1, rotation: 0, progressSec: 0, readyQty: 0, hp: 5, maxHp: 9, crabStock: [1], crabTrips: 2 };
    expect(load([chest])[0]).not.toHaveProperty('crabStock');
    expect(load([chest])[0]).not.toHaveProperty('crabTrips');
  });

  it('resend the raft only when a trip ends, not while they work', () => {
    const shelter = raft();
    place(shelter, 'sea_purifier', 0, 0);
    place(shelter, 'sponge_filter', 1, 0);
    place(shelter, 'crab_salvage', 0, 2);
    place(shelter, 'oyster_farm', 1, 2);
    const structs = new Set<string>();
    for (let i = 0; i < 78; i++) {
      stepShelterTick(shelter, 0.5, { defense: false, rng: () => 0.1 });
      structs.add(encodeShelterWire(shelter).structJson);
    }
    expect(structs.size).toBe(1);
    run(shelter, 1);
    expect(encodeShelterWire(shelter).structJson).toContain('"crabStock":[1,0,0,0]');
  });

  it('change nothing for a raft that has none of them', () => {
    const steps = () => {
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const shelter = raft();
      for (const [kind, gx] of [['sea_purifier', 0], ['crop_planter', 1], ['fishing_net', 2], ['salt_rack', -1]] as const) place(shelter, kind, gx, 2);
      run(shelter, 120);
      random.mockRestore();
      return shelter.buildings.map((b) => [b.kind, +b.progressSec.toFixed(6), b.readyQty]);
    };
    // Recorded on main at 5a650e3, before these buildings existed.
    expect(steps()).toEqual([['sea_purifier', 8, 8], ['crop_planter', 10.216909, 3], ['fishing_net', 0, 5], ['salt_rack', 22.216909, 3]]);
  });
});

describe('ecology buildings: build menu', () => {
  const drawer = (w: ReturnType<typeof world>, buildCategory: 'development' | 'built') =>
    renderBuildDrawer(w.core.buildSnapshotForPlayer(w.core.getSession(w.pid)!)!, { buildCategory, quickBuildAnchor: null, selectedCaptives: new Set(), lampVariety: 'moon' });

  it('opens each card at its own captain level', () => {
    for (const kind of KINDS) {
      const { level } = BUILDING_UNLOCKS[kind];
      expect(drawer(world(level), 'development')).toContain(`data-act="select-build-kind" data-kind="${kind}"`);
      expect(drawer(world(level - 1), 'development')).not.toContain(`data-act="select-build-kind" data-kind="${kind}"`);
    }
  });

  it('says what is in stock and why a building stands still', () => {
    const w = world();
    place(w.shelter, 'crab_salvage', 0, 2, { readyQty: 3, crabStock: [2, 1, 0, 0] });
    expect(drawer(w, 'built')).toContain('待收 3/10：浮木板×2 聚酯瓶捆×1');
    expect(drawer(w, 'built')).toContain('工作中');
    w.shelter.buildings = [];
    place(w.shelter, 'sponge_filter', 0, 0);
    expect(drawer(w, 'built')).toContain('旁边没有净水设施，未工作');
    w.shelter.buildings = [];
    place(w.shelter, 'oyster_farm', 0, 2, { readyQty: 3 });
    expect(drawer(w, 'built')).toContain('珍珠都熟了，收取后继续');
  });

  it('has a picture for every building and for the pearl', () => {
    for (const kind of KINDS) expect(renderBuildingIconHtml(kind)).toContain(`art/icons/${kind}.webp`);
    expect(getItemIconTextureUrl('pearl')).toContain('art/icons/pearl.webp');
  });
});
