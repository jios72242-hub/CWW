import fs from 'node:fs';
import path from 'node:path';
import { migrateSaveData, type RoomSaveDataV2 } from '../shared/save/saveMigration.ts';
import type { SaveStore } from '../shared/save/saveStore.ts';

export class FileRoomSaveStore implements SaveStore {
  private dir: string;

  constructor(dir: string) {
    this.dir = dir;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private filePath(roomCode: string): string {
    const safe = roomCode.replace(/[^A-Z0-9_-]/gi, '').toUpperCase().slice(0, 12) || 'DEFAULT';
    return path.join(this.dir, `${safe}.json`);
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
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, p);
  }
}
