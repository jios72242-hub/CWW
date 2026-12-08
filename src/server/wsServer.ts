import crypto from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import { TICK_DT, TICK_RATE } from '../shared/config/timeAndSurvival.ts';
import type { ServerMessage } from '../shared/protocol/messages.ts';
import type { SaveStore } from '../shared/save/saveStore.ts';
import { AuthoritativeServerCore } from './authoritativeCore.ts';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

interface WsClientConn {
  id: number;
  socket: net.Socket;
  buffer: Buffer;
  playerId: string | null;
  closed: boolean;
  supportsDeltaShelter: boolean;
  lastShelterJson: string | null;
  lastShelterSentAtMs: number;
  lastSnapshotMode: string | null;
  lastActivityAtMs: number;
  msgWindowStartMs: number;
  msgCountInWindow: number;
}

function roundFloatReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value)) {
    return Math.round(value * 1000) / 1000;
  }
  return value;
}

const SHELTER_CLOCK_KEYS = new Set([
  'worldTimeSec',
  'weatherTimerSec',
  'nextFireSec',
  'nextLightningSec',
  'nextEventSec',
  'surgeTimerSec',
  'surgeWarnSec'
]);

function shelterStructReplacer(key: string, value: unknown): unknown {
  if (SHELTER_CLOCK_KEYS.has(key)) return undefined;
  return roundFloatReplacer(key, value);
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
const MAX_WS_BUFFER_BYTES = 128 * 1024;
const MAX_SNAPSHOT_QUEUE_BYTES = 64 * 1024;
const MAX_MSGS_PER_SECOND = 120;
const KILL_MSGS_PER_SECOND = 400;
const IDLE_PING_MS = 20_000;
const IDLE_TIMEOUT_MS = 55_000;

function decodeWsFrames(
  buffer: Buffer
): { frames: Array<{ opcode: number; payload: Buffer }>; remaining: Buffer; protocolError?: boolean } {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let payloadLen = second & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
        return { frames, remaining: Buffer.alloc(0), protocolError: true };
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
      return { frames, remaining: Buffer.alloc(0), protocolError: true };
    }

    const maskOffset = cursor;
    if (masked) cursor += 4;
    if (cursor + payloadLen > buffer.length) break;

    const payload = Buffer.allocUnsafe(payloadLen);
    if (masked) {
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buffer[cursor + i] ^ buffer[maskOffset + (i & 3)];
      }
    } else {
      buffer.copy(payload, 0, cursor, cursor + payloadLen);
    }

    frames.push({ opcode, payload });
    offset = cursor + payloadLen;
  }

  return {
    frames,
    remaining: offset >= buffer.length ? Buffer.alloc(0) : buffer.subarray(offset)
  };
}

/**
 * Zero-dependency RFC-6455 WebSocket + HTTP health server wrapping AuthoritativeServerCore.
 */
export class SeaWsServer {
  public readonly core: AuthoritativeServerCore;
  private store?: SaveStore;
  private httpServer: http.Server;
  private conns = new Map<number, WsClientConn>();
  private playerToConn = new Map<string, WsClientConn>();
  private shelterSigCache = new Map<string, { tick: number; sig: string }>();
  private nextConnId = 1;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private boundPort = 0;

