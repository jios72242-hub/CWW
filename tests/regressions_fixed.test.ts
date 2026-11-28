import { describe, expect, it } from 'vitest';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { SeaWsServer } from '../src/server/wsServer.ts';
import { GEAR_CONFIG, SURVIVAL_CONFIG } from '../src/shared/config/timeAndSurvival.ts';
import { ITEMS } from '../src/shared/config/items.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { stepShelterTick } from '../src/shared/sim/shelterSim.ts';
import { useConsumableItem } from '../src/shared/sim/survivalSim.ts';
import type { PlayerVitals } from '../src/shared/types.ts';

const HELLO = (token: string, extra: Record<string, unknown> = {}) => ({
  type: 'HELLO',
  protocolVersion: PROTOCOL_VERSION,
  authToken: token,
  playerName: `T-${token}`,
  avatar: 'orange_diver',
  ...extra
});

const RAID = (action: 'START_RAID' | 'RESPAWN_SHELTER' | 'SKIP_TUTORIAL', extra: Record<string, unknown> = {}) => ({
  type: 'RAID_ACTION',
  protocolVersion: PROTOCOL_VERSION,
  action,
  ...extra
});

const MOVE = (from: 'backpack' | 'securePod' | 'storage', to: 'backpack' | 'securePod' | 'storage', itemId: string, qty: number) => ({
  type: 'MOVE_ITEM',
  protocolVersion: PROTOCOL_VERSION,
  from,
  to,
  itemId,
  qty
});

const USE = (itemId: string, fromStorage = false) => ({
  type: 'USE_CONSUMABLE',
  protocolVersion: PROTOCOL_VERSION,
  itemId,
  fromStorage
});

const storageQty = (core: AuthoritativeServerCore, roomCode: string, itemId: string): number =>
  core.getRoomSave(roomCode)?.shelter.storage.find((s) => s.itemId === itemId)?.qty ?? 0;

async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs = 5000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

async function connectWs(url: string): Promise<{
  ws: WebSocket;
  inbox: ServerMessage[];
  send(msg: unknown): void;
  waitFor(pred: (m: ServerMessage) => boolean, timeoutMs?: number): Promise<ServerMessage>;
}> {
  const ws = new WebSocket(url);
  const inbox: ServerMessage[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', (e) => reject(e), { once: true });
  });
  ws.addEventListener('message', (ev) => inbox.push(JSON.parse(String(ev.data)) as ServerMessage));
  return {
    ws,
    inbox,
    send(msg: unknown) {
      ws.send(JSON.stringify(msg));
    },
    async waitFor(pred, timeoutMs = 5000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const hit = inbox.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('Timeout waiting for WS message');
    }
  };
}

