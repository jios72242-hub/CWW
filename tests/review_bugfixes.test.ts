import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { SeaWsServer } from '../src/server/wsServer.ts';
import { DAMAGED_SAVE_KEY, LocalLoopbackTransport } from '../src/client/net/transport.ts';
import { SHELTER_DEFENSE_CONFIG, shelterFishStats } from '../src/shared/config/shelterDefense.ts';
import { GEAR_CONFIG } from '../src/shared/config/timeAndSurvival.ts';
import { getWallSpec } from '../src/shared/config/walls.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { stepShelterDefense } from '../src/shared/sim/shelterDefense.ts';
import { stepShelterTick } from '../src/shared/sim/shelterSim.ts';
import type { RaftWallState, ShelterFishKind, ShelterFishState, ShelterState } from '../src/shared/types.ts';

// ---- server helpers ----

let nowMs = 0;
let sent: Array<{ playerId: string; msg: ServerMessage }> = [];

function makeCore(store = new MemorySaveStore()): AuthoritativeServerCore {
  return new AuthoritativeServerCore({
    store,
    sender: (playerId, msg) => sent.push({ playerId, msg }),
    nowMsFn: () => nowMs
  });
}

function join(core: AuthoritativeServerCore, token: string, roomCode?: string, from: string | null = null): string {
  return core.handleRawPacket(from, {
    type: 'HELLO',
    protocolVersion: PROTOCOL_VERSION,
    authToken: token,
    playerName: token,
    avatar: 'orange_diver',
    ...(roomCode ? { roomCode } : { createRoom: true })
  })!;
}

function send(core: AuthoritativeServerCore, playerId: string, type: string, body: object): void {
  core.handleRawPacket(playerId, { type, protocolVersion: PROTOCOL_VERSION, ...body });
}

const raidAction = (core: AuthoritativeServerCore, playerId: string, action: string): void =>
  send(core, playerId, 'RAID_ACTION', { action, ...(action === 'START_RAID' ? { withBots: false } : {}) });

function tick(core: AuthoritativeServerCore, count = 1): void {
  for (let i = 0; i < count; i++) {
    nowMs += 50;
    core.stepTick(0.05);
  }
}

/** Two players of one room, both at sea in the same raid. */
function crewAtSea() {
  const core = makeCore();
  const a = join(core, 'token_aaaa_1');
  const roomCode = core.getSession(a)!.roomCode;
  const b = join(core, 'token_bbbb_2', roomCode);
  const save = core.getRoomSave(roomCode)!;
  save.shelter.tutorial.completed = true;
  raidAction(core, a, 'START_RAID');
  raidAction(core, b, 'START_RAID');
  tick(core, 2);
  const raid = core.getActiveRaid(core.getSession(a)!.activeRaidId!)!;
  const avatars = (id: string) => raid.snapshot.players.filter((p) => p.playerId === id);
  const drown = (id: string) => {
    const p = avatars(id)[0];
    p.spawnProtectionSec = 0;
    p.vitals.hp = 0.0001;
    p.vitals.hunger = 0;
    p.vitals.thirst = 0;
    tick(core, 40);
    expect(core.getSession(id)!.mode).toBe('SHELTER');
  };
  const stored = (itemId: string) => save.shelter.storage.find((s) => s.itemId === itemId)?.qty ?? 0;
  return { core, a, b, save, raid, avatars, drown, stored };
}

beforeEach(() => {
  nowMs = 1_700_000_000_000;
  sent = [];
});