  constructor(store?: SaveStore) {
    this.store = store;
    this.core = new AuthoritativeServerCore({
      store,
      sender: (playerId, msg) => this.sendToPlayer(playerId, msg)
    });

    this.httpServer = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ ok: true, connections: this.conns.size }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Sea Comeback Authoritative WS Server');
    });

    this.httpServer.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string') {
        socket.destroy();
        return;
      }
      const tcp = socket as net.Socket;
      tcp.setNoDelay(true);
      tcp.setKeepAlive(true, 15_000);

      const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '',
          ''
        ].join('\r\n')
      );

      const now = Date.now();
      const conn: WsClientConn = {
        id: this.nextConnId++,
        socket: tcp,
        buffer: Buffer.alloc(0),
        playerId: null,
        closed: false,
        supportsDeltaShelter: false,
        lastShelterJson: null,
        lastShelterSentAtMs: 0,
        lastSnapshotMode: null,
        lastActivityAtMs: now,
        msgWindowStartMs: now,
        msgCountInWindow: 0
      };
      this.conns.set(conn.id, conn);

      socket.on('data', (chunk: Buffer) => this.onSocketData(conn, chunk));
      socket.on('close', () => this.onSocketClose(conn));
      socket.on('error', () => this.onSocketClose(conn));
    });
  }

  private onSocketData(conn: WsClientConn, chunk: Buffer): void {
    if (conn.buffer.length + chunk.length > MAX_WS_BUFFER_BYTES) {
      conn.socket.destroy();
      this.onSocketClose(conn);
      return;
    }
    conn.buffer = conn.buffer.length === 0 ? chunk : Buffer.concat([conn.buffer, chunk]);
    const { frames, remaining, protocolError } = decodeWsFrames(conn.buffer);
    if (protocolError) {
      conn.socket.destroy();
      this.onSocketClose(conn);
      return;
    }
    conn.buffer = remaining;
    const now = Date.now();
    conn.lastActivityAtMs = now;

    for (const f of frames) {
      if (f.opcode === 0x8) {
        try {
          conn.socket.end(encodeWsFrame(0x8, Buffer.alloc(0)));
        } catch {
          conn.socket.destroy();
        }
        // The peer completed the closing handshake. Clean up right here: the later
        // socket 'close' event would be ignored by onSocketClose() because conn.closed
        // is already set, which used to leak the connection and leave a phantom session.
        this.onSocketClose(conn);
        return;
      }
      if (f.opcode === 0x9) {
        conn.socket.write(encodeWsFrame(0xA, f.payload));
        continue;
      }
      if (f.opcode === 0xA) {
        continue;
      }
      if (f.opcode === 0x1) {
        if (now - conn.msgWindowStartMs >= 1000) {
          conn.msgWindowStartMs = now;
          conn.msgCountInWindow = 0;
        }
        conn.msgCountInWindow += 1;
        if (conn.msgCountInWindow > KILL_MSGS_PER_SECOND) {
          conn.socket.destroy();
          this.onSocketClose(conn);
          return;
        }
        if (conn.msgCountInWindow > MAX_MSGS_PER_SECOND) {
          continue;
        }
        try {
          const parsed = JSON.parse(f.payload.toString('utf8'));
          if (parsed && typeof parsed === 'object' && parsed.type === 'HELLO') {
            conn.supportsDeltaShelter = parsed.supportsDeltaShelter === true;
            conn.lastShelterJson = null;
            conn.lastShelterSentAtMs = 0;
            conn.lastSnapshotMode = null;
          }
          this.core.handleRawPacket(conn.playerId, parsed, (boundId) => {
            if (conn.playerId && conn.playerId !== boundId) {
              const prev = this.playerToConn.get(conn.playerId);
              if (prev?.id === conn.id) this.playerToConn.delete(conn.playerId);
            }
            conn.playerId = boundId;
            this.playerToConn.set(boundId, conn);
          });
        } catch {
          // Drop malformed JSON
        }
      }
    }
  }

  private onSocketClose(conn: WsClientConn): void {
    if (conn.closed) return;
    conn.closed = true;
    this.conns.delete(conn.id);
    if (conn.playerId) {
      const current = this.playerToConn.get(conn.playerId);
      if (current?.id === conn.id) {
        this.playerToConn.delete(conn.playerId);
        this.core.handleDisconnect(conn.playerId);
      }
    }
  }

  private sendToPlayer(playerId: string, msg: ServerMessage): void {
    const conn = this.playerToConn.get(playerId);
    if (!conn || conn.closed || conn.socket.destroyed) return;
    if (msg.type === 'WORLD_SNAPSHOT' && conn.socket.writableLength > MAX_SNAPSHOT_QUEUE_BYTES) {
      return;
    }
    if (msg.type === 'WELCOME') {
      conn.lastShelterJson = null;
      conn.lastShelterSentAtMs = 0;
      conn.lastSnapshotMode = null;
    }

    let payloadStr: string;
    if (msg.type === 'WORLD_SNAPSHOT' && conn.supportsDeltaShelter) {
      const snap = msg.snapshot;
      const now = Date.now();
      const refreshIntervalMs = snap.mode === 'SEA_RAID' ? 1500 : 500;
      let omitShelter = false;
      if (
        snap.mode === 'SEA_RAID' &&
        conn.lastSnapshotMode === 'SEA_RAID' &&
        conn.lastShelterJson !== null &&
        now - conn.lastShelterSentAtMs < refreshIntervalMs
      ) {
        omitShelter = true;
      } else {
        let cached = this.shelterSigCache.get(snap.roomCode);
        if (!cached || cached.tick !== snap.tick) {
          cached = { tick: snap.tick, sig: JSON.stringify(snap.shelter, shelterStructReplacer) };
          this.shelterSigCache.set(snap.roomCode, cached);
          if (this.shelterSigCache.size > 256) this.shelterSigCache.clear();
        }
        const shelterSig = cached.sig;
        if (
          conn.lastShelterJson === shelterSig &&
          conn.lastSnapshotMode === snap.mode &&
          now - conn.lastShelterSentAtMs < refreshIntervalMs
        ) {
          omitShelter = true;
        } else {
          conn.lastShelterJson = shelterSig;
          conn.lastShelterSentAtMs = now;
        }
      }
      conn.lastSnapshotMode = snap.mode;
      payloadStr = omitShelter
        ? JSON.stringify({ ...msg, snapshot: { ...snap, shelter: undefined } }, roundFloatReplacer)
        : JSON.stringify(msg, roundFloatReplacer);
    } else {
      payloadStr = JSON.stringify(msg, roundFloatReplacer);
    }

    try {
      conn.socket.write(encodeWsFrame(0x1, Buffer.from(payloadStr, 'utf8')));
    } catch {
      this.onSocketClose(conn);
    }
  }

  public async start(port = 8787, host = '127.0.0.1'): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(port, host, () => {
        const addr = this.httpServer.address();
        this.boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve();
      });
    });

    this.tickTimer = setInterval(() => {
      this.core.stepTick(TICK_DT);
    }, Math.round(1000 / TICK_RATE));

    this.watchdogTimer = setInterval(() => {
      const now = Date.now();
      for (const conn of [...this.conns.values()]) {
        if (conn.closed || conn.socket.destroyed) continue;
        const idle = now - conn.lastActivityAtMs;
        if (idle > IDLE_TIMEOUT_MS) {
          conn.socket.destroy();
          this.onSocketClose(conn);
        } else if (idle > IDLE_PING_MS) {
          try {
            conn.socket.write(encodeWsFrame(0x9, Buffer.alloc(0)));
          } catch {
            this.onSocketClose(conn);
          }
        }
      }
    }, 15_000);
    this.watchdogTimer.unref?.();

    return this.boundPort;
  }

  public get port(): number {
    return this.boundPort;
  }

  public async stop(): Promise<void> {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    for (const c of this.conns.values()) {
      c.closed = true;
      c.socket.destroy();
    }
    this.conns.clear();
    this.playerToConn.clear();
    this.shelterSigCache.clear();
    this.core.persistAllRooms();
    await this.store?.flush?.();
    await new Promise<void>((resolve) => {
      this.httpServer.close(() => resolve());
    });
  }
}
