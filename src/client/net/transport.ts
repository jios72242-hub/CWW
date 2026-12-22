import { AuthoritativeServerCore } from '../../server/authoritativeCore.ts';
import { PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '../../shared/protocol/messages.ts';
import { migrateSaveData, type RoomSaveDataV2 } from '../../shared/save/saveMigration.ts';
import type { SaveStore } from '../../shared/save/saveStore.ts';
import type { AvatarStyleId } from '../../shared/types.ts';
import {
  SHELTER_WIRE_VERSION,
  SnapshotDecoder,
  SnapshotEncoder
} from '../../shared/protocol/snapshotCodec.ts';

export type ServerMsgListener = (msg: ServerMessage) => void;

export type TransportLinkState = 'connecting' | 'online' | 'reconnecting' | 'offline';

/** Connection health for the HUD's reconnect pill (times use `performance.now()`). */
export interface TransportStatus {
  state: TransportLinkState;
  /** Reconnect attempt number (0 while online / first connect). */
  attempt: number;
  /** When the next reconnect try fires, or null while a socket is opening. */
  nextRetryAtMs: number | null;
  /** Player actions waiting for the socket to come back. */
  queued: number;
  /** True once this session reached the server at least once. */
  everConnected: boolean;
}

export type TransportStatusListener = (status: TransportStatus) => void;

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
  /** Multiplayer only: connection health changes (online / reconnecting / offline). */
  onStatus?(listener: TransportStatusListener): () => void;
  stepLocal?(dt: number): void;
  /** Local single-player only: freezes the authoritative simulation while paused. */
  setPaused?(paused: boolean): void;
  /** Local single-player only: manually flush the current room save. */
  saveNow?(): boolean;
  /** Local single-player only: delete the local save (caller reloads). */
  deleteSave?(): boolean;
  disconnect(): void;
}

const LOCAL_SAVE_V2_KEY = 'sea_comeback_save_v2';
const LEGACY_SAVE_V1_KEY = 'sea_comeback_save_v1';
/**
 * Ticks (2 s) the world has to run before save problems are shown. A toast lives about 3 s, and
 * the first frames of a game (models, shaders) can take longer than that.
 */
const SAVE_ISSUE_DELAY_TICKS = 40;
/** Untouched copy of a save that could not be read, made before a new game takes its place. */
export const DAMAGED_SAVE_KEY = 'sea_comeback_save_v2_damaged';

/** True for saves produced by the removed Lv.10 playtest-account button. */
export function isLegacyLevel10TestSave(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as {
      shelter?: { buildings?: Array<{ uid?: unknown }> };
      profiles?: Record<string, { name?: unknown }>;
    };
    const testBuilding = (parsed.shelter?.buildings ?? []).some(
      (b) => typeof b.uid === 'string' && b.uid.startsWith('test_b_')
    );
    const testCaptain = Object.values(parsed.profiles ?? {}).some(
      (p) => p?.name === 'Lv.10测试船长'
    );
    return testBuilding || testCaptain;
  } catch {
    return false;
  }
}

/** Removes the obsolete Lv.10 test save on boot and before loading a solo room. */
export function purgeLegacyLevel10TestSave(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    const raw = window.localStorage.getItem(LOCAL_SAVE_V2_KEY);
    if (!isLegacyLevel10TestSave(raw)) return false;
    window.localStorage.removeItem(LOCAL_SAVE_V2_KEY);
    window.localStorage.removeItem(LEGACY_SAVE_V1_KEY);
    return true;
  } catch {
    return false;
  }
}

class BrowserLocalStorageSaveStore implements SaveStore {
  private onIssue: (text: string) => void;
  /** The last write failed and the player has been told; cleared by the next good write. */
  private writeFailing = false;

  constructor(onIssue: (text: string) => void) {
    this.onIssue = onIssue;
  }

  /** The caller starts a new game over an unreadable save, so keep the original aside first. */
  private keepDamagedSave(raw: string): void {
    try {
      if (window.localStorage.getItem(DAMAGED_SAVE_KEY) === raw) return;
      window.localStorage.setItem(DAMAGED_SAVE_KEY, raw);
      this.onIssue('⚠ 本地存档已损坏，无法读取：原文件已另存备份，现在开始的是新的一局');
    } catch {
      this.onIssue('⚠ 本地存档已损坏，无法读取，备份也没有写成功；现在开始的是新的一局');
    }
  }

