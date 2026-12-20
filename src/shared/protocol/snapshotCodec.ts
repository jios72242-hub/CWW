import type { AuthoritativeWorldSnapshot, SeaPoiState, SeaRaidSnapshot, ShelterState, WorldLootNode } from '../types.ts';
import type { ServerMessage } from './messages.ts';
import { applyShelterHot, roundFloatReplacer, type ShelterHotWire } from './snapshotWire.ts';

/**
 * One encoder per connection on the server side, one decoder per connection on the client side.
 * The WebSocket server and the single-player loopback transport both go through this pair, so
 * solo play exercises exactly the bytes a multiplayer client receives.
 */

/** Value of `HELLO.shelterWire` for clients that understand the structural/hot shelter split. */
export const SHELTER_WIRE_VERSION = 2;

/** While at sea the base only feeds the alert bar, so its hot payload is throttled. */
export const SEA_RAID_SHELTER_HOT_INTERVAL_MS = 500;

/** Shelter payload for one room at one tick (see `AuthoritativeServerCore.getShelterWire`). */
export interface ShelterWireFrame {
  version: number;
  structJson: string;
  hotJson: string;
}

export type ShelterWireSource = (roomCode: string) => ShelterWireFrame | null;

/** Raid payload on the wire: the near-static lists may be omitted when their signature is unchanged. */
type RaidWire = Omit<SeaRaidSnapshot, 'lootNodes' | 'pois'> & {
  lootNodes?: SeaRaidSnapshot['lootNodes'];
  pois?: SeaRaidSnapshot['pois'];
};

/** Snapshot as it travels: shelter may be omitted, the hot payload rides beside it. */
export type WireWorldSnapshot = Omit<AuthoritativeWorldSnapshot, 'shelter' | 'raid'> & {
  shelter?: ShelterState;
  shelterHot?: ShelterHotWire;
  raid: (SeaRaidSnapshot | RaidWire) | null;
};

const STRUCT_TOKEN = '__CWW_SHELTER_STRUCT__';
const HOT_TOKEN = '__CWW_SHELTER_HOT__';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Server side: turns outgoing messages into wire text for one connection. */
export class SnapshotEncoder {
  /** True once the client announced `shelterWire: 2`; older clients get full snapshots. */
  public deltaShelter: boolean;
  private lastShelterVersion: number | null = null;
  private lastHotAtMs = Number.NEGATIVE_INFINITY;
  private lastRaidId: string | null = null;
  private lastStaticsSig: number | null = null;

  constructor(deltaShelter = false) {
    this.deltaShelter = deltaShelter;
  }

  /** A HELLO (re)negotiates the wire and restarts the delta chain. */
  public onHello(raw: unknown): void {
    this.deltaShelter = isRecord(raw) && raw.shelterWire === SHELTER_WIRE_VERSION;
    this.reset();
  }

  public reset(): void {
    this.lastShelterVersion = null;
    this.lastHotAtMs = Number.NEGATIVE_INFINITY;
    this.lastRaidId = null;
    this.lastStaticsSig = null;
  }

