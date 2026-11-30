import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';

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
    authToken: 'capture-server-token',
    playerName: '俘虏测试员',
    avatar: 'orange_diver',
    createRoom: true
  })!;
  core.handleRawPacket(pid, {
    type: 'RAID_ACTION',
    protocolVersion: PROTOCOL_VERSION,
    action: 'START_RAID',
    withBots: false
  });
  const session = core.getSession(pid)!;
  const raid = core.getActiveRaid(session.activeRaidId!)!;
  return { core, sent, pid, session, raid };
}

describe('Server integration · hooked pirates become shelter captives', () => {
  it('converts a RaidCaptureEvent into a captive and respects the beacon capacity', () => {
    const { core, sent, pid, session, raid } = makeCore();
    const room = core.getRoomSave(session.roomCode)!;
    // Starter beacon is Lv1 => capacity 1.
    raid.capturedPirates.push({
      playerId: pid,
      teamId: session.teamId,
      pirateName: '黑鳍斥候艇',
      tier: 1
    });
    core.stepTick(0.05);
    const shelter = core.getRoomSave(session.roomCode)!.shelter;
    expect(shelter.captives).toHaveLength(1);
    expect(shelter.captives[0].name).toBe('黑鳍斥候艇');
    expect(sent.some((n) => n.msg.type === 'EVENT_NOTICE' && n.msg.text.includes('俘虏 +1'))).toBe(
      true
    );

    // Capacity is full: the second pirate is turned away instead of overflowing the raft.
    raid.capturedPirates.push({
      playerId: pid,
      teamId: session.teamId,
      pirateName: '铁锈劫掠艇',
      tier: 2
    });
    core.stepTick(0.05);
    expect(core.getRoomSave(session.roomCode)!.shelter.captives).toHaveLength(1);
    expect(
      sent.some(
        (n) =>
          n.msg.type === 'EVENT_NOTICE' &&
          (n.msg.text.includes('工位已满') || n.msg.text.includes('又溜了'))
      )
    ).toBe(true);
    // The room was persisted with the new captive roster.
    expect(room.shelter.captives.length).toBeGreaterThanOrEqual(1);
  });
});