describe('Co-op raids: coming home while a teammate is still at sea', () => {
  it('replaces the old avatar when a dead player sets sail again', () => {
    const { core, a, avatars, drown } = crewAtSea();
    drown(a);
    raidAction(core, a, 'START_RAID');
    tick(core, 2);
    expect(avatars(a).map((p) => p.alive)).toEqual([true]);

    const snap = core.buildSnapshotForPlayer(core.getSession(a)!)!;
    expect(snap.raid!.players.find((p) => p.playerId === a)!.alive).toBe(true);
    raidAction(core, a, 'EMERGENCY_EVAC');
    tick(core, 1);
    expect(core.getSession(a)!.mode).toBe('SHELTER');
  });

  it('gives no salvage XP for moving items around at home', () => {
    const { core, a, save, drown } = crewAtSea();
    drown(a);
    save.shelter.storage.push({ itemId: 'driftwood', qty: 50 });
    const xp = save.shelter.progression.totalXp;
    for (let i = 0; i < 5; i++) {
      send(core, a, 'MOVE_ITEM', { from: 'storage', to: 'backpack', itemId: 'driftwood', qty: 5 });
      tick(core);
      send(core, a, 'MOVE_ITEM', { from: 'backpack', to: 'storage', itemId: 'driftwood', qty: 5 });
      tick(core);
    }
    expect(save.shelter.progression.totalXp).toBe(xp);
  });

  it('still counts salvage of the player who is at sea', () => {
    const { core, b, save, avatars } = crewAtSea();
    const xp = save.shelter.progression.totalXp;
    avatars(b)[0].inventory.backpack.push({ itemId: 'driftwood', qty: 5 });
    tick(core);
    expect(save.shelter.progression.totalXp).toBeGreaterThan(xp);
  });
});

describe('Raid bounties', () => {
  function withFinishedBounty() {
    const crew = crewAtSea();
    const bounties = crew.raid.snapshot.bounties!;
    bounties.splice(1);
    bounties[0].completed = true;
    const extract = (id: string) => {
      const p = crew.avatars(id)[0];
      const beacon = crew.raid.snapshot.beacons.find((x) => x.teamId === p.teamId)!;
      p.x = beacon.x;
      p.z = beacon.z;
      crew.core.getSession(id)!.lastInput = {
        seq: 1, moveX: 0, moveZ: 0, diveDelta: 0, sprint: false, extractHold: true
      };
      for (let i = 0; i < 400 && crew.core.getSession(id)!.mode === 'SEA_RAID'; i++) {
        p.vitals.hp = 100;
        tick(crew.core);
      }
      expect(crew.core.getSession(id)!.mode).toBe('SHELTER');
    };
    return { ...crew, bounty: bounties[0], extract };
  }

  it('pays the shared storage once, not once per teammate', () => {
    const { a, b, bounty, stored, extract } = withFinishedBounty();
    const before = stored(bounty.rewardItemId);
    extract(a);
    expect(stored(bounty.rewardItemId)).toBe(before + bounty.rewardQty);
    extract(b);
    expect(stored(bounty.rewardItemId)).toBe(before + bounty.rewardQty);
  });

  it('pays nothing for an emergency evac and leaves the reward to a teammate who extracts', () => {
    const { core, a, b, bounty, stored, extract } = withFinishedBounty();
    const before = stored(bounty.rewardItemId);
    for (let i = 0; i < 3; i++) {
      raidAction(core, a, 'EMERGENCY_EVAC');
      tick(core, 2);
      raidAction(core, a, 'START_RAID');
      tick(core, 2);
    }
    expect(stored(bounty.rewardItemId)).toBe(before);
    extract(b);
    expect(stored(bounty.rewardItemId)).toBe(before + bounty.rewardQty);
  });
});

describe('Rooms and sessions', () => {
  it('applies the respawn-beacon bonus to a room that joins an open raid', () => {
    const core = makeCore();
    const host = (token: string) => {
      const id = join(core, token);
      const code = core.getSession(id)!.roomCode;
      const { shelter } = core.getRoomSave(code)!;
      shelter.tutorial.completed = true;
      shelter.buildings.push({
        uid: 'rb', kind: 'respawn_beacon', gx: 0, gz: 0, level: 3, rotation: 0,
        progressSec: 0, readyQty: 0, hp: 100, maxHp: 100
      });
      return { id, code };
    };
    const first = host('token_first_1');
    const second = host('token_second_2');
    raidAction(core, first.id, 'START_RAID');
    raidAction(core, second.id, 'START_RAID');
    const raid = core.getActiveRaid(core.getSession(second.id)!.activeRaidId!)!;
    expect(core.getSession(first.id)!.activeRaidId).toBe(raid.snapshot.raidId);
    const mult = raid.teamExtractionSpeedMult.get(first.code)!;
    expect(mult).toBeGreaterThan(1);
    expect(raid.teamExtractionSpeedMult.get(second.code)).toBe(mult);
  });

  it('forgets the old session when switching rooms changes the player id', () => {
    const store = new MemorySaveStore();
    const before = makeCore(store);
    const roomA = before.getSession(join(before, 'token_host_1'))!.roomCode;
    before.persistAllRooms();

    const core = makeCore(store); // server restart
    const roomB = core.getSession(join(core, 'token_other_9'))!.roomCode;
    const inB = join(core, 'token_host_1', roomB);
    const inA = join(core, 'token_host_1', roomA, inB);
    expect(inA).not.toBe(inB);
    expect(core.getSession(inB)).toBeUndefined();
    expect(core.getSession(inA)!.online).toBe(true);
  });
});

