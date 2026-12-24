import type {
  AuthoritativeWorldSnapshot,
  AvatarStyleId,
  BuildingKind,
  ClientInputState,
  ItemId,
  RaidPingKind,
  RaidResultSummary,
  WallKind
} from '../types.ts';
import type { LampVariety } from '../config/lamps.ts';
import { isQuickChatId } from '../config/quickChat.ts';

export const PROTOCOL_VERSION = 1;

export type ClientMessage =
  | {
      type: 'HELLO';
      protocolVersion: number;
      authToken: string;
      playerName: string;
      avatar: AvatarStyleId;
      roomCode?: string;
      createRoom?: boolean;
      /** Legacy (clock-only) delta flag; the server now answers it with full snapshots. */
      supportsDeltaShelter?: boolean;
      /** `2`: the client completes structural/hot shelter frames (see protocol/snapshotCodec.ts). */
      shelterWire?: number;
    }
  | {
      type: 'INPUT_FRAME';
      protocolVersion: number;
      input: ClientInputState;
    }
  | {
      type: 'FIRE_HOOK';
      protocolVersion: number;
      aimX: number;
      aimY: number;
      aimZ: number;
    }
  | {
      type: 'FIRE_WEAPON';
      protocolVersion: number;
      aimX: number;
      aimY: number;
      aimZ: number;
      clientShotTimeMs: number;
    }
  | {
      type: 'PICKUP_NEARBY';
      protocolVersion: number;
      targetUid?: string;
    }
  | {
      type: 'USE_CONSUMABLE';
      protocolVersion: number;
      itemId: ItemId;
      fromStorage?: boolean;
    }
  | {
      type: 'MOVE_ITEM';
      protocolVersion: number;
      from: 'backpack' | 'securePod' | 'storage';
      to: 'backpack' | 'securePod' | 'storage';
      itemId: ItemId;
      qty: number;
    }
  | {
      type: 'BUILD_ACTION';
      protocolVersion: number;
      action:
        | 'EXPAND_TILE'
        | 'REINFORCE_TILE'
        | 'REPAIR_TILE'
        | 'REPAIR_ALL'
        | 'PLACE'
        | 'RELOCATE'
        | 'UPGRADE'
        | 'UPGRADE_CAMP'
        | 'DEMOLISH'
        | 'COLLECT_ALL'
        | 'START_MACHINE'
        | 'STOP_MACHINE'
        | 'PLACE_BARRICADE'
        | 'PLACE_WALL'
        | 'UPGRADE_WALL'
        | 'UPGRADE_WALLS_BATCH'
        | 'REINFORCE_TILES_BATCH'
        | 'REPAIR_WALL'
        | 'DEMOLISH_WALL'
        | 'TOGGLE_OVERLOAD'
        | 'EXTINGUISH_FIRE'
        | 'TOGGLE_LINK'
        | 'SLEEP_CAMP'
        | 'WAKE_CAMP'
        | 'SHELTER_STRIKE'
        | 'SET_LAMP';
      gx: number;
      gz: number;
      kind?: BuildingKind;
      wallKind?: WallKind;
      /** Batch upgrades: only pieces currently at this level/tier go up one step. */
      fromLevel?: 1 | 2;
      /** Optional captive assigned to build/construct this facility. */
      builderUid?: string;
      uid?: string;
      targetUid?: string;
      linkKind?: 'power' | 'water';
      side?: 'N' | 'E' | 'S' | 'W';
      /** Jellyfish lamp: variety to build (PLACE) or to switch to (SET_LAMP). */
      lampVariety?: LampVariety;
    }
  | {
      type: 'CAPTIVE_ACTION';
      protocolVersion: number;
      action:
        | 'FEED'
        | 'ASSIGN'
        | 'UNASSIGN'
        | 'ABANDON'
        | 'TREAT'
        | 'ASSIGN_SALVAGE'
        | 'ASSIGN_AUTO_HARVEST'
        | 'ASSIGN_MAINTENANCE'
        | 'RELEASE_STANDBY'
        | 'FEED_ALL'
        | 'SOOTHE_ALL'
        | 'SET_AUTO_DISPATCH';
      /** Required for every action except the batch ones (FEED_ALL, SOOTHE_ALL, SET_AUTO_DISPATCH). */
      captiveUid?: string;
      buildingUid?: string;
      /** SET_AUTO_DISPATCH only: whether idle captives may dispatch themselves. */
      enabled?: boolean;
    }
  | {
      type: 'NPC_ACTION';
      protocolVersion: number;
      eventId: string;
      optionId: string;
    }
  | {
      type: 'CRAFT_ACTION';
      protocolVersion: number;
      action: 'CRAFT' | 'UPGRADE_GEAR' | 'REPAIR_GEAR' | 'OPEN_CRATE';
      recipeId?: string;
    }
  | {
      type: 'RAID_ACTION';
      protocolVersion: number;
      action:
        | 'START_RAID'
        | 'RESPAWN_SHELTER'
        | 'SKIP_TUTORIAL'
        | 'JETTISON'
        | 'TURBO_BOOST'
        | 'SONAR_PULSE'
        | 'SEND_PING'
        | 'EMERGENCY_EVAC';
      withBots?: boolean;
      pingKind?: RaidPingKind;
      x?: number;
      z?: number;
    }
  | {
      type: 'DEFENSE_ACTION';
      protocolVersion: number;
      action: 'START_WAVE' | 'SET_FOCUS' | 'CLEAR_FOCUS';
      /** Target fish for SET_FOCUS. */
      fishUid?: string;
    }
  | {
      type: 'PING';
      protocolVersion: number;
      clientTimeMs: number;
    }
  | {
      /** Quick tactical phrase / emote: an id from QUICK_CHAT_PHRASES, never free text. */
      type: 'QUICK_CHAT';
      protocolVersion: number;
      phraseId: string;
    };

