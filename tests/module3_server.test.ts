import { describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';

function boot() {
  const sent: Array<{ pid: string; msg: ServerMessage }> = [];
  const core = new AuthoritativeServerCore({
    store: new MemorySaveStore(),
    sender: (pid, msg) => sent.push({ pid, msg }),
    nowMsFn: () => 1_700_000_000_000
  });
  const pid = core.handleRawPacket(null, {
    type: 'HELLO',
    protocolVersion: PROTOCOL_VERSION,
    authToken: 'module3-server-token',
    playerName: '模块三测试员',
    avatar: 'orange_diver',
    createRoom: true
  })!;
  const session = core.getSession(pid)!;
  const room = core.getRoomSave(session.roomCode)!;
  return { core, sent, pid, session, room };
}

describe('Module 3 · server actions', () => {
  it('jettisons cargo into a chum bag and reports it', () => {
    const { core, sent, pid, session } = boot();
    core.handleRawPacket(pid, {
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'START_RAID',
      withBots: false
    });
    const raid = core.getActiveRaid(core.getSession(pid)!.activeRaidId!)!;
    const sim = raid.snapshot.players.find((p) => p.playerId === pid)!;
    sim.aboardBoat = true;
    sim.spawnProtectionSec = 0;
    sim.x = 0;
    sim.z = 0;
    sim.facingAngle = 0;
    sim.inventory.backpack = [{ itemId: 'driftwood', qty: 5 }];
    core.handleRawPacket(pid, {
      type: 'RAID_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'JETTISON',
      withBots: false
    });
    expect(sim.inventory.backpack.find((s) => s.itemId === 'driftwood')?.qty ?? 0).toBe(4);
    expect(sim.jettisonBoostSec).toBeGreaterThan(1);
    expect(raid.snapshot.lootBags.some((b) => b.ownerName === '甩货诱饵')).toBe(true);
    expect(
      sent.some(
        (n) => n.msg.type === 'EVENT_NOTICE' && n.msg.text.includes('甩出')
      )
    ).toBe(true);
    expect(session.mode).toBe('SEA_RAID');
  });

  it('opens a sealed crate for a shelter player and consumes exactly one', () => {
    const { core, room, pid, sent } = boot();
    room.shelter.storage.push({ itemId: 'sealed_crate', qty: 2 });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    core.handleRawPacket(pid, {
      type: 'CRAFT_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'OPEN_CRATE'
    });
    const left = room.shelter.storage
      .filter((s) => s.itemId === 'sealed_crate')
      .reduce((n, s) => n + s.qty, 0);
    expect(left).toBe(1);
    expect(
      sent.some(
        (n) => n.msg.type === 'EVENT_NOTICE' && n.msg.text.includes('拆箱成功')
      )
    ).toBe(true);
    random.mockRestore();
  });

  it('resolves an NPC trade through the authoritative NPC_ACTION handler', () => {
    const { core, room, pid, sent } = boot();
    room.shelter.tutorial.completed = true;
    room.shelter.npcEvents = {
      nextEventSec: 80,
      activeEventId: 'sui_fish',
      activeRemainingSec: 60,
      completed: 0,
      lastEventId: 'sui_fish'
    };
    room.shelter.storage.push({ itemId: 'raw_fish', qty: 6 });
    core.handleRawPacket(pid, {
      type: 'NPC_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      eventId: 'sui_fish',
      optionId: 'accept'
    });
    expect(room.shelter.npcEvents.activeEventId).toBeNull();
    expect(
      room.shelter.storage.filter((s) => s.itemId === 'scrap_alloy').reduce((n, s) => n + s.qty, 0)
    ).toBeGreaterThanOrEqual(5);
    expect(
      sent.some(
        (n) => n.msg.type === 'EVENT_NOTICE' && n.msg.text.includes('老隋')
      )
    ).toBe(true);
  });
});