describe('One connection seats one player', () => {
  it('signs the previous player off when the same socket says hello as somebody else', async () => {
    const server = new SeaWsServer(new MemorySaveStore(), { helloMinIntervalMs: 0 });
    const port = await server.start(0);
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    try {
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      const seat = (authToken: string): Promise<string> =>
        new Promise((resolve) => {
          socket.onmessage = (ev) => {
            const msg = JSON.parse(String(ev.data)) as ServerMessage;
            if (msg.type === 'WELCOME' && msg.authToken === authToken) resolve(msg.playerId);
          };
          socket.send(
            JSON.stringify({
              type: 'HELLO', protocolVersion: PROTOCOL_VERSION, authToken, playerName: 'x',
              avatar: 'orange_diver', createRoom: true
            })
          );
        });
      const first = await seat('token_seat_one');
      const second = await seat('token_seat_two');
      expect(second).not.toBe(first);
      expect(server.core.getSession(first)!.online).toBe(false);
      expect(server.core.getSession(second)!.online).toBe(true);
    } finally {
      socket.close();
      await server.stop();
    }
  });
});

// ---- single-player save ----

describe('Single-player save', () => {
  const SAVE_KEY = 'sea_comeback_save_v2';
  let disk: Map<string, string>;
  let full = false;
  let notices: string[] = [];

  function startGame(): LocalLoopbackTransport {
    const transport = new LocalLoopbackTransport();
    transport.onMessage((msg) => {
      if (msg.type === 'EVENT_NOTICE') notices.push(msg.text);
    });
    transport.connect({ authToken: 'token_solo_1', playerName: 'solo', avatar: 'orange_diver' });
    return transport;
  }

  /** Long enough for queued save warnings to reach the player. */
  function play(game: LocalLoopbackTransport): void {
    for (let i = 0; i < 60; i++) game.stepLocal(0.05);
  }

  beforeEach(() => {
    disk = new Map();
    full = false;
    notices = [];
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => disk.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (full) throw new Error('QuotaExceededError');
          disk.set(k, v);
        },
        removeItem: (k: string) => disk.delete(k)
      }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps a copy of an unreadable save before starting over', () => {
    startGame().saveNow();
    const damaged = disk.get(SAVE_KEY)!.slice(0, 500);
    disk.set(SAVE_KEY, damaged);
    const game = startGame();
    game.saveNow();
    play(game);
    expect(disk.get(DAMAGED_SAVE_KEY)).toBe(damaged);
    expect(JSON.parse(disk.get(SAVE_KEY)!).roomCode).toBe('SOLO01');
    expect(notices.filter((t) => t.includes('已损坏'))).toHaveLength(1);

    // The healthy save that replaced it loads without touching the copy or warning again.
    play(startGame());
    expect(disk.get(DAMAGED_SAVE_KEY)).toBe(damaged);
    expect(notices.filter((t) => t.includes('已损坏'))).toHaveLength(1);
  });

  it('reports a failed write, warns once, and recovers', () => {
    const game = startGame();
    expect(game.saveNow()).toBe(true);
    full = true;
    expect(game.saveNow()).toBe(false);
    expect(game.saveNow()).toBe(false);
    play(game);
    expect(notices.filter((t) => t.includes('存档写入失败'))).toHaveLength(1);
    full = false;
    expect(game.saveNow()).toBe(true);
  });

  it('drops the backpack when the page is left at sea, like a lost connection online', () => {
    const game = startGame();
    game.send({ type: 'RAID_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_RAID', withBots: false });
    game.stepLocal(0.05);
    const core = (game as unknown as { core: AuthoritativeServerCore }).core;
    const playerId = (game as unknown as { boundPlayerId: string }).boundPlayerId;
    const session = core.getSession(playerId)!;
    expect(session.mode).toBe('SEA_RAID');
    session.profile.inventory.backpack.push({ itemId: 'titanium_frame', qty: 3 });
    game.saveNow(); // an autosave in the middle of the raid
    game.disconnect(); // what `pagehide` does
    game.saveNow(); // the visibility handler that fires right after it
    const saved = JSON.parse(disk.get(SAVE_KEY)!);
    expect(saved.profiles.token_solo_1.inventory.backpack).toEqual([]);
  });
});

