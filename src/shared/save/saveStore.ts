import { migrateSaveData, type RoomSaveDataV2 } from './saveMigration.ts';

export interface SaveStore {
  loadRoom(roomCode: string): RoomSaveDataV2 | null;
  /** Blocking write. Returns false when the snapshot could not be stored (anything else is success). */
  saveRoom(data: RoomSaveDataV2): boolean | void;
  deleteRoom?(roomCode: string): void;
  /**
   * Optional non-blocking save. Implementations may coalesce bursts for the same room and write
   * asynchronously; the promise resolves once that snapshot is durably on disk.
   */
  queueSaveRoom?(data: RoomSaveDataV2): Promise<void>;
  /** Resolves once every queued write has landed. */
  flush?(): Promise<void>;
  /** True while a write for this room is still queued or in flight. */
  hasPendingWrite?(roomCode: string): boolean;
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
