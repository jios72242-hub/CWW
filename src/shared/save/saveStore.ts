import { migrateSaveData, type RoomSaveDataV2 } from './saveMigration.ts';

export interface SaveStore {
  loadRoom(roomCode: string): RoomSaveDataV2 | null;
  saveRoom(data: RoomSaveDataV2): void;
  deleteRoom?(roomCode: string): void;
  flush?(): Promise<void>;
}

export class MemorySaveStore implements SaveStore {
  private map = new Map<string, string>();

  public loadRoom(roomCode: string): RoomSaveDataV2 | null {
    const raw = this.map.get(roomCode.toUpperCase());
    if (!raw) return null;
    try {
      return migrateSaveData(JSON.parse(raw), roomCode);
    } catch {
      return null;
    }
  }

  public saveRoom(data: RoomSaveDataV2): void {
    this.map.set(data.roomCode.toUpperCase(), JSON.stringify(data));
  }

  public deleteRoom(roomCode: string): void {
    this.map.delete(roomCode.toUpperCase());
  }
}