  public loadRoom(roomCode: string): RoomSaveDataV2 | null {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
      purgeLegacyLevel10TestSave();
      const rawV2 = window.localStorage.getItem(LOCAL_SAVE_V2_KEY);
      if (rawV2) {
        let parsed: RoomSaveDataV2 | null = null;
        try {
          parsed = migrateSaveData(JSON.parse(rawV2), roomCode);
        } catch {
          // Not JSON, or a structure the migration cannot walk
        }
        if (parsed && (!roomCode || parsed.roomCode === roomCode.toUpperCase())) {
          return parsed;
        }
        this.keepDamagedSave(rawV2);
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

  public saveRoom(data: RoomSaveDataV2): boolean {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    try {
      window.localStorage.setItem(LOCAL_SAVE_V2_KEY, JSON.stringify(data));
      this.writeFailing = false;
      return true;
    } catch {
      // Storage full or blocked. Autosaves run every few seconds: say it once, not every time.
      if (!this.writeFailing) {
        this.writeFailing = true;
        this.onIssue('⚠ 存档写入失败（浏览器存储已满或被禁用），新的进度暂时没有保存');
      }
      return false;
    }
  }

  public deleteRoom(_roomCode: string): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(LOCAL_SAVE_V2_KEY);
    window.localStorage.removeItem(LEGACY_SAVE_V1_KEY);
  }
}

/**
 * Single-player offline transport running the exact same shared AuthoritativeServerCore locally.
 *
 * Messages cross the same text boundary as multiplayer: server messages go through the
 * per-connection SnapshotEncoder and the client SnapshotDecoder, client messages through JSON.
 * So solo play never hands the UI a live reference into the authoritative state (a stray client
 * mutation cannot edit the save, and snapshots differ object-wise like online ones), and every
 * solo session and e2e run exercises the multiplayer wire format.
 */
export class LocalLoopbackTransport implements GameTransport {
  public readonly kind = 'local' as const;
  private core: AuthoritativeServerCore;
  private listeners = new Set<ServerMsgListener>();
  private boundPlayerId: string | null = null;
  private currentRoomCode = 'SOLO01';
  private accumSec = 0;
  private paused = false;
  private encoder = new SnapshotEncoder(true);
  private decoder = new SnapshotDecoder();
  /** Save problems raised inside the core, waiting to be shown (see SAVE_ISSUE_DELAY_TICKS). */
  private saveIssues: string[] = [];
  private ticksRun = 0;

  constructor() {
    this.core = new AuthoritativeServerCore({
      store: new BrowserLocalStorageSaveStore((text) => this.saveIssues.push(text)),
      sender: (_pid, msg) => {
        const text = this.encoder.encode(msg, (code) => this.core.getShelterWire(code), Date.now());
        const decoded = this.decoder.decode(text);
        if (!decoded) return;
        for (const l of this.listeners) l(decoded);
      }
    });
  }

  private reportSaveIssues(): void {
    for (const text of this.saveIssues.splice(0)) {
      for (const l of this.listeners) {
        l({ type: 'EVENT_NOTICE', protocolVersion: PROTOCOL_VERSION, level: 'danger', text });
      }
    }
  }

  /** Freezes the local authoritative simulation (single-player pause, P0-5). */
  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public saveNow(): boolean {
    return this.core.saveRoomNow(this.currentRoomCode);
  }

  public deleteSave(): boolean {
    return this.core.deleteRoomSave(this.currentRoomCode);
  }

  public connect(hello: HelloConnectParams): void {
    this.currentRoomCode = (hello.roomCode ?? 'SOLO01').toUpperCase();
    this.encoder.reset();
    this.decoder.reset();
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
    if (this.paused && msg.type !== 'HELLO') return;
    this.boundPlayerId = this.core.handleRawPacket(this.boundPlayerId, JSON.parse(JSON.stringify(msg)));
  }

