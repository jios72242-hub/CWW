import { describe, expect, it, vi } from 'vitest';
import { ADJACENCY_RULES } from '../src/shared/config/adjacency.ts';
import { BUILDINGS, BUILDING_ORDER, buildingFootprint, isDecorBuilding, nextBuildingLevel } from '../src/shared/config/buildings.ts';
import { OPEN_LAMP_VARIETIES } from '../src/shared/config/lamps.ts';
import { BUILDING_UNLOCKS } from '../src/shared/config/progression.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { SnapshotDecoder, SnapshotEncoder } from '../src/shared/protocol/snapshotCodec.ts';
import { createInitialShelterState, migrateSaveData } from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';
import { stepLightning } from '../src/shared/sim/powerSystem.ts';
import { damageShelterTile } from '../src/shared/sim/shelterDefense.ts';
import { getBuildingUtilityPorts, stepShelterTick } from '../src/shared/sim/shelterSim.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { renderBuildDrawer } from '../src/client/ui/drawers/buildDrawer.ts';
import type { AuthoritativeWorldSnapshot, BuildingKind, PlacedBuilding, ShelterState } from '../src/shared/types.ts';

const MATERIALS = ['driftwood', 'polymer_scrap', 'copper_coil'] as const;

function place(shelter: ShelterState, kind: BuildingKind, gx: number, gz: number, more: Partial<PlacedBuilding> = {}): PlacedBuilding {
  const hp = BUILDINGS[kind].levels[1].maxHp;
  const b: PlacedBuilding = { uid: `t_${kind}_${gx}_${gz}`, kind, gx, gz, level: 1, rotation: 0, progressSec: 0, readyQty: 0, hp, maxHp: hp, ...more };
  shelter.buildings.push(b);
  return b;
}

function world(captainLevel = 3) {
  const notices: string[] = [];
  const core = new AuthoritativeServerCore({
    store: new MemorySaveStore(),
    sender: (_pid, msg: ServerMessage) => { if ('text' in msg && typeof msg.text === 'string') notices.push(msg.text); },
    nowMsFn: () => 1_700_000_000_000
  });
  const join = (token: string, room: object) => core.handleRawPacket(null, {
    type: 'HELLO', protocolVersion: PROTOCOL_VERSION, authToken: token, playerName: token, avatar: 'orange_diver', ...room
  })!;
  const pid = join('lamp_owner_token', { createRoom: true });
  const code = core.getSession(pid)!.roomCode;
  const shelter = core.getRoomSave(code)!.shelter;
  shelter.tutorial.completed = true;
  shelter.progression.level = captainLevel;
  shelter.buildings = [];
  shelter.tiles = [];
  for (let gx = -3; gx < 3; gx++) for (let gz = -3; gz < 3; gz++) shelter.tiles.push({ gx, gz, tier: 1, hp: 100, maxHp: 100 });
  shelter.storage = [{ itemId: 'driftwood', qty: 30 }, { itemId: 'polymer_scrap', qty: 20 }, { itemId: 'copper_coil', qty: 10 }, { itemId: 'scrap_alloy', qty: 10 }];
  const stock = () => MATERIALS.map((id) => countItemInStacks(shelter.storage, id));
  const act = (action: string, more: object = {}, from = pid) =>
    core.handleRawPacket(from, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action, gx: 0, gz: 0, ...more });
  const lamps = () => shelter.buildings.filter((b) => b.kind === 'jellyfish_lamp');
  return { core, code, pid, join, shelter, stock, act, lamps, notices };
}