// ---- base defense ----

function raft(cells: Array<[number, number]>): ShelterState {
  const sh = createInitialShelterState('LAND01');
  sh.tiles = cells.map(([gx, gz]) => ({ gx, gz, tier: 1, hp: 1e6, maxHp: 1e6 }));
  sh.buildings = [];
  sh.walls = [];
  sh.barricades = [];
  sh.defense.phase = 'WAVE';
  sh.defense.wave = 1;
  sh.defense.prepSec = 1e9;
  sh.weatherPhase = 'CLEAR';
  sh.weatherTimerSec = 1e9;
  return sh;
}

function square(half: number, keep: (gx: number, gz: number) => boolean = () => true): Array<[number, number]> {
  const cells: Array<[number, number]> = [];
  for (let gx = -half; gx <= half; gx++) {
    for (let gz = -half; gz <= half; gz++) if (keep(gx, gz)) cells.push([gx, gz]);
  }
  return cells;
}

function addFish(sh: ShelterState, kind: ShelterFishKind, x: number, z: number, target: [number, number]): ShelterFishState {
  const stats = shelterFishStats(kind, 1, 'CLEAR');
  const fish: ShelterFishState = {
    uid: `fish_${sh.defense.fish.length}_${kind}`, kind, x, y: 0.2, z, angle: 0, hp: 1e6, maxHp: 1e6,
    speed: stats.speed, targetGx: target[0], targetGz: target[1], biteCooldownSec: 0.6, biteFlashSec: 0,
    collisionRadius: stats.collisionRadius, attackKind: stats.attackKind, attackAnimSec: 0,
    aiState: 'APPROACH', stateTimerSec: 0, chargeSec: 0, targetUid: null, scale: stats.scale
  };
  sh.defense.fish.push(fish);
  return fish;
}

function run(sh: ShelterState, seconds: number, each?: () => void): void {
  for (let i = 0; i < seconds * 20; i++) {
    sh.worldTimeSec += 0.05;
    stepShelterDefense(sh, 0.05);
    each?.();
  }
}

describe('Fish against the deck', () => {
  const shapes: Array<[string, Array<[number, number]>]> = [
    ['a square raft', square(2)],
    ['an L-shaped raft', square(2, (x, z) => !(x > 0 && z > 0))],
    ['a raft with a one-plate bay', square(2, (x, z) => !(x === 0 && z > -1))],
    ['a raft with a hole', square(2, (x, z) => !(x === 0 && z === 0))]
  ];
  for (const [name, cells] of shapes) {
    it(`always finds a plate to bite on ${name}, from any side, without entering the deck`, () => {
      const has = new Set(cells.map(([x, z]) => `${x},${z}`));
      const edges = cells.filter(([x, z]) =>
        [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => !has.has(`${x + dx},${z + dz}`))
      );
      for (const kind of ['darter', 'shark'] as const) {
        for (const from of [0, 1, 2, 3]) {
          for (const target of edges) {
            const sh = raft(cells);
            const angle = 0.4 + from * (Math.PI / 2);
            const fish = addFish(sh, kind, Math.cos(angle) * 16, Math.sin(angle) * 16, target);
            let bit = false;
            run(sh, 30, () => {
              bit ||= fish.attackAnimSec > 0;
              for (const [x, z] of cells) {
                const inside =
                  Math.abs(fish.x - x * 3) < 1.5 + fish.collisionRadius - 0.01 &&
                  Math.abs(fish.z - z * 3) < 1.5 + fish.collisionRadius - 0.01;
                if (inside) throw new Error(`${kind} swam into plate ${x},${z}`);
              }
            });
            expect(bit, `${kind} from side ${from} after plate ${target}`).toBe(true);
          }
        }
      }
    });
  }

  it('puts a fish back into open water when a plate is laid over it', () => {
    const sh = raft(square(1));
    const fish = addFish(sh, 'darter', 6, 0, [1, 0]);
    sh.tiles.push({ gx: 2, gz: 0, tier: 1, hp: 1e6, maxHp: 1e6 });
    fish.targetGx = 2;
    run(sh, 0.05);
    const reach = 1.5 + fish.collisionRadius - 0.01;
    expect(sh.tiles.some((t) => Math.abs(fish.x - t.gx * 3) < reach && Math.abs(fish.z - t.gz * 3) < reach)).toBe(false);
  });
});