export type ServerMessage =
  | {
      type: 'WELCOME';
      protocolVersion: number;
      playerId: string;
      teamId: string;
      roomCode: string;
      authToken: string;
    }
  | {
      type: 'WORLD_SNAPSHOT';
      protocolVersion: number;
      snapshot: AuthoritativeWorldSnapshot;
    }
  | {
      type: 'RAID_RESULT';
      protocolVersion: number;
      summary: RaidResultSummary;
    }
  | {
      type: 'EVENT_NOTICE';
      protocolVersion: number;
      level: 'info' | 'warn' | 'danger' | 'success';
      text: string;
    }
  | {
      type: 'ERROR_NOTICE';
      protocolVersion: number;
      code: string;
      text: string;
    }
  | {
      type: 'PONG';
      protocolVersion: number;
      clientTimeMs: number;
      serverTimeMs: number;
    };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Canonical room code: upper-case letters and digits only, 3–8 characters. Spaces and hyphens a
 * player may type are dropped first. Anything else is refused (null) instead of being trimmed,
 * because two spellings that end up as the same save file must never become two live rooms.
 */
export function normalizeRoomCode(raw: string): string | null {
  const code = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
  return /^[A-Z0-9]{3,8}$/.test(code) ? code : null;
}

/** HELLO refusals that leave the client without a room (shown on the lobby screen). */
export const HELLO_REJECTION_CODES: ReadonlySet<string> = new Set([
  'BAD_ROOM_CODE',
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'SERVER_BUSY'
]);

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Runtime protocol validator for untrusted client packets.
 * Rejects bad protocolVersion, NaN/Infinity coordinates, or malformed shapes.
 */