describe('jellyfish lamp: the agreed terms', () => {
  it('costs 3 driftwood, 2 polymer and 1 copper, takes one tile and opens at captain level 3', () => {
    const def = BUILDINGS.jellyfish_lamp;
    expect(def.buildCosts).toEqual([
      { itemId: 'driftwood', qty: 3 },
      { itemId: 'polymer_scrap', qty: 2 },
      { itemId: 'copper_coil', qty: 1 }
    ]);
    expect(buildingFootprint('jellyfish_lamp')).toBe(1);
    expect(BUILDING_UNLOCKS.jellyfish_lamp).toEqual({ level: 3, campLevel: 1 });
    expect(nextBuildingLevel('jellyfish_lamp', 1)).toBeNull();
    expect(OPEN_LAMP_VARIETIES).toEqual(['moon', 'aurora', 'nebula', 'sun']);
  });

  it('is decoration: no output, storage, power, water or neighbour bonus', () => {
    const spec = BUILDINGS.jellyfish_lamp.levels[1];
    expect(BUILDINGS.jellyfish_lamp.producesItemId).toBeUndefined();
    expect(Object.keys(spec).sort()).toEqual(['level', 'maxHp', 'upgradeCosts']);
    expect(Object.values(getBuildingUtilityPorts('jellyfish_lamp')).some(Boolean)).toBe(false);
    expect(ADJACENCY_RULES.some((r) => r.a === 'jellyfish_lamp' || r.b === 'jellyfish_lamp')).toBe(false);
  });

  it('leaves every other building with three levels and its old standing', () => {
    for (const kind of BUILDING_ORDER) {
      if (kind === 'jellyfish_lamp') continue;
      expect([nextBuildingLevel(kind, 1), nextBuildingLevel(kind, 2), nextBuildingLevel(kind, 3)], kind).toEqual([2, 3, null]);
      expect(isDecorBuilding(kind), kind).toBe(false);
    }
  });
});

describe('jellyfish lamp: server rules', () => {
  it('builds each open variety for the same price, moonlight when none is named', () => {
    const w = world();
    OPEN_LAMP_VARIETIES.forEach((lampVariety, i) => w.act('PLACE', { kind: 'jellyfish_lamp', gx: i - 2, gz: 1, lampVariety }));
    w.act('PLACE', { kind: 'jellyfish_lamp', gx: 2, gz: 1 });
    expect(w.lamps().map((b) => b.lampVariety)).toEqual(['moon', 'aurora', 'nebula', 'sun', 'moon']);
    expect(w.stock()).toEqual([30 - 15, 20 - 10, 10 - 5]);
  });

  it('refuses the abyssal lamp and made-up names without taking materials', () => {
    const w = world();
    for (const lampVariety of ['abyss', 'rainbow', '']) w.act('PLACE', { kind: 'jellyfish_lamp', lampVariety });
    expect(w.lamps()).toEqual([]);
    expect(w.stock()).toEqual([30, 20, 10]);
  });

  it('stays locked below captain level 3', () => {
    const w = world(2);
    w.act('PLACE', { kind: 'jellyfish_lamp', lampVariety: 'sun' });
    expect(w.lamps()).toEqual([]);
    expect(w.stock()).toEqual([30, 20, 10]);
  });

  it('never puts a variety on another building', () => {
    const w = world();
    w.act('PLACE', { kind: 'storage_chest', lampVariety: 'sun' });
    expect(w.shelter.buildings[0].kind).toBe('storage_chest');
    expect(w.shelter.buildings[0].lampVariety).toBeUndefined();
    w.act('SET_LAMP', { uid: w.shelter.buildings[0].uid, lampVariety: 'sun' });
    expect(w.shelter.buildings[0].lampVariety).toBeUndefined();
  });

  it('changes variety for free, for any crew member, but only to an open one', () => {
    const w = world();
    w.act('PLACE', { kind: 'jellyfish_lamp', lampVariety: 'moon' });
    const [lamp] = w.lamps();
    const paid = w.stock();
    w.act('SET_LAMP', { uid: lamp.uid, lampVariety: 'nebula' });
    expect(lamp.lampVariety).toBe('nebula');
    const mate = w.join('lamp_mate_token', { roomCode: w.code });
    w.act('SET_LAMP', { uid: lamp.uid, lampVariety: 'sun' }, mate);
    expect(lamp.lampVariety).toBe('sun');
    for (const lampVariety of ['abyss', 'rainbow', undefined]) w.act('SET_LAMP', { uid: lamp.uid, lampVariety });
    w.act('SET_LAMP', { uid: 'nobody', lampVariety: 'moon' });
    expect(lamp.lampVariety).toBe('sun');
    expect(w.stock()).toEqual(paid);
  });

  it('has nothing to upgrade, even for a captain who could', () => {
    const w = world(20);
    w.shelter.progression.campLevel = 3;
    w.act('PLACE', { kind: 'jellyfish_lamp' });
    const paid = w.stock();
    w.act('UPGRADE', { uid: w.lamps()[0].uid });
    expect(w.lamps()[0].level).toBe(1);
    expect(w.stock()).toEqual(paid);
  });

  it('moves for free with its variety and refunds like any other facility', () => {
    const w = world();
    w.act('PLACE', { kind: 'jellyfish_lamp', lampVariety: 'aurora', gx: 1, gz: 1 });
    const [lamp] = w.lamps();
    lamp.constructionSec = 0;
    const paid = w.stock();
    w.act('RELOCATE', { uid: lamp.uid, gx: -2, gz: 2 });
    expect([lamp.gx, lamp.gz, lamp.lampVariety]).toEqual([-2, 2, 'aurora']);
    expect(w.stock()).toEqual(paid);
    w.act('DEMOLISH', { uid: lamp.uid });
    expect(w.lamps()).toEqual([]);
    // 90 % in whole items, at least one of each: the rule every facility has.
    expect(w.stock()).toEqual([paid[0] + 2, paid[1] + 1, paid[2] + 1]);
  });
});