  public stepLocal(dt: number): void {
    if (this.paused) return;
    this.accumSec = Math.min(0.25, this.accumSec + dt);
    while (this.accumSec >= 0.05) {
      this.core.stepTick(0.05);
      this.accumSec -= 0.05;
      this.ticksRun += 1;
    }
    if (this.ticksRun >= SAVE_ISSUE_DELAY_TICKS) this.reportSaveIssues();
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
  private currentRoomCode: string | undefined = undefined;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private manuallyClosed = false;
  private queuedActions: ClientMessage[] = [];
  private notifiedReconnect = false;
  private decoder = new SnapshotDecoder();
  private statusListeners = new Set<TransportStatusListener>();
  private status: TransportStatus = {
    state: 'offline',
    attempt: 0,
    nextRetryAtMs: null,
    queued: 0,
    everConnected: false
  };

  constructor(url: string) {
    this.url = url;
  }

  public connect(hello: HelloConnectParams): void {
    this.disconnect();
    this.manuallyClosed = false;
    this.pendingHello = hello;
    this.currentRoomCode = hello.roomCode;
    this.reconnectAttempts = 0;
    this.notifiedReconnect = false;
    this.decoder.reset();
    this.setStatus({ state: 'connecting', attempt: 0, nextRetryAtMs: null, queued: 0, everConnected: false });
    this.openSocket();
  }

  public onStatus(listener: TransportStatusListener): () => void {
    this.statusListeners.add(listener);
    listener({ ...this.status });
    return () => this.statusListeners.delete(listener);
  }

  private setStatus(patch: Partial<TransportStatus>): void {
    const next = { ...this.status, ...patch };
    const s = this.status;
    if (
      next.state === s.state &&
      next.attempt === s.attempt &&
      next.nextRetryAtMs === s.nextRetryAtMs &&
      next.queued === s.queued &&
      next.everConnected === s.everConnected
    ) {
      return;
    }
    this.status = next;
    for (const l of this.statusListeners) l({ ...next });
  }

  private openSocket(): void {
    if (this.manuallyClosed || !this.pendingHello) return;
    this.decoder.reset();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }

    const ws = new WebSocket(this.url);
    this.ws = ws;
    // A retry is in flight now: drop the countdown, keep the attempt number.
    if (this.status.state === 'reconnecting') this.setStatus({ nextRetryAtMs: null });

    ws.addEventListener('open', () => {
      if (ws !== this.ws || this.manuallyClosed) return;
      if (this.pendingHello) {
        const roomCode = this.currentRoomCode ?? this.pendingHello.roomCode;
        const createRoom = this.currentRoomCode ? false : this.pendingHello.createRoom;
        ws.send(
          JSON.stringify({
            type: 'HELLO',
            protocolVersion: PROTOCOL_VERSION,
            authToken: this.pendingHello.authToken,
            playerName: this.pendingHello.playerName,
            avatar: this.pendingHello.avatar,
            roomCode,
            createRoom,
            shelterWire: SHELTER_WIRE_VERSION
          } satisfies ClientMessage)
        );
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
      if (ws !== this.ws || typeof ev.data !== 'string') return;
      let msg: ServerMessage | null;
      try {
        msg = this.decoder.decode(ev.data);
      } catch {
        return; // Ignore bad frame
      }
      if (!msg) return;
      if (msg.type === 'WELCOME') {
        this.currentRoomCode = msg.roomCode;
        this.reconnectAttempts = 0;
        this.notifiedReconnect = false;
        while (this.queuedActions.length > 0 && this.ws?.readyState === WebSocket.OPEN) {
          const next = this.queuedActions.shift()!;
          this.ws.send(JSON.stringify(next));
        }
        this.setStatus({
          state: 'online',
          attempt: 0,
          nextRetryAtMs: null,
          queued: this.queuedActions.length,
          everConnected: true
        });
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.send({
            type: 'PING',
            protocolVersion: PROTOCOL_VERSION,
            clientTimeMs: Date.now()
          });
        }
      }
      for (const l of this.listeners) l(msg);
    });

    ws.addEventListener('close', () => {
      if (ws !== this.ws) return;
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.ws = null;
      if (!this.manuallyClosed && this.pendingHello) {
        this.scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      if (ws !== this.ws || this.manuallyClosed) return;
      if (!this.currentRoomCode && this.reconnectAttempts >= 3) {
        for (const l of this.listeners) {
          l({
            type: 'ERROR_NOTICE',
            protocolVersion: PROTOCOL_VERSION,
            code: 'WS_ERROR',
            text: `无法连接权威服务器 (${this.url})，请确认已运行 npm run dev:server`
          });
        }
      } else if (!this.notifiedReconnect && !this.status.everConnected) {
        // Before the first WELCOME there is no HUD pill yet: keep the plain notice.
        this.notifiedReconnect = true;
        for (const l of this.listeners) {
          l({
            type: 'EVENT_NOTICE',
            protocolVersion: PROTOCOL_VERSION,
            level: 'warn',
            text: '连接中断，正在自动重连服务器...'
          });
        }
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed || this.reconnectTimer || !this.pendingHello) return;
    const delay = Math.min(3500, 600 * Math.pow(1.6, this.reconnectAttempts++));
    this.setStatus({
      state: this.status.everConnected ? 'reconnecting' : 'connecting',
      attempt: this.reconnectAttempts,
      nextRetryAtMs: performance.now() + delay,
      queued: this.queuedActions.length
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manuallyClosed) {
        this.openSocket();
      }
    }, delay);
  }

  public send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return;
    }
    if (!this.manuallyClosed && this.pendingHello) {
      if (msg.type !== 'INPUT_FRAME' && msg.type !== 'PING' && msg.type !== 'HELLO') {
        const serialized = JSON.stringify(msg);
        const last = this.queuedActions[this.queuedActions.length - 1];
        if (!last || JSON.stringify(last) !== serialized) {
          this.queuedActions.push(msg);
          if (this.queuedActions.length > 8) this.queuedActions.shift();
        }
        this.setStatus({ queued: this.queuedActions.length });
        // After the first connect the HUD pill shows the queue; no toast spam.
        if (!this.notifiedReconnect && !this.status.everConnected) {
          this.notifiedReconnect = true;
          for (const l of this.listeners) {
            l({
              type: 'EVENT_NOTICE',
              protocolVersion: PROTOCOL_VERSION,
              level: 'info',
              text: '正在重连联机服务器，连上后立即执行...'
            });
          }
        }
        if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          this.openSocket();
        }
      }
    }
  }

  public onMessage(listener: ServerMsgListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public disconnect(): void {
    this.manuallyClosed = true;
    this.queuedActions = [];
    this.decoder.reset();
    this.setStatus({ state: 'offline', attempt: 0, nextRetryAtMs: null, queued: 0 });
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.close();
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