export function parseClientMessage(raw: unknown): { ok: true; msg: ClientMessage } | { ok: false; reason: string } {
  if (!isRecord(raw)) return { ok: false, reason: 'Packet is not an object' };
  if (raw.protocolVersion !== PROTOCOL_VERSION) {
    return { ok: false, reason: `Unsupported protocolVersion: ${String(raw.protocolVersion)}` };
  }
  const type = raw.type;
  if (typeof type !== 'string') return { ok: false, reason: 'Missing message type' };

  switch (type) {
    case 'HELLO': {
      if (typeof raw.authToken !== 'string' || raw.authToken.length < 4 || raw.authToken.length > 96) {
        return { ok: false, reason: 'Invalid authToken' };
      }
      const name = typeof raw.playerName === 'string' ? raw.playerName.trim().slice(0, 16) : '海员';
      const avatar =
        raw.avatar === 'cyan_ranger' || raw.avatar === 'lime_tinker' ? raw.avatar : 'orange_diver';
      let roomCode: string | undefined;
      if (typeof raw.roomCode === 'string' && raw.roomCode.trim().length > 0) {
        const normalized = normalizeRoomCode(raw.roomCode);
        if (!normalized) return { ok: false, reason: 'Invalid roomCode' };
        roomCode = normalized;
      }
      return {
        ok: true,
        msg: {
          type: 'HELLO',
          protocolVersion: PROTOCOL_VERSION,
          authToken: raw.authToken,
          playerName: name || '海员',
          avatar,
          roomCode,
          createRoom: Boolean(raw.createRoom),
          supportsDeltaShelter: raw.supportsDeltaShelter === true ? true : undefined,
          shelterWire: isFiniteNum(raw.shelterWire) ? Math.floor(raw.shelterWire) : undefined
        }
      };
    }
    case 'INPUT_FRAME': {
      if (!isRecord(raw.input)) return { ok: false, reason: 'Missing input object' };
      const inp = raw.input;
      if (
        !isFiniteNum(inp.seq) ||
        !isFiniteNum(inp.moveX) ||
        !isFiniteNum(inp.moveZ) ||
        !isFiniteNum(inp.diveDelta)
      ) {
        return { ok: false, reason: 'Non-finite input axes' };
      }
      return {
        ok: true,
        msg: {
          type: 'INPUT_FRAME',
          protocolVersion: PROTOCOL_VERSION,
          input: {
            seq: Math.max(0, Math.floor(inp.seq)),
            moveX: clamp(inp.moveX, -1, 1),
            moveZ: clamp(inp.moveZ, -1, 1),
            diveDelta: clamp(inp.diveDelta, -1, 1),
            sprint: Boolean(inp.sprint),
            extractHold: Boolean(inp.extractHold)
          }
        }
      };
    }
    case 'FIRE_HOOK': {
      if (!isFiniteNum(raw.aimX) || !isFiniteNum(raw.aimY) || !isFiniteNum(raw.aimZ)) {
        return { ok: false, reason: 'Invalid hook aim vector' };
      }
      return {
        ok: true,
        msg: {
          type: 'FIRE_HOOK',
          protocolVersion: PROTOCOL_VERSION,
          aimX: clamp(raw.aimX, -1000, 1000),
          aimY: clamp(raw.aimY, -100, 100),
          aimZ: clamp(raw.aimZ, -1000, 1000)
        }
      };
    }
    case 'FIRE_WEAPON': {
      if (
        !isFiniteNum(raw.aimX) ||
        !isFiniteNum(raw.aimY) ||
        !isFiniteNum(raw.aimZ) ||
        !isFiniteNum(raw.clientShotTimeMs)
      ) {
        return { ok: false, reason: 'Invalid weapon aim vector' };
      }
      return {
        ok: true,
        msg: {
          type: 'FIRE_WEAPON',
          protocolVersion: PROTOCOL_VERSION,
          aimX: clamp(raw.aimX, -1000, 1000),
          aimY: clamp(raw.aimY, -100, 100),
          aimZ: clamp(raw.aimZ, -1000, 1000),
          clientShotTimeMs: raw.clientShotTimeMs
        }
      };
    }
    case 'PICKUP_NEARBY': {
      const targetUid = typeof raw.targetUid === 'string' ? raw.targetUid.slice(0, 48) : undefined;
      return {
        ok: true,
        msg: { type: 'PICKUP_NEARBY', protocolVersion: PROTOCOL_VERSION, targetUid }
      };
    }
    case 'USE_CONSUMABLE': {
      if (typeof raw.itemId !== 'string') return { ok: false, reason: 'Missing itemId' };
      return {
        ok: true,
        msg: {
          type: 'USE_CONSUMABLE',
          protocolVersion: PROTOCOL_VERSION,
          itemId: raw.itemId as ItemId,
          fromStorage: Boolean(raw.fromStorage)
        }
      };
    }
    case 'MOVE_ITEM': {
      if (
        (raw.from !== 'backpack' && raw.from !== 'securePod' && raw.from !== 'storage') ||
        (raw.to !== 'backpack' && raw.to !== 'securePod' && raw.to !== 'storage') ||
        typeof raw.itemId !== 'string' ||
        !isFiniteNum(raw.qty)
      ) {
        return { ok: false, reason: 'Invalid MOVE_ITEM payload' };
      }
      return {
        ok: true,
        msg: {
          type: 'MOVE_ITEM',
          protocolVersion: PROTOCOL_VERSION,
          from: raw.from,
          to: raw.to,
          itemId: raw.itemId as ItemId,
          qty: clamp(Math.floor(raw.qty), 1, 99)
        }
      };
    }
    case 'BUILD_ACTION': {
      const validActions = new Set([
        'EXPAND_TILE',
        'REINFORCE_TILE',
        'REPAIR_TILE',
        'REPAIR_ALL',
        'PLACE',
        'RELOCATE',
        'UPGRADE',
        'UPGRADE_CAMP',
        'DEMOLISH',
        'COLLECT_ALL',
        'START_MACHINE',
        'STOP_MACHINE',
        'PLACE_BARRICADE',
        'PLACE_WALL',
        'UPGRADE_WALL',
        'UPGRADE_WALLS_BATCH',
        'REINFORCE_TILES_BATCH',
        'REPAIR_WALL',
        'DEMOLISH_WALL',
        'TOGGLE_OVERLOAD',
        'EXTINGUISH_FIRE',
        'TOGGLE_LINK',
        'SLEEP_CAMP',
        'WAKE_CAMP',
        'SHELTER_STRIKE',
        'SET_LAMP'
      ]);
      if (typeof raw.action !== 'string' || !validActions.has(raw.action)) {
        return { ok: false, reason: 'Invalid BUILD_ACTION action' };
      }
      const gx = isFiniteNum(raw.gx) ? Math.round(raw.gx) : 0;
      const gz = isFiniteNum(raw.gz) ? Math.round(raw.gz) : 0;
      return {
        ok: true,
        msg: {
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: raw.action as Extract<ClientMessage, { type: 'BUILD_ACTION' }>['action'],
          gx,
          gz,
          kind: typeof raw.kind === 'string' ? (raw.kind as BuildingKind) : undefined,
          wallKind: typeof raw.wallKind === 'string' ? (raw.wallKind as WallKind) : undefined,
          builderUid:
            typeof raw.builderUid === 'string' ? raw.builderUid.slice(0, 48) : undefined,
          uid: typeof raw.uid === 'string' ? raw.uid.slice(0, 48) : undefined,
          targetUid: typeof raw.targetUid === 'string' ? raw.targetUid.slice(0, 48) : undefined,
          linkKind: raw.linkKind === 'power' || raw.linkKind === 'water' ? raw.linkKind : undefined,
          fromLevel: raw.fromLevel === 1 || raw.fromLevel === 2 ? raw.fromLevel : undefined,
          side:
            raw.side === 'N' || raw.side === 'E' || raw.side === 'S' || raw.side === 'W'
              ? raw.side
              : undefined,
          // Unknown names travel on so the rules can refuse them instead of building another lamp.
          lampVariety:
            typeof raw.lampVariety === 'string'
              ? (raw.lampVariety.slice(0, 16) as LampVariety)
              : undefined
        }
      };
    }
    case 'CAPTIVE_ACTION': {
      if (
        raw.action !== 'FEED' &&
        raw.action !== 'ASSIGN' &&
        raw.action !== 'UNASSIGN' &&
        raw.action !== 'ABANDON' &&
        raw.action !== 'TREAT' &&
        raw.action !== 'ASSIGN_SALVAGE' &&
        raw.action !== 'ASSIGN_AUTO_HARVEST' &&
        raw.action !== 'ASSIGN_MAINTENANCE' &&
        raw.action !== 'RELEASE_STANDBY' &&
        raw.action !== 'FEED_ALL' &&
        raw.action !== 'SOOTHE_ALL' &&
        raw.action !== 'SET_AUTO_DISPATCH'
      ) {
        return { ok: false, reason: 'Invalid CAPTIVE_ACTION action' };
      }
      const isBatch =
        raw.action === 'FEED_ALL' ||
        raw.action === 'SOOTHE_ALL' ||
        raw.action === 'SET_AUTO_DISPATCH';
      if (!isBatch && (typeof raw.captiveUid !== 'string' || raw.captiveUid.length === 0)) {
        return { ok: false, reason: 'Missing captiveUid' };
      }
      return {
        ok: true,
        msg: {
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: raw.action,
          captiveUid: isBatch
            ? undefined
            : (raw.captiveUid as string).slice(0, 48),
          buildingUid:
            typeof raw.buildingUid === 'string' ? raw.buildingUid.slice(0, 48) : undefined,
          enabled: typeof raw.enabled === 'boolean' ? raw.enabled : undefined
        }
      };
    }
    case 'DEFENSE_ACTION': {
      if (raw.action === 'SET_FOCUS') {
        if (typeof raw.fishUid !== 'string' || raw.fishUid.length === 0 || raw.fishUid.length > 48) {
          return { ok: false, reason: 'Invalid DEFENSE_ACTION fishUid' };
        }
        return {
          ok: true,
          msg: {
            type: 'DEFENSE_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'SET_FOCUS',
            fishUid: raw.fishUid.slice(0, 48)
          }
        };
      }
      if (raw.action === 'CLEAR_FOCUS') {
        return {
          ok: true,
          msg: { type: 'DEFENSE_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'CLEAR_FOCUS' }
        };
      }
      if (raw.action !== 'START_WAVE') {
        return { ok: false, reason: 'Invalid DEFENSE_ACTION action' };
      }
      return {
        ok: true,
        msg: { type: 'DEFENSE_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_WAVE' }
      };
    }
    case 'NPC_ACTION': {
      if (typeof raw.eventId !== 'string' || typeof raw.optionId !== 'string') {
        return { ok: false, reason: 'Invalid NPC_ACTION payload' };
      }
      return {
        ok: true,
        msg: {
          type: 'NPC_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          eventId: raw.eventId.slice(0, 48),
          optionId: raw.optionId.slice(0, 32)
        }
      };
    }
    case 'CRAFT_ACTION': {
      if (
        raw.action !== 'CRAFT' &&
        raw.action !== 'UPGRADE_GEAR' &&
        raw.action !== 'REPAIR_GEAR' &&
        raw.action !== 'OPEN_CRATE'
      ) {
        return { ok: false, reason: 'Invalid CRAFT_ACTION' };
      }
      return {
        ok: true,
        msg: {
          type: 'CRAFT_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: raw.action,
          recipeId: typeof raw.recipeId === 'string' ? raw.recipeId.slice(0, 48) : undefined
        }
      };
    }
    case 'RAID_ACTION': {
      if (
        raw.action !== 'START_RAID' &&
        raw.action !== 'RESPAWN_SHELTER' &&
        raw.action !== 'SKIP_TUTORIAL' &&
        raw.action !== 'JETTISON' &&
        raw.action !== 'TURBO_BOOST' &&
        raw.action !== 'SONAR_PULSE' &&
        raw.action !== 'SEND_PING' &&
        raw.action !== 'EMERGENCY_EVAC'
      ) {
        return { ok: false, reason: 'Invalid RAID_ACTION' };
      }
      const pingKind: RaidPingKind | undefined =
        raw.pingKind === 'loot' ||
        raw.pingKind === 'danger' ||
        raw.pingKind === 'extract' ||
        raw.pingKind === 'help'
          ? raw.pingKind
          : undefined;
      return {
        ok: true,
        msg: {
          type: 'RAID_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: raw.action,
          withBots: raw.withBots === undefined ? true : Boolean(raw.withBots),
          pingKind,
          x: isFiniteNum(raw.x) ? clamp(raw.x, -2000, 2000) : undefined,
          z: isFiniteNum(raw.z) ? clamp(raw.z, -2000, 2000) : undefined
        }
      };
    }
    case 'PING': {
      if (!isFiniteNum(raw.clientTimeMs)) return { ok: false, reason: 'Invalid PING timestamp' };
      return {
        ok: true,
        msg: {
          type: 'PING',
          protocolVersion: PROTOCOL_VERSION,
          clientTimeMs: raw.clientTimeMs
        }
      };
    }
    case 'QUICK_CHAT': {
      if (!isQuickChatId(raw.phraseId)) return { ok: false, reason: 'Invalid QUICK_CHAT phraseId' };
      return {
        ok: true,
        msg: { type: 'QUICK_CHAT', protocolVersion: PROTOCOL_VERSION, phraseId: raw.phraseId }
      };
    }
    default:
      return { ok: false, reason: `Unknown message type: ${type}` };
  }
}