describe('jellyfish lamp: saves and snapshots', () => {
  const load = (buildings: unknown[]) => {
    const w = world();
    const raw = JSON.parse(JSON.stringify(w.core.getRoomSave(w.code))) as { shelter: { buildings: unknown[] } };
    raw.shelter.buildings = buildings;
    return migrateSaveData(raw)!.shelter.buildings;
  };

  it('keeps the variety through a save and repairs a damaged one', () => {
    const w = world();
    OPEN_LAMP_VARIETIES.forEach((lampVariety, i) => w.act('PLACE', { kind: 'jellyfish_lamp', gx: i - 2, gz: 1, lampVariety }));
    const saved = JSON.parse(JSON.stringify(w.lamps())) as PlacedBuilding[];
    expect(load(saved).map((b) => b.lampVariety)).toEqual([...OPEN_LAMP_VARIETIES]);
    const odd = load([{ ...saved[0], lampVariety: 'abyss', level: 3 }, { ...saved[1], lampVariety: 7 }, { ...saved[2], lampVariety: undefined }]);
    expect(odd.map((b) => [b.lampVariety, b.level])).toEqual([['moon', 1], ['moon', 1], ['moon', 1]]);
  });

  it('adds nothing to saves without lamps', () => {
    const chest = { uid: 'b_1', kind: 'storage_chest', gx: 0, gz: 0, level: 2, rotation: 0, progressSec: 0, readyQty: 0, hp: 5, maxHp: 9, lampVariety: 'sun' };
    expect(load([chest])[0]).not.toHaveProperty('lampVariety');
  });

  it('reaches a player on the split wire format as soon as it changes', () => {
    const encoder = new SnapshotEncoder(false);
    const decoder = new SnapshotDecoder();
    let latest: AuthoritativeWorldSnapshot | null = null;
    const core: AuthoritativeServerCore = new AuthoritativeServerCore({
      sender: (_pid, msg) => {
        const got = decoder.decode(encoder.encode(msg, (c) => core.getShelterWire(c), Date.now()));
        if (got?.type === 'WORLD_SNAPSHOT') latest = got.snapshot;
      }
    });
    const hello = { type: 'HELLO', protocolVersion: PROTOCOL_VERSION, authToken: 'lamp_wire_token', playerName: 'wire', avatar: 'orange_diver', createRoom: true, shelterWire: 2 };
    encoder.onHello(hello as never);
    const pid = core.handleRawPacket(null, hello)!;
    const { shelter } = core.getRoomSave(core.getSession(pid)!.roomCode)!;
    const lamp = place(shelter, 'jellyfish_lamp', 1, 1, { lampVariety: 'moon' });
    const seen = () => {
      for (let i = 0; i < 10; i++) core.stepTick(0.05);
      return latest!.shelter.buildings.find((b) => b.uid === lamp.uid)?.lampVariety;
    };
    expect(seen()).toBe('moon');
    core.handleRawPacket(pid, { type: 'BUILD_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'SET_LAMP', gx: 0, gz: 0, uid: lamp.uid, lampVariety: 'aurora' });
    expect(seen()).toBe('aurora');
    expect(decoder.misalignedFrames).toBe(0);
  });
});

describe('jellyfish lamp: neither a magnet nor a shield', () => {
  const raft = () => {
    const shelter = createInitialShelterState('LAMP1', false);
    shelter.tutorial.completed = true;
    shelter.buildings = [];
    shelter.tiles = [];
    for (let gx = -2; gx < 2; gx++) for (let gz = -2; gz < 2; gz++) shelter.tiles.push({ gx, gz, tier: 1, hp: 100, maxHp: 100 });
    return shelter;
  };

  it('is never struck by lightning and does not take a strike off its neighbours', () => {
    const random = vi.spyOn(Math, 'random');
    try {
      for (let i = 0; i < 20; i++) {
        random.mockReturnValue((i + 0.5) / 20);
        const shelter = raft();
        for (let gx = -2; gx < 2; gx++) place(shelter, 'jellyfish_lamp', gx, 0, { lampVariety: 'sun' });
        const chest = place(shelter, 'storage_chest', 0, 1);
        shelter.power.nextLightningSec = 0.01;
        stepLightning(shelter, 'STORM_ACTIVE', 0.05);
        expect(shelter.power.lightningTargetUid).toBe(chest.uid);
        expect(shelter.buildings.filter((b) => b.kind === 'jellyfish_lamp').every((b) => b.hp === b.maxHp)).toBe(true);
      }
      const alone = raft();
      place(alone, 'jellyfish_lamp', 0, 0);
      alone.power.nextLightningSec = 0.01;
      stepLightning(alone, 'STORM_ACTIVE', 0.05);
      expect(alone.power.lightningTargetUid).toBeNull();
      expect(alone.buildings).toHaveLength(1);
    } finally {
      random.mockRestore();
    }
  });

  it('gives the deck below no cover, yet breaks when that deck is hit', () => {
    const drop = (kind?: BuildingKind) => {
      const shelter = raft();
      const b = kind && place(shelter, kind, 1, 1);
      damageShelterTile(shelter, 1, 1, 40, 'fish', { x: 3, z: 12 });
      return { tile: 100 - shelter.tiles.find((t) => t.gx === 1 && t.gz === 1)!.hp, lost: b ? b.maxHp - b.hp : 0 };
    };
    const bare = drop();
    expect(bare.tile).toBeGreaterThan(0);
    expect(drop('jellyfish_lamp').tile).toBeCloseTo(bare.tile);
    expect(drop('jellyfish_lamp').lost).toBeGreaterThan(0);
    expect(drop('storage_chest').tile).toBeCloseTo(bare.tile * 0.6);
  });

  it('changes nothing about production or power around it', () => {
    const run = (lamps: boolean) => {
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const shelter = raft();
      place(shelter, 'sea_purifier', 0, 0);
      place(shelter, 'eel_generator', 0, 1);
      place(shelter, 'crop_planter', 1, 0);
      if (lamps) for (const [gx, gz] of [[-1, 0], [-1, 1], [1, 1]]) place(shelter, 'jellyfish_lamp', gx, gz, { lampVariety: 'sun' });
      for (let i = 0; i < 600; i++) stepShelterTick(shelter, 0.1);
      random.mockRestore();
      return shelter.buildings.filter((b) => b.kind !== 'jellyfish_lamp').map((b) => [b.kind, b.progressSec, b.readyQty, shelter.power.charge]);
    };
    expect(run(true)).toEqual(run(false));
  });
});

describe('jellyfish lamp: build menu', () => {
  const drawer = (w: ReturnType<typeof world>, buildCategory: 'development' | 'built') => {
    const snap = w.core.buildSnapshotForPlayer(w.core.getSession(w.pid)!)!;
    return renderBuildDrawer(snap, { buildCategory, quickBuildAnchor: null, selectedCaptives: new Set(), lampVariety: 'nebula' });
  };

  it('offers the four varieties on the card once it is unlocked', () => {
    const html = drawer(world(3), 'development');
    expect([...html.matchAll(/data-act="select-lamp" data-lamp="(\w+)"/g)].map((m) => m[1])).toEqual([...OPEN_LAMP_VARIETIES]);
    expect(html).toMatch(/data-lamp="nebula" aria-pressed="true"/);
    expect(html).not.toContain('abyss');
    expect(drawer(world(2), 'development')).not.toContain('select-lamp');
  });

  it('lists a built lamp with its variety and no upgrade', () => {
    const w = world();
    w.act('PLACE', { kind: 'jellyfish_lamp', lampVariety: 'aurora' });
    const html = drawer(w, 'built');
    expect(html).toContain('发光水母灯 · 极光');
    expect(html).toMatch(/data-act="set-lamp" data-uid="[^"]+" data-lamp="aurora" aria-pressed="true"/);
    expect(html).not.toContain('upgrade-building');
    expect(html).not.toContain('已满级');
  });
});
