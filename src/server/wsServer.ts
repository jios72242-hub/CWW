import crypto from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import { TICK_DT, TICK_RATE } from '../shared/config/timeAndSurvival.ts';
import type { ServerMessage } from '../shared/protocol/messages.ts';
import type { SeaRaidSnapshot } from '../shared/types.ts';
import { pickShelterClock, roundFloatReplacer } from '../shared/protocol/snapshotWire.ts';
import type { SaveStore } from '../shared/save/saveStore.ts';
import { AuthoritativeServerCore } from './authoritativeCore.ts';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Placeholder spliced out of a serialised frame and replaced with the shared shelter JSON. */
const SHELTER_FRAGMENT_TOKEN = '__CWW_SHELTER_FRAGMENT__';

/** Raid payload on the wire: the near-static lists may be omitted when their signature is unchanged. */
type RaidWire = Omit<SeaRaidSnapshot, 'lootNodes' | 'pois'> & {
  lootNodes?: SeaRaidSnapshot['lootNodes'];
  pois?: SeaRaidSnapshot['pois'];
};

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
}

interface WsClientConn {
  id: number;
  socket: net.Socket;
  buffer: Buffer;
  playerId: string | null;
  closed: boolean;
  supportsDeltaShelter: boolean;
  lastShelterVersion: number | null;
  lastShelterSentAtMs: number;
  lastSnapshotMode: string | null;
  lastRaidId: string | null;
  lastStaticsSig: number | null;
  lastSeenAtMs: number;
  msgWindowStartMs: number;
  msgCount: number;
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
  private nextConnId = 1;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private boundPort = 0;
  private heartbeatTimeoutMs: number;
  private heartbeatIntervalMs: number;
  private maxConnections: number;
  private maxMessagesPerSec: number;
  private killMessagesPerSec: number;
  private heartbeatPingMs: number;

  constructor(store?: SaveStore, options: SeaWsServerOptions = {}) {
    this.store = store;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 30_000;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 10_000;
    this.maxConnections = options.maxConnections ?? 200;
    this.maxMessagesPerSec = options.maxMessagesPerSec ?? 120;
    this.killMessagesPerSec = options.killMessagesPerSec ?? 400;
    this.heartbeatPingMs = options.heartbeatPingMs ?? 20_000;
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

      const conn: WsClientConn = {
        id: this.nextConnId++,
        socket: tcp,
        buffer: Buffer.alloc(0),
        playerId: null,
        closed: false,
        supportsDeltaShelter: false,
        lastShelterVersion: null,
        lastShelterSentAtMs: 0,
        lastSnapshotMode: null,
        lastRaidId: null,
        lastStaticsSig: null,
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
        try {
          const parsed = JSON.parse(f.payload.toString('utf8'));
          if (parsed && typeof parsed === 'object' && parsed.type === 'HELLO') {
            conn.supportsDeltaShelter = parsed.supportsDeltaShelter === true;
            conn.lastShelterVersion = null;
            conn.lastShelterSentAtMs = 0;
            conn.lastSnapshotMode = null;
            conn.lastRaidId = null;
            conn.lastStaticsSig = null;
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
    if (!conn || conn.closed || conn.socket.destroyed) return;
    if (msg.type === 'WORLD_SNAPSHOT' && conn.socket.writableLength > MAX_SNAPSHOT_QUEUE_BYTES) {
      return;
    }
    if (msg.type === 'WELCOME') {
      conn.lastShelterVersion = null;
      conn.lastShelterSentAtMs = 0;
      conn.lastSnapshotMode = null;
      conn.lastRaidId = null;
      conn.lastStaticsSig = null;
    }

    let payloadStr: string;
    if (msg.type === 'WORLD_SNAPSHOT' && conn.supportsDeltaShelter) {
      // The shelter payload (spliced or omitted) never carries its per-tick clocks, so they
      // ride along on every delta snapshot.
      const snap = { ...msg.snapshot, shelterClock: pickShelterClock(msg.snapshot.shelter) };
      const now = Date.now();
      const refreshIntervalMs = snap.mode === 'SEA_RAID' ? 1500 : 500;
      // Structural changes are tracked by an integer version, so no per-player serialisation
      // is needed to decide whether the shelter has to travel again.
      const version = snap.shelterVersion ?? null;
      let omitShelter = false;
      if (
        snap.mode === 'SEA_RAID' &&
        conn.lastSnapshotMode === 'SEA_RAID' &&
        conn.lastShelterVersion !== null &&
        now - conn.lastShelterSentAtMs < refreshIntervalMs
      ) {
        omitShelter = true;
      } else if (
        version !== null &&
        conn.lastShelterVersion === version &&
        conn.lastSnapshotMode === snap.mode &&
        now - conn.lastShelterSentAtMs < refreshIntervalMs
      ) {
        omitShelter = true;
      } else {
        conn.lastShelterVersion = version;
        conn.lastShelterSentAtMs = now;
      }
      conn.lastSnapshotMode = snap.mode;

      // Near-static raid lists (loot nodes, POIs) only travel when their signature changed.
      let raidForWire: RaidWire | null = snap.raid;
      if (snap.raid) {
        const sig = snap.raid.staticsSig ?? null;
        if (conn.lastRaidId === snap.raid.raidId && sig !== null && conn.lastStaticsSig === sig) {
          raidForWire = { ...snap.raid, lootNodes: undefined, pois: undefined };
        } else {
          conn.lastRaidId = snap.raid.raidId;
          conn.lastStaticsSig = sig;
        }
      } else {
        conn.lastRaidId = null;
        conn.lastStaticsSig = null;
      }

      if (omitShelter) {
        payloadStr = JSON.stringify(
          { ...msg, snapshot: { ...snap, shelter: undefined, raid: raidForWire } },
          roundFloatReplacer
        );
      } else {
        const wire = this.core.getShelterWire(snap.roomCode);
        if (wire && wire.version === version) {
          // Splice in the shelter JSON that the core serialised once per room per tick.
          const shell = JSON.stringify(
            { ...msg, snapshot: { ...snap, shelter: SHELTER_FRAGMENT_TOKEN, raid: raidForWire } },
            roundFloatReplacer
          );
          payloadStr = shell.replace(`"${SHELTER_FRAGMENT_TOKEN}"`, () => wire.json);
        } else {
          payloadStr = JSON.stringify({ ...msg, snapshot: { ...snap, raid: raidForWire } }, roundFloatReplacer);
        }
      }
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

    this.heartbeatTimer = setInterval(() => this.sweepIdleConnections(), this.heartbeatIntervalMs);
    if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref();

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