describe('Regression fixes: raid exit, vitals sync and connection lifecycle', () => {
  it('drops unextracted loot and removes the avatar when a raider disconnects', () => {
    const core = new AuthoritativeServerCore();
    const pid = core.handleRawPacket(null, HELLO('disc_token_1', { createRoom: true }))!;
    const session = core.getSession(pid)!;
    const roomCode = session.roomCode;
    // This regression covers the normal (post-tutorial) death penalty; teaching raids are
    // covered separately and intentionally waive the durability loss.
    core.getRoomSave(roomCode)!.shelter.tutorial.completed = true;

    core.handleRawPacket(pid, RAID('START_RAID', { withBots: false }));
    expect(session.mode).toBe('SEA_RAID');
    const raidId = session.activeRaidId!;
    const raid = core.getActiveRaid(raidId)!;
    const sim = raid.snapshot.players.find((p) => p.playerId === pid)!;

    session.profile.inventory.backpack.push({ itemId: 'driftwood', qty: 3 });
    session.profile.inventory.securePod.push({ itemId: 'treasure_cask', qty: 1 });
    const durabilityBefore = session.profile.gear.durability;
    const storageWoodBefore = storageQty(core, roomCode, 'driftwood');

    core.handleDisconnect(pid);

    expect(session.mode).toBe('SHELTER');
    expect(session.activeRaidId).toBeNull();
    expect(session.profile.inventory.backpack).toEqual([]);
    // Secure pod is the death-safety container and must survive the drop.
    expect(session.profile.inventory.securePod).toEqual([{ itemId: 'treasure_cask', qty: 1 }]);
    expect(durabilityBefore - session.profile.gear.durability).toBe(GEAR_CONFIG.deathDurabilityLoss);
    expect(session.profile.vitals.hp).toBe(SURVIVAL_CONFIG.respawnHp);
    expect(sim.alive).toBe(false);
    // The backpack contents fell on the sea floor, they were not banked into the shelter.
    expect(raid.snapshot.lootBags.some((b) => b.items.some((i) => i.itemId === 'driftwood' && i.qty === 3))).toBe(true);
    expect(storageQty(core, roomCode, 'driftwood')).toBe(storageWoodBefore);
    // Last human left the raid: it is torn down immediately.
    expect(core.getActiveRaid(raidId)).toBeNull();
    expect(raid.snapshot.players.some((p) => p.playerId === pid)).toBe(false);
  });

  it('RESPAWN_SHELTER cannot bank sea loot mid-raid nor heal for free in the shelter', () => {
    const core = new AuthoritativeServerCore();
    const pid = core.handleRawPacket(null, HELLO('respawn_token_1', { createRoom: true }))!;
    const session = core.getSession(pid)!;
    const roomCode = session.roomCode;

    core.handleRawPacket(pid, RAID('START_RAID', { withBots: false }));
    session.profile.inventory.backpack.push({ itemId: 'scrap_alloy', qty: 2 });
    const alloyBefore = storageQty(core, roomCode, 'scrap_alloy');

    core.handleRawPacket(pid, RAID('RESPAWN_SHELTER'));
    expect(session.mode).toBe('SHELTER');
    expect(session.activeRaidId).toBeNull();
    expect(session.profile.inventory.backpack).toEqual([]);

    // Attempting to move the (now dropped) loot into the chest must do nothing.
    core.handleRawPacket(pid, MOVE('backpack', 'storage', 'scrap_alloy', 2));
    expect(storageQty(core, roomCode, 'scrap_alloy')).toBe(alloyBefore);

    // Standing at home, the legacy packet must not act as a free full heal.
    session.profile.vitals.hp = 12;
    session.profile.vitals.hunger = 7;
    session.profile.vitals.thirst = 9;
    core.handleRawPacket(pid, RAID('RESPAWN_SHELTER'));
    expect(session.profile.vitals.hp).toBe(12);
    expect(session.profile.vitals.hunger).toBe(7);
    expect(session.profile.vitals.thirst).toBe(9);
  });

  it('keeps HUD vitals in sync with the raid avatar so consumables cannot resurrect stale HP', () => {
    const core = new AuthoritativeServerCore();
    const pid = core.handleRawPacket(null, HELLO('vitals_token_1', { createRoom: true }))!;
    const session = core.getSession(pid)!;
    session.profile.inventory.backpack.push({ itemId: 'med_gel', qty: 2 });

    core.handleRawPacket(pid, RAID('START_RAID', { withBots: false }));
    const raid = core.getActiveRaid(session.activeRaidId!)!;
    const sim = raid.snapshot.players.find((p) => p.playerId === pid)!;

    // Authoritative damage (as if a pirate hit us) then a normal server tick.
    sim.vitals.hp = 30;
    core.stepTick(0.05);
    expect(session.profile.vitals).toBe(sim.vitals);
    expect(core.buildSnapshotForPlayer(session)!.selfVitals.hp).toBeCloseTo(30, 5);

    const heal = ITEMS.med_gel.restoreHp ?? 0;
    core.handleRawPacket(pid, USE('med_gel'));
    expect(sim.vitals.hp).toBeCloseTo(Math.min(sim.vitals.maxHp, 30 + heal), 5);
    expect(session.profile.vitals).toBe(sim.vitals);

    // More damage, then a second gel: it must heal from the CURRENT hp, never jump back
    // to the pre-damage value (the old free-heal exploit).
    sim.vitals.hp = 12;
    core.stepTick(0.05);
    expect(session.profile.vitals.hp).toBeCloseTo(12, 5);
    core.handleRawPacket(pid, USE('med_gel'));
    expect(sim.vitals.hp).toBeCloseTo(Math.min(sim.vitals.maxHp, 12 + heal), 5);
    expect(session.profile.vitals).toBe(sim.vitals);
  });

  it('does not waste a consumable on a stat that is already full', () => {
    const inv = {
      maxSlots: GEAR_CONFIG.backpackSlots,
      maxWeightKg: GEAR_CONFIG.backpackMaxWeightKg,
      backpack: [{ itemId: 'water_pouch' as const, qty: 1 }],
      securePod: []
    };
    const vitals: PlayerVitals = {
      hp: 100,
      maxHp: 100,
      hunger: 100,
      maxHunger: 100,
      thirst: 100,
      maxThirst: 100,
      stamina: 100,
      maxStamina: 100,
      oxygen: 100,
      maxOxygen: 100
    };

    const blocked = useConsumableItem({
      inv,
      storage: [],
      vitals,
      itemId: 'water_pouch',
      fromStorage: false,
      inRaid: true
    });
    expect(blocked.ok).toBe(false);
    expect(inv.backpack).toHaveLength(1);
    expect(vitals.thirst).toBe(100);

    vitals.thirst = 40;
    const allowed = useConsumableItem({
      inv,
      storage: [],
      vitals,
      itemId: 'water_pouch',
      fromStorage: false,
      inRaid: true
    });
    expect(allowed.ok).toBe(true);
    expect(inv.backpack).toHaveLength(0);
    expect(vitals.thirst).toBeGreaterThan(40);
  });

  it('cleans up the connection and marks the player offline on a graceful WebSocket close', async () => {
    const server = new SeaWsServer();
    const port = await server.start(0, '127.0.0.1');
    const url = `ws://127.0.0.1:${port}`;
    const healthUrl = `http://127.0.0.1:${port}/health`;
    const connections = async (): Promise<number> => {
      const res = await fetch(healthUrl);
      const body = (await res.json()) as { connections: number };
      return body.connections;
    };

    const a = await connectWs(url);
    const b = await connectWs(url);
    try {
      a.send(HELLO('ws_cleanup_a', { createRoom: true }));
      const welcomeA = (await a.waitFor((m) => m.type === 'WELCOME')) as Extract<ServerMessage, { type: 'WELCOME' }>;
      b.send(HELLO('ws_cleanup_b', { roomCode: welcomeA.roomCode }));
      await b.waitFor((m) => m.type === 'WELCOME');
      await waitUntil(async () => (await connections()) === 2, 5000, 'two live connections');

      b.ws.close();
      // Before the fix this never dropped: the close frame marked the conn closed and the
      // socket close handler early-returned, so /health kept counting a dead connection.
      await waitUntil(async () => (await connections()) === 1, 5000, 'one live connection after close');

      // Teammates must see the player go offline instead of as a phantom.
      await waitUntil(() => {
        const snaps = a.inbox.filter(
          (m): m is Extract<ServerMessage, { type: 'WORLD_SNAPSHOT' }> => m.type === 'WORLD_SNAPSHOT'
        );
        const last = snaps[snaps.length - 1];
        return Boolean(last?.snapshot.members.some((mb) => mb.name === 'T-ws_cleanup_b' && mb.online === false));
      }, 5000, 'teammate offline snapshot');
    } finally {
      a.ws.close();
      await server.stop();
    }
  });

  it('reduces storm damage on Lv3 reinforced raft tiles more than Lv2 and Lv1', () => {
    const shelter = createInitialShelterState('STORM3');
    shelter.weatherPhase = 'STORM_ACTIVE';
    shelter.weatherTimerSec = 30;
    shelter.tiles = [
      { gx: -1, gz: 0, tier: 1, hp: 100, maxHp: 100 },
      { gx: 0, gz: 0, tier: 2, hp: 100, maxHp: 220 },
      { gx: 1, gz: 0, tier: 3, hp: 100, maxHp: 380 }
    ];

    stepShelterTick(shelter, 10);

    const dmgLv1 = 100 - shelter.tiles[0].hp;
    const dmgLv2 = 100 - shelter.tiles[1].hp;
    const dmgLv3 = 100 - shelter.tiles[2].hp;
    expect(dmgLv1).toBeGreaterThan(dmgLv2);
    expect(dmgLv2).toBeGreaterThan(dmgLv3);
    expect(dmgLv3 / dmgLv1).toBeCloseTo(0.15, 2);
  });

  it('does not falsely advance tutorial when pre-packed backpack items enter a teaching raid', () => {
    const core = new AuthoritativeServerCore();
    const pid = core.handleRawPacket(null, HELLO('prepack_tut', { createRoom: true }))!;
    const session = core.getSession(pid)!;
    const roomCode = session.roomCode;

    session.profile.inventory.backpack.push({ itemId: 'dried_fish', qty: 2 });
    core.handleRawPacket(pid, RAID('START_RAID', { withBots: false }));
    core.stepTick(0.05);

    expect(core.getRoomSave(roomCode)?.shelter.tutorial.step).toBe('AWAIT_FIRST_SALVAGE');
  });

  it('keeps raid and session inventory synced on MOVE_ITEM without triggering SALVAGE_STORED', () => {
    const core = new AuthoritativeServerCore();
    const pid = core.handleRawPacket(null, HELLO('move_mid_raid', { createRoom: true }))!;
    const session = core.getSession(pid)!;
    const roomCode = session.roomCode;

    session.profile.inventory.securePod.push({ itemId: 'polymer_scrap', qty: 1 });
    core.handleRawPacket(pid, RAID('START_RAID', { withBots: false }));
    const raid = core.getActiveRaid(session.activeRaidId!)!;
    const sim = raid.snapshot.players.find((p) => p.playerId === pid)!;

    // Move item from securePod to backpack mid-raid
    core.handleRawPacket(pid, MOVE('securePod', 'backpack', 'polymer_scrap', 1));
    expect(sim.inventory.backpack).toEqual([{ itemId: 'polymer_scrap', qty: 1 }]);
    expect(sim.inventory.securePod).toEqual([]);
    expect(session.profile.inventory).toBe(sim.inventory);

    core.stepTick(0.05);
    expect(core.getRoomSave(roomCode)?.shelter.tutorial.step).toBe('AWAIT_FIRST_SALVAGE');
  });

  it('abandons old raid cleanly when switching rooms via HELLO', () => {
    const core = new AuthoritativeServerCore();
    const pid = core.handleRawPacket(null, HELLO('switch_room_tok', { createRoom: true }))!;
    const session1 = core.getSession(pid)!;
    const room1 = session1.roomCode;

    core.handleRawPacket(pid, RAID('START_RAID', { withBots: false }));
    const oldRaidId = session1.activeRaidId!;
    expect(session1.mode).toBe('SEA_RAID');
    expect(core.getActiveRaid(oldRaidId)).not.toBeNull();

    core.handleRawPacket(pid, HELLO('switch_room_tok', { createRoom: true }));
    const session2 = core.getSession(pid)!;
    expect(session2.roomCode).not.toBe(room1);
    expect(session2.mode).toBe('SHELTER');
    expect(session2.activeRaidId).toBeNull();
    expect(core.getActiveRaid(oldRaidId)).toBeNull();
  });
});