  public encode(msg: ServerMessage, shelterWire: ShelterWireSource, nowMs: number): string {
    if (msg.type === 'WELCOME') this.reset();
    if (msg.type !== 'WORLD_SNAPSHOT' || !this.deltaShelter) {
      return JSON.stringify(msg, roundFloatReplacer);
    }
    const snap = msg.snapshot;

    // Near-static raid lists (loot nodes, POIs) only travel when their signature changed.
    let raid: RaidWire | null = snap.raid;
    if (snap.raid) {
      const sig = snap.raid.staticsSig ?? null;
      if (this.lastRaidId === snap.raid.raidId && sig !== null && this.lastStaticsSig === sig) {
        raid = { ...snap.raid, lootNodes: undefined, pois: undefined };
      } else {
        this.lastRaidId = snap.raid.raidId;
        this.lastStaticsSig = sig;
      }
    } else {
      this.lastRaidId = null;
      this.lastStaticsSig = null;
    }

    const wire = shelterWire(snap.roomCode);
    if (!wire) {
      // No cached payload for this room: send the full shelter and restart the chain.
      this.lastShelterVersion = null;
      return JSON.stringify({ ...msg, snapshot: { ...snap, raid } }, roundFloatReplacer);
    }
    const sendStruct = wire.version !== this.lastShelterVersion;
    // A structural payload is always completed by the hot one of the same tick.
    const sendHot =
      sendStruct ||
      snap.mode !== 'SEA_RAID' ||
      nowMs - this.lastHotAtMs >= SEA_RAID_SHELTER_HOT_INTERVAL_MS;
    const shell = JSON.stringify(
      {
        ...msg,
        snapshot: {
          ...snap,
          shelter: sendStruct ? STRUCT_TOKEN : undefined,
          shelterHot: sendHot ? HOT_TOKEN : undefined,
          raid
        }
      },
      roundFloatReplacer
    );
    let out = shell;
    if (sendStruct) {
      out = out.replace(`"${STRUCT_TOKEN}"`, () => wire.structJson);
      this.lastShelterVersion = wire.version;
    }
    if (sendHot) {
      out = out.replace(`"${HOT_TOKEN}"`, () => wire.hotJson);
      this.lastHotAtMs = nowMs;
    }
    return out;
  }
}

export interface RaidStaticsCache {
  raidId: string;
  lootNodes: WorldLootNode[];
  pois: SeaPoiState[];
}

/**
 * The server omits the near-static raid lists (loot nodes, POIs) while their content signature
 * is unchanged. Refill them from the last full payload so every consumer sees a complete
 * snapshot, and return the cache to keep for the next frame.
 */
export function mergeRaidStatics(
  snapshot: AuthoritativeWorldSnapshot | WireWorldSnapshot,
  cache: RaidStaticsCache | null
): RaidStaticsCache | null {
  const raid = snapshot.raid as RaidWire | null;
  if (!raid) return null;
  if (raid.lootNodes && raid.pois) {
    return { raidId: raid.raidId, lootNodes: raid.lootNodes, pois: raid.pois };
  }
  const usable = cache && cache.raidId === raid.raidId ? cache : null;
  raid.lootNodes = raid.lootNodes ?? usable?.lootNodes ?? [];
  raid.pois = raid.pois ?? usable?.pois ?? [];
  return usable ?? { raidId: raid.raidId, lootNodes: raid.lootNodes, pois: raid.pois };
}

/** Client side: completes trimmed frames from what earlier frames carried. */
export class SnapshotDecoder {
  private shelter: ShelterState | null = null;
  private raidStatics: RaidStaticsCache | null = null;
  /** Frames whose hot lists did not line up with the cached structure (should stay 0). */
  public misalignedFrames = 0;

  public reset(): void {
    this.shelter = null;
    this.raidStatics = null;
  }

  /** Parses one text frame. Returns null for a snapshot that cannot be completed yet. */
  public decode(text: string): ServerMessage | null {
    return this.complete(JSON.parse(text) as ServerMessage);
  }

  public complete(msg: ServerMessage): ServerMessage | null {
    if (msg.type === 'WELCOME') {
      this.reset();
      return msg;
    }
    if (msg.type !== 'WORLD_SNAPSHOT') return msg;
    const snap = msg.snapshot as unknown as WireWorldSnapshot;
    if (snap.shelter) {
      this.shelter = snap.shelter;
    } else if (this.shelter) {
      snap.shelter = this.shelter;
    } else {
      return null;
    }
    if (snap.shelterHot) {
      if (!applyShelterHot(snap.shelter, snap.shelterHot)) this.misalignedFrames += 1;
      delete snap.shelterHot;
    }
    this.raidStatics = mergeRaidStatics(snap, this.raidStatics);
    return msg;
  }
}
