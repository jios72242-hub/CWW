import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileRoomSaveStore } from '../src/server/persistence.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { PROTOCOL_VERSION } from '../src/shared/protocol/messages.ts';
import { createNewRoomSaveV2 } from '../src/shared/save/saveMigration.ts';
import { countItemInStacks } from '../src/shared/sim/inventory.ts';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cww-save-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

function hello(authToken: string, extra: Record<string, unknown> = {}): unknown {
  return {
    type: 'HELLO',
    protocolVersion: PROTOCOL_VERSION,
    authToken,
    playerName: '落盘测试员',
    avatar: 'orange_diver',
    createRoom: true,
    ...extra
  };
}

function stepSeconds(core: AuthoritativeServerCore, seconds: number): void {
  const steps = Math.ceil(seconds / 0.05);
  for (let i = 0; i < steps; i++) core.stepTick(0.05);
}

describe('async room persistence (P0)', () => {
  it('coalesces a burst of saves into a write of the newest snapshot', async () => {
    const store = new FileRoomSaveStore(tempDir());
    const save = createNewRoomSaveV2('BURST1');
    for (let qty = 1; qty <= 5; qty++) {
      save.shelter.storage = [{ itemId: 'driftwood', qty }];
      void store.queueSaveRoom(save);
    }
    await store.flush();

    const onDisk = store.loadRoom('BURST1');
    expect(onDisk?.shelter.storage.find((s) => s.itemId === 'driftwood')?.qty).toBe(5);
    // Five queued saves collapse into the first write plus one write of the latest state.
    expect(store.writes).toBeLessThanOrEqual(2);
  });

  it('reports pending writes, drains on flush and leaves no temp files', async () => {
    const dir = tempDir();
    const store = new FileRoomSaveStore(dir);
    const save = createNewRoomSaveV2('FLUSH1');

    const queued = store.queueSaveRoom(save);
    expect(store.hasPendingWrite('FLUSH1')).toBe(true);
    await queued;
    await store.flush();

    expect(store.hasPendingWrite('FLUSH1')).toBe(false);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toHaveLength(0);
    expect(fs.readdirSync(dir)).toContain('FLUSH1.json');
  });

  it('unloads an idle room after the TTL and restores it from disk on the next join', async () => {
    const store = new FileRoomSaveStore(tempDir());
    let now = 1_700_000_000_000;
    const core = new AuthoritativeServerCore({
      store,
      sender: () => {},
      nowMsFn: () => now,
      idleRoomTtlMs: 60_000
    });

    const pid = core.handleRawPacket(null, hello('tok-evict'))!;
    const code = core.getSession(pid)!.roomCode;
    core.getRoomSave(code)!.shelter.storage.push({ itemId: 'driftwood', qty: 42 });
    core.handleDisconnect(pid);
    await store.flush();

    // Still in memory: the room only became idle just now.
    stepSeconds(core, 2);
    expect(core.getRoomSave(code)).not.toBeNull();

    now += 61_000;
    for (let round = 0; round < 4; round++) {
      stepSeconds(core, 1.5);
      await store.flush();
    }
    expect(core.getRoomSave(code)).toBeNull();
    expect(core.getSession(pid)).toBeUndefined();

    // Joining the same room code reloads the save, profile included.
    const rejoined = core.handleRawPacket(
      null,
      hello('tok-evict', { roomCode: code, createRoom: false })
    )!;
    expect(rejoined).toBe(pid);
    const reloaded = core.getRoomSave(code)!;
    expect(countItemInStacks(reloaded.shelter.storage, 'driftwood')).toBe(
      countItemInStacks(core.getRoomSave(code)!.shelter.storage, 'driftwood')
    );
    expect(countItemInStacks(reloaded.shelter.storage, 'driftwood')).toBeGreaterThanOrEqual(42);
    expect(core.getSession(rejoined)?.name).toBe('落盘测试员');
    await store.flush();
  });

  it('never unloads a room that still has an online member', () => {
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: () => {},
      nowMsFn: () => 1_700_000_000_000,
      idleRoomTtlMs: 1_000
    });
    const pid = core.handleRawPacket(null, hello('tok-online'))!;
    const code = core.getSession(pid)!.roomCode;

    for (let i = 0; i < 10; i++) {
      stepSeconds(core, 1);
      expect(core.getRoomSave(code)).not.toBeNull();
      expect(core.getSession(pid)?.online).toBe(true);
    }
  });

  it('stops writing a room once it has been unloaded', async () => {
    const store = new FileRoomSaveStore(tempDir());
    let now = 1_700_000_000_000;
    const core = new AuthoritativeServerCore({
      store,
      sender: () => {},
      nowMsFn: () => now,
      idleRoomTtlMs: 10_000
    });
    const pid = core.handleRawPacket(null, hello('tok-quiet'))!;
    const code = core.getSession(pid)!.roomCode;
    core.handleDisconnect(pid);
    await store.flush();
    // First eviction pass records when the room went idle.
    stepSeconds(core, 2);

    now += 11_000;
    for (let round = 0; round < 4; round++) {
      stepSeconds(core, 1.5);
      await store.flush();
    }
    expect(core.getRoomSave(code)).toBeNull();
    const writesAfterEviction = store.writes;

    now += 600_000;
    stepSeconds(core, 20);
    await store.flush();
    expect(store.writes).toBe(writesAfterEviction);
    expect(core.getRoomSave(code)).toBeNull();
  });

  it('flushPersistence writes live rooms and waits for the queue', async () => {
    const store = new FileRoomSaveStore(tempDir());
    const core = new AuthoritativeServerCore({
      store,
      sender: () => {},
      nowMsFn: () => 1_700_000_000_000
    });
    const pid = core.handleRawPacket(null, hello('tok-flush'))!;
    const code = core.getSession(pid)!.roomCode;
    core.getRoomSave(code)!.shelter.storage.push({ itemId: 'driftwood', qty: 7 });

    const expected = countItemInStacks(core.getRoomSave(code)!.shelter.storage, 'driftwood');
    expect(expected).toBeGreaterThanOrEqual(7);

    await core.flushPersistence();

    expect(store.hasPendingWrite(code)).toBe(false);
    expect(countItemInStacks(store.loadRoom(code)!.shelter.storage, 'driftwood')).toBe(expected);
  });
});
