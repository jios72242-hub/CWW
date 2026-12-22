import crypto from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import zlib from 'node:zlib';
import { TICK_DT, TICK_RATE } from '../shared/config/timeAndSurvival.ts';
import { FixedStepLoop } from './fixedStepLoop.ts';
import { PROTOCOL_VERSION, type ServerMessage } from '../shared/protocol/messages.ts';
import { SnapshotEncoder } from '../shared/protocol/snapshotCodec.ts';
import type { SaveStore } from '../shared/save/saveStore.ts';
import { AuthoritativeServerCore } from './authoritativeCore.ts';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export interface SeaWsServerOptions {
  /** Drop connections that have sent nothing for this long (default 30s). */
  heartbeatTimeoutMs?: number;
  /** How often idle connections are swept (default 10s). */
  heartbeatIntervalMs?: number;
  /** Refuse new connections beyond this many open sockets (default 200). */
  maxConnections?: number;
  /** Drop frames beyond this many per second on one connection (default 120). */
  maxMessagesPerSec?: number;
  /** Close a connection that sends more than this many frames per second (default 400). */
  killMessagesPerSec?: number;
  /** Ping connections that have sent nothing for this long (default 20s). */
  heartbeatPingMs?: number;
  /** Minimum gap between two HELLOs on one connection (default 1s). */
  helloMinIntervalMs?: number;
  /** Refuse new rooms while this many are loaded (default 500). */
  maxLoadedRooms?: number;
  /** Server-wide budget of new rooms per minute (default 20). */
  maxRoomCreatesPerMinute?: number;
}

interface WsClientConn {
  id: number;
  socket: net.Socket;
  buffer: Buffer;
  playerId: string | null;
  closed: boolean;
  /** Per-connection delta state: which shelter version / raid statics this peer already has. */
  encoder: SnapshotEncoder;
  /** permessage-deflate settings agreed in the handshake, or null for plain frames. */
  deflate: DeflateParams | null;
  lastHelloAtMs: number;
  lastSeenAtMs: number;
  msgWindowStartMs: number;
  msgCount: number;
}

function encodeWsFrame(opcode: number, payload: Buffer, compressed = false): Buffer {
  const len = payload.length;
  const first = 0x80 | (compressed ? 0x40 : 0) | opcode;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = first;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = first;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = first;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** permessage-deflate (RFC 7692) parameters agreed with one peer. */
export interface DeflateParams {
  /** LZ77 window the server compresses with (the client may cap it). */
  serverWindowBits: number;
}

/** Text frames smaller than this go out uncompressed: deflate would not pay for itself. */
const DEFLATE_MIN_BYTES = 256;
/** A compressed client message may not inflate beyond this (decompression-bomb guard). */
const MAX_INFLATED_BYTES = 256 * 1024;
/** Empty stored block that ends a sync-flushed deflate stream; stripped on the wire (RFC 7692 7.2.1). */
const DEFLATE_TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);

/**
 * Accepts the first usable `permessage-deflate` offer of a `Sec-WebSocket-Extensions` header.
 * Both directions run without context takeover, so every message is (de)compressed on its own
 * and no zlib state lives per connection. Offers with unknown parameters are declined.
 */
export function negotiatePermessageDeflate(
  header: string | undefined
): { response: string; params: DeflateParams } | null {
  if (!header) return null;
  for (const offer of header.split(',')) {
    const [name, ...rawParams] = offer.split(';').map((p) => p.trim());
    if (name !== 'permessage-deflate') continue;
    let serverWindowBits: number | null = null;
    let usable = true;
    const seen = new Set<string>();
    for (const rawParam of rawParams) {
      if (!rawParam) continue;
      const eq = rawParam.indexOf('=');
      const key = (eq < 0 ? rawParam : rawParam.slice(0, eq)).trim();
      const value = eq < 0 ? undefined : rawParam.slice(eq + 1).trim().replace(/^"|"$/g, '');
      if (seen.has(key)) {
        usable = false;
        break;
      }
      seen.add(key);
      if (key === 'server_no_context_takeover' || key === 'client_no_context_takeover') {
        if (value !== undefined) usable = false;
      } else if (key === 'client_max_window_bits') {
        // We never cap the client's window: inflating with the default 15 bits reads any size.
        if (value !== undefined && !/^(8|9|1[0-5])$/.test(value)) usable = false;
      } else if (key === 'server_max_window_bits') {
        // Node's raw deflate cannot go below a 9-bit window, so a cap of 8 is declined.
        if (value === undefined || !/^(9|1[0-5])$/.test(value)) usable = false;
        else serverWindowBits = Number(value);
      } else {
        usable = false;
      }
      if (!usable) break;
    }
    if (!usable) continue;
    const parts = ['permessage-deflate', 'server_no_context_takeover', 'client_no_context_takeover'];
    if (serverWindowBits !== null) parts.push(`server_max_window_bits=${serverWindowBits}`);
    return { response: parts.join('; '), params: { serverWindowBits: serverWindowBits ?? 15 } };
  }
  return null;
}

