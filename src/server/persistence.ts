import fs from 'node:fs';
import path from 'node:path';
import { migrateSaveData, type RoomSaveDataV2 } from '../shared/save/saveMigration.ts';
import type { SaveStore } from '../shared/save/saveStore.ts';

export class FileRoomSaveStore implements SaveStore {
  private dir: string;
  /** Latest serialized payload per room awaiting or undergoing async disk write. */
  private latestPending = new Map<string, string>();
  /** In-flight async write promise chain per room to avoid overlapping tmp-file renames. */
  private writeChains = new Map<string, Promise<void>>();

  constructor(dir: string) {
    this.dir = dir;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private normalizeCode(roomCode: string): string {
    return roomCode.replace(/[^A-Z0-9_-]/gi, '').toUpperCase().slice(0, 12) || 'DEFAULT';
  }

  private filePath(roomCode: string): string {
    return path.join(this.dir, `${this.normalizeCode(roomCode)}.json`);
  }

  public loadRoom(roomCode: string): RoomSaveDataV2 | null {
    const code = this.normalizeCode(roomCode);
    const pending = this.latestPending.get(code);
    if (pending) {
      try {
        return migrateSaveData(JSON.parse(pending), roomCode);
      } catch {
        // Fall through to disk
      }
    }
    const p = this.filePath(code);
    if (!fs.existsSync(p)) return null;
    try {
      const txt = fs.readFileSync(p, 'utf8');
      return migrateSaveData(JSON.parse(txt), roomCode);
    } catch {
      return null;
    }
  }

  public saveRoom(data: RoomSaveDataV2): void {
    const code = this.normalizeCode(data.roomCode);
    const payload = JSON.stringify(data);
    this.latestPending.set(code, payload);
    if (this.writeChains.has(code)) return;

    const p = this.filePath(code);
    const tmp = `${p}.tmp`;
    const run = (async () => {
      try {
        while (true) {
          const next = this.latestPending.get(code);
          if (next === undefined) break;
          await fs.promises.writeFile(tmp, next, 'utf8');
          await fs.promises.rename(tmp, p);
          if (this.latestPending.get(code) === next) {
            this.latestPending.delete(code);
            break;
          }
        }
      } catch (err) {
        console.error(`[persistence] failed to save room ${code}:`, err);
      } finally {
        this.writeChains.delete(code);
      }
    })();
    this.writeChains.set(code, run);
  }

  public deleteRoom(roomCode: string): void {
    const code = this.normalizeCode(roomCode);
    this.latestPending.delete(code);
    const p = this.filePath(code);
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore missing file
    }
  }

  public async flush(): Promise<void> {
    while (this.writeChains.size > 0) {
      await Promise.all([...this.writeChains.values()]);
    }
  }
}
