import fs from 'node:fs';
import path from 'node:path';
import { migrateSaveData, type RoomSaveDataV2 } from '../shared/save/saveMigration.ts';
import type { SaveStore } from '../shared/save/saveStore.ts';

interface RoomWriteQueue {
  /** Newest snapshot that still has to be written; older ones are dropped. */
  pending: RoomSaveDataV2 | null;
  running: boolean;
  chain: Promise<void>;
}

/**
 * Disk-backed room saves.
 *
 * `queueSaveRoom` never blocks the event loop: writes for one room run strictly one after the
 * other through `fs.promises`, and a burst of saves collapses into a single write of the newest
 * snapshot. The JSON is serialised at write time, so the queued reference always reflects the
 * latest state. `saveRoom` stays available as the blocking atomic write.
 */
export class FileRoomSaveStore implements SaveStore {
  private dir: string;
  private queues = new Map<string, RoomWriteQueue>();
  private tmpSeq = 0;
  /** Number of atomic writes actually performed (diagnostics and tests). */
  public writes = 0;

  constructor(dir: string) {
    this.dir = dir;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private safeCode(roomCode: string): string {
    return roomCode.replace(/[^A-Z0-9_-]/gi, '').toUpperCase().slice(0, 12) || 'DEFAULT';
  }

  private filePath(roomCode: string): string {
    return path.join(this.dir, `${this.safeCode(roomCode)}.json`);
  }

  public loadRoom(roomCode: string): RoomSaveDataV2 | null {
    const p = this.filePath(roomCode);
    if (!fs.existsSync(p)) return null;
    try {
      const txt = fs.readFileSync(p, 'utf8');
      return migrateSaveData(JSON.parse(txt), roomCode);
    } catch {
      return null;
    }
  }

  public saveRoom(data: RoomSaveDataV2): void {
    const p = this.filePath(data.roomCode);
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, p);
    this.writes += 1;
  }

  public queueSaveRoom(data: RoomSaveDataV2): Promise<void> {
    const code = this.safeCode(data.roomCode);
    let q = this.queues.get(code);
    if (!q) {
      q = { pending: null, running: false, chain: Promise.resolve() };
      this.queues.set(code, q);
    }
    q.pending = data;
    if (!q.running) this.pump(code, q);
    return q.chain;
  }

  private pump(code: string, q: RoomWriteQueue): void {
    q.running = true;
    q.chain = (async () => {
      while (q.pending) {
        const data = q.pending;
        q.pending = null;
        const p = this.filePath(code);
        // Unique per write so two drains can never race on the same temp file.
        const tmp = `${p}.${process.pid}.${this.tmpSeq++}.tmp`;
        const json = JSON.stringify(data);
        await fs.promises.writeFile(tmp, json, 'utf8');
        await fs.promises.rename(tmp, p);
        this.writes += 1;
      }
    })()
      .catch((err) => {
        console.error(`[sea-comeback] Failed to persist room ${code}:`, err);
      })
      .finally(() => {
        q.running = false;
        // A snapshot arrived while the last write was finishing: start another drain.
        if (q.pending) this.pump(code, q);
      });
  }

  public hasPendingWrite(roomCode: string): boolean {
    const q = this.queues.get(this.safeCode(roomCode));
    return Boolean(q && (q.running || q.pending));
  }

  public async flush(): Promise<void> {
    for (;;) {
      const active = [...this.queues.values()].filter((q) => q.running || q.pending);
      if (active.length === 0) return;
      await Promise.all(active.map((q) => q.chain));
    }
  }
}