const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
const MAX_WS_BUFFER_BYTES = 128 * 1024;
const MAX_SNAPSHOT_QUEUE_BYTES = 64 * 1024;

function decodeWsFrames(
  buffer: Buffer
): {
  frames: Array<{ opcode: number; payload: Buffer; compressed: boolean }>;
  remaining: Buffer;
  protocolError?: boolean;
} {
  const frames: Array<{ opcode: number; payload: Buffer; compressed: boolean }> = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    // RSV2/RSV3 belong to extensions we never negotiate.
    if ((first & 0x30) !== 0) return { frames, remaining: Buffer.alloc(0), protocolError: true };
    const compressed = (first & 0x40) !== 0;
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

    frames.push({ opcode, payload, compressed });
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
  private nextConnId = 1;
  private tickLoop: FixedStepLoop;
  private tickFaults = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private boundPort = 0;
  private heartbeatTimeoutMs: number;
  private heartbeatIntervalMs: number;
  private maxConnections: number;
  private maxMessagesPerSec: number;
  private killMessagesPerSec: number;
  private heartbeatPingMs: number;
  private helloMinIntervalMs: number;

  constructor(store?: SaveStore, options: SeaWsServerOptions = {}) {
    this.store = store;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 30_000;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 10_000;
    this.maxConnections = options.maxConnections ?? 200;
    this.maxMessagesPerSec = options.maxMessagesPerSec ?? 120;
    this.killMessagesPerSec = options.killMessagesPerSec ?? 400;
    this.heartbeatPingMs = options.heartbeatPingMs ?? 20_000;
    this.helloMinIntervalMs = options.helloMinIntervalMs ?? 1000;
    this.tickLoop = new FixedStepLoop(1000 / TICK_RATE, () => this.runTick(), {
      onOverrun: (ms) =>
        console.warn(`[sea-comeback] Tick loop fell ${Math.round(ms)}ms behind; skipping the backlog`)
    });
    this.core = new AuthoritativeServerCore({
      store,
      sender: (playerId, msg) => this.sendToPlayer(playerId, msg),
      // Public server: joining an unknown code never creates it, and room creation is budgeted,
      // so guessed or scripted codes cannot fill the disk or the tick loop.
      createMissingRooms: false,
      maxLoadedRooms: options.maxLoadedRooms ?? 500,
      maxRoomCreatesPerMinute: options.maxRoomCreatesPerMinute ?? 20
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
      if (this.conns.size >= this.maxConnections) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string') {
        socket.destroy();
        return;
      }
      const tcp = socket as net.Socket;
      tcp.setNoDelay(true);
      tcp.setKeepAlive(true, 15_000);

      const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
      const extensionHeader = req.headers['sec-websocket-extensions'];
      const deflate = negotiatePermessageDeflate(
        Array.isArray(extensionHeader) ? extensionHeader.join(', ') : extensionHeader
      );
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          ...(deflate ? [`Sec-WebSocket-Extensions: ${deflate.response}`] : []),
          '',
          ''
        ].join('\r\n')
      );

      const conn: WsClientConn = {
        id: this.nextConnId++,
        socket: tcp,
        buffer: Buffer.alloc(0),
        playerId: null,
        closed: false,
        encoder: new SnapshotEncoder(),
        deflate: deflate?.params ?? null,
        lastHelloAtMs: Number.NEGATIVE_INFINITY,
        lastSeenAtMs: Date.now(),
        msgWindowStartMs: Date.now(),
        msgCount: 0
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

    for (const f of frames) {
      const verdict = this.judgeFrame(conn);
      if (verdict === 'kill') return;
      if (verdict === 'drop') continue;
      // RSV1 marks a compressed message: only legal on data frames once deflate was agreed.
      if (f.compressed && (f.opcode >= 0x8 || !conn.deflate)) {
        conn.socket.destroy();
        this.onSocketClose(conn);
        return;
      }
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
        // Pong: the peer is alive. lastSeenAtMs was already refreshed above.
        continue;
      }
      if (f.opcode === 0x1) {
        let payload = f.payload;
        if (f.compressed) {
          try {
            payload = zlib.inflateRawSync(Buffer.concat([payload, DEFLATE_TAIL]), {
              finishFlush: zlib.constants.Z_SYNC_FLUSH,
              maxOutputLength: MAX_INFLATED_BYTES
            });
          } catch {
            // Corrupt stream or decompression bomb.
            conn.socket.destroy();
            this.onSocketClose(conn);
            return;
          }
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(payload.toString('utf8'));
        } catch {
          continue; // Drop malformed JSON
        }
        this.handleClientPacket(conn, parsed);
        if (conn.closed) return;
      }
    }
  }

  /** Routes one parsed client packet into the core. Game-logic errors are logged, not fatal. */
  private handleClientPacket(conn: WsClientConn, parsed: unknown): void {
    const reply = (msg: ServerMessage): void => this.sendToConn(conn, msg);
    try {
      if (parsed && typeof parsed === 'object' && (parsed as { type?: unknown }).type === 'HELLO') {
        const now = Date.now();
        if (now - conn.lastHelloAtMs < this.helloMinIntervalMs) {
          reply({
            type: 'ERROR_NOTICE',
            protocolVersion: PROTOCOL_VERSION,
            code: 'RATE_LIMITED',
            text: '操作太频繁，请稍等一秒再进房间'
          });
          return;
        }
        conn.lastHelloAtMs = now;
        conn.encoder.onHello(parsed);
      }
      this.core.handleRawPacket(
        conn.playerId,
        parsed,
        (boundId) => {
          if (conn.playerId && conn.playerId !== boundId) {
            const prev = this.playerToConn.get(conn.playerId);
            if (prev?.id === conn.id) {
              this.playerToConn.delete(conn.playerId);
              // This connection now seats somebody else: its previous player has left.
              this.core.handleDisconnect(conn.playerId);
            }
          }
          conn.playerId = boundId;
          this.playerToConn.set(boundId, conn);
        },
        reply
      );
    } catch (err) {
      const type = (parsed as { type?: unknown } | null)?.type;
      console.error(
        `[sea-comeback] Error handling ${String(type)} from ${conn.playerId ?? `conn#${conn.id}`}:`,
        err
      );
    }
  }

  /**
   * Per-connection flood guard. Frames beyond `maxMessagesPerSec` are dropped, and a connection
   * that keeps flooding past `killMessagesPerSec` is closed.
   */
  private judgeFrame(conn: WsClientConn): 'ok' | 'drop' | 'kill' {
    const now = Date.now();
    conn.lastSeenAtMs = now;
    if (now - conn.msgWindowStartMs >= 1000) {
      conn.msgWindowStartMs = now;
      conn.msgCount = 0;
    }
    conn.msgCount += 1;
    if (conn.msgCount > this.killMessagesPerSec) {
      conn.socket.destroy();
      this.onSocketClose(conn);
      return 'kill';
    }
    if (conn.msgCount > this.maxMessagesPerSec) return 'drop';
    return 'ok';
  }

  /** Pings silent connections and drops the ones that stopped answering (heartbeatTimeoutMs). */
  private sweepIdleConnections(): void {
    const now = Date.now();
    for (const conn of [...this.conns.values()]) {
      if (conn.closed || conn.socket.destroyed) continue;
      const idle = now - conn.lastSeenAtMs;
      if (idle > this.heartbeatTimeoutMs) {
        conn.socket.destroy();
        this.onSocketClose(conn);
      } else if (idle > this.heartbeatPingMs) {
        // A silent but alive peer answers the ping with a pong, which refreshes lastSeenAtMs.
        try {
          conn.socket.write(encodeWsFrame(0x9, Buffer.alloc(0)));
        } catch {
          this.onSocketClose(conn);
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
    if (conn) this.sendToConn(conn, msg);
  }

  private sendToConn(conn: WsClientConn, msg: ServerMessage): void {
    if (conn.closed || conn.socket.destroyed) return;
    if (msg.type === 'WORLD_SNAPSHOT' && conn.socket.writableLength > MAX_SNAPSHOT_QUEUE_BYTES) {
      return;
    }
    try {
      const payloadStr = conn.encoder.encode(msg, (code) => this.core.getShelterWire(code), Date.now());
      conn.socket.write(this.textFrame(conn, payloadStr));
    } catch {
      this.onSocketClose(conn);
    }
  }

  /** One text frame, deflated when the peer agreed to permessage-deflate and it pays off. */
  private textFrame(conn: WsClientConn, text: string): Buffer {
    const raw = Buffer.from(text, 'utf8');
    if (!conn.deflate || raw.length < DEFLATE_MIN_BYTES) return encodeWsFrame(0x1, raw);
    let packed = zlib.deflateRawSync(raw, {
      level: 3,
      windowBits: conn.deflate.serverWindowBits,
      finishFlush: zlib.constants.Z_SYNC_FLUSH
    });
    if (packed.length >= 4 && packed.subarray(packed.length - 4).equals(DEFLATE_TAIL)) {
      packed = packed.subarray(0, packed.length - 4);
    }
    return encodeWsFrame(0x1, packed, true);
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

    this.tickLoop.start();

    this.heartbeatTimer = setInterval(() => this.sweepIdleConnections(), this.heartbeatIntervalMs);
    if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref();

    return this.boundPort;
  }

  public get port(): number {
    return this.boundPort;
  }

  /** One server tick. Room and raid failures are contained in the core; this is the last net. */
  private runTick(): void {
    try {
      this.core.stepTick(TICK_DT);
    } catch (err) {
      this.tickFaults += 1;
      if (this.tickFaults <= 3 || this.tickFaults % 200 === 0) {
        console.error(`[sea-comeback] Server tick failed (x${this.tickFaults}):`, err);
      }
    }
  }

  public async stop(): Promise<void> {
    this.tickLoop.stop();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const c of this.conns.values()) {
      c.closed = true;
      c.socket.destroy();
    }
    this.conns.clear();
    this.playerToConn.clear();
    this.core.persistAllRooms();
    await this.store?.flush?.();
    await new Promise<void>((resolve) => {
      this.httpServer.close(() => resolve());
    });
  }
}
