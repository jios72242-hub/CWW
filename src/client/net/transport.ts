import { AuthoritativeServerCore } from '../../server/authoritativeCore.ts';
import { PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '../../shared/protocol/messages.ts';
import { migrateSaveData, type RoomSaveDataV2 } from '../../shared/save/saveMigration.ts';
import type { SaveStore } from '../../shared/save/saveStore.ts';
import type { AvatarStyleId } from '../../shared/types.ts';

export type ServerMsgListener = (msg: ServerMessage) => void;

export interface HelloConnectParams {
  authToken: string;
  playerName: string;
  avatar: AvatarStyleId;
  roomCode?: string;
  createRoom?: boolean;
}

export interface GameTransport {
  readonly kind: 'local' | 'ws';
  connect(hello: HelloConnectParams): void;
  send(msg: ClientMessage): void;
  onMessage(listener: ServerMsgListener): () => void;
  stepLocal?(dt: number): void;
  disconnect(): void;
}

const LOCAL_SAVE_V2_KEY = 'sea_comeback_save_v2';
const LEGACY_SAVE_V1_KEY = 'sea_comeback_save_v1';

class BrowserLocalStorageSaveStore implements SaveStore {
  public loadRoom(roomCode: string): RoomSaveDataV2 | null {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
      const rawV2 = window.localStorage.getItem(LOCAL_SAVE_V2_KEY);
      if (rawV2) {
        const parsed = migrateSaveData(JSON.parse(rawV2), roomCode);
        if (parsed && (!roomCode || parsed.roomCode === roomCode.toUpperCase())) {
          return parsed;
        }
      }
      const rawV1 = window.localStorage.getItem(LEGACY_SAVE_V1_KEY);
      if (rawV1) {
        const migrated = migrateSaveData(JSON.parse(rawV1), roomCode || 'SOLO01');
        if (migrated) {
          this.saveRoom(migrated);
          return migrated;
        }
      }
    } catch {
      // Ignore corrupt browser storage
    }
    return null;
  }

  public saveRoom(data: RoomSaveDataV2): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(LOCAL_SAVE_V2_KEY, JSON.stringify(data));
    } catch {
      // Ignore quota errors
    }
  }
}

/**
 * Single-player offline transport running the exact same shared AuthoritativeServerCore locally.
 */
export class LocalLoopbackTransport implements GameTransport {
  public readonly kind = 'local' as const;
  private core: AuthoritativeServerCore;
  private listeners = new Set<ServerMsgListener>();
  private boundPlayerId: string | null = null;
  private accumSec = 0;

  constructor() {
    this.core = new AuthoritativeServerCore({
      store: new BrowserLocalStorageSaveStore(),
      sender: (_pid, msg) => {
        for (const l of this.listeners) l(msg);
      }
    });
  }

  public connect(hello: HelloConnectParams): void {
    this.boundPlayerId = this.core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: hello.authToken,
      playerName: hello.playerName,
      avatar: hello.avatar,
      roomCode: hello.roomCode ?? 'SOLO01',
      createRoom: false
    });
  }

  public send(msg: ClientMessage): void {
    this.boundPlayerId = this.core.handleRawPacket(this.boundPlayerId, msg);
  }

  public stepLocal(dt: number): void {
    this.accumSec = Math.min(0.25, this.accumSec + dt);
    while (this.accumSec >= 0.05) {
      this.core.stepTick(0.05);
      this.accumSec -= 0.05;
    }
  }

  public onMessage(listener: ServerMsgListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public disconnect(): void {
    if (this.boundPlayerId) {
      this.core.handleDisconnect(this.boundPlayerId);
    }
  }
}

/**
 * Multiplayer WebSocket transport speaking PROTOCOL_VERSION JSON frames.
 */
export class WebSocketTransport implements GameTransport {
  public readonly kind = 'ws' as const;
  private url: string;
  private ws: WebSocket | null = null;
  private listeners = new Set<ServerMsgListener>();
  private pendingHello: HelloConnectParams | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(url: string) {
    this.url = url;
  }

  public connect(hello: HelloConnectParams): void {
    this.disconnect();
    this.pendingHello = hello;
    const ws = new WebSocket(this.url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.pendingHello) {
        this.send({
          type: 'HELLO',
          protocolVersion: PROTOCOL_VERSION,
          authToken: this.pendingHello.authToken,
          playerName: this.pendingHello.playerName,
          avatar: this.pendingHello.avatar,
          roomCode: this.pendingHello.roomCode,
          createRoom: this.pendingHello.createRoom
        });
      }
      this.pingTimer = setInterval(() => {
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.send({
            type: 'PING',
            protocolVersion: PROTOCOL_VERSION,
            clientTimeMs: Date.now()
          });
        }
      }, 2500);
    });

    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data) as ServerMessage;
        for (const l of this.listeners) l(msg);
      } catch {
        // Ignore bad frame
      }
    });

    ws.addEventListener('error', () => {
      for (const l of this.listeners) {
        l({
          type: 'ERROR_NOTICE',
          protocolVersion: PROTOCOL_VERSION,
          code: 'WS_ERROR',
          text: `无法连接权威服务器 (${this.url})，请确认已运行 npm run dev:server`
        });
      }
    });
  }

  public send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  public onMessage(listener: ServerMsgListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public disconnect(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}

export function getOrCreateAuthToken(slot = '1'): string {
  if (typeof window === 'undefined' || !window.localStorage) {
    return `mem-token-${slot}`;
  }
  const key = `sea_comeback_auth_token_slot_${slot}`;
  let existing = window.localStorage.getItem(key);
  if (!existing || existing.length < 8) {
    const rand = Math.random().toString(36).slice(2, 10);
    const ts = Date.now().toString(36);
    existing = `sc_${slot}_${ts}_${rand}`;
    window.localStorage.setItem(key, existing);
  }
  return existing;
}