describe('Base defense rules', () => {
  it('sends the waterspout the way the swordfish is facing', () => {
    const sh = raft(square(2));
    const fish = addFish(sh, 'vortex_swordfish', -14, 0, [-2, 0]);
    for (let i = 0; i < 1200 && sh.defense.microWeather!.length === 0; i++) run(sh, 0.05);
    const spout = sh.defense.microWeather![0];
    expect(spout.type).toBe('waterspout');
    const speed = Math.hypot(spout.vx!, spout.vz!);
    expect(spout.vx! / speed).toBeCloseTo(Math.sin(fish.angle), 1);
    expect(spout.vz! / speed).toBeCloseTo(Math.cos(fish.angle), 1);
    expect(spout.vx!).toBeGreaterThan(2); // from the west, onto the raft
  });

  it('counts the flat wall reflection per bite, not per tick, against a saw', () => {
    const sh = raft([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]);
    const spec = getWallSpec('spike_fortress', 1);
    const wall: RaftWallState = { uid: 'w', kind: 'spike_fortress', gx: 1, gz: 0, side: 'E', level: 1, hp: 1e5, maxHp: 1e5 };
    sh.walls = [wall];
    const fish = addFish(sh, 'chainsaw_sawfish', 10, 0, [1, 0]);
    for (let i = 0; i < 1200 && wall.hp === 1e5; i++) run(sh, 0.05);
    const wallBefore = wall.hp;
    const fishBefore = fish.hp;
    run(sh, 5);
    const dealt = wallBefore - wall.hp;
    expect(dealt).toBeGreaterThan(0);
    expect(fishBefore - fish.hp).toBeCloseTo(dealt * spec.reflectRatio + spec.reflectFlat * 5, 1);
  });

  it('brings rogue swells at every captain level from 6 on, without gaps', () => {
    const swellsInTenMinutes = (level: number): number => {
      const sh = raft(square(1));
      sh.progression.level = level;
      sh.defense.wave = Math.max(1, Math.floor(level / 3));
      run(sh, 600);
      return sh.defense.surgeSeq;
    };
    expect(SHELTER_DEFENSE_CONFIG.surgeFromLevel).toBe(6);
    expect([1, 3, 5].map(swellsInTenMinutes)).toEqual([0, 0, 0]);
    const later = [6, 8, 9, 11, 12, 15, 18, 21, 30].map(swellsInTenMinutes);
    expect(later[0]).toBeGreaterThan(10);
    expect(new Set(later).size).toBe(1);
  });

  it('never mends a badly damaged plate during a storm', () => {
    const sh = raft([[0, 0], [1, 0], [2, 0]]);
    sh.tiles[0].hp = 3;
    sh.tiles[1].hp = 15.01;
    sh.tiles[2].hp = 80;
    sh.weatherPhase = 'STORM_ACTIVE';
    for (let i = 0; i < 100; i++) stepShelterTick(sh, 0.05);
    expect(sh.tiles[0].hp).toBe(3);
    expect(sh.tiles[1].hp).toBe(15);
    expect(sh.tiles[2].hp).toBeLessThan(80);
  });

  it('limits manual strikes at the base to the weapon cooldown', () => {
    const core = makeCore();
    const id = join(core, 'token_strike_1');
    const session = core.getSession(id)!;
    const { shelter } = core.getRoomSave(session.roomCode)!;
    shelter.tutorial.completed = true;
    shelter.defense.phase = 'WAVE';
    const fish = addFish(shelter, 'shark', session.shelterPos.x + 8, session.shelterPos.z, [0, 0]);
    const strike = () => send(core, id, 'BUILD_ACTION', { action: 'SHELTER_STRIKE', gx: 0, gz: 0 });

    strike();
    const perHit = 1e6 - fish.hp;
    expect(perHit).toBeGreaterThan(0);
    for (let i = 0; i < 30; i++) strike();
    expect(1e6 - fish.hp).toBe(perHit);

    nowMs += GEAR_CONFIG.weaponByLevel[1].cooldownSec * 1000;
    strike();
    expect(1e6 - fish.hp).toBe(perHit * 2);
  });
});
