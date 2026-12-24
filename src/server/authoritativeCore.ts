import { SEA_MAP_CONFIG } from '../shared/config/lootTables.ts';
import { MULTIPLAYER_CONFIG } from '../shared/config/threatsAndWeather.ts';
import {
  BOAT_CONFIG,
  GEAR_CONFIG,
  SURVIVAL_CONFIG,
  TICK_DT,
  boatTierConfig
} from '../shared/config/timeAndSurvival.ts';
import { parseClientMessage, PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '../shared/protocol/messages.ts';
import { generateRoomCode } from '../shared/rng.ts';
import {
  createDefaultPlayerProfile,
  createNewRoomSaveV2,
  CURRENT_SAVE_VERSION,
  type PlayerProfileSave,
  type RoomSaveDataV2
} from '../shared/save/saveMigration.ts';
import { addItemToUnlimitedStacks, calcStacksValue, moveItemBetweenContainers } from '../shared/sim/inventory.ts';
import { GEAR_UPGRADE_RECIPES, ITEMS } from '../shared/config/items.ts';
import { FISH_CATALOG } from '../shared/config/fishCatalog.ts';
import {
  buildingUnlockText,
  buildingUpgradeRequirementText,
  canUpgradeBuildingLevel,
  canUpgradeGear,
  enemyPowerMultiplier,
  gearUnlockText,
  isBuildingUnlocked,
  maxDurabilityForCamp,
  XP_REWARD
} from '../shared/config/progression.ts';
import { BUILDINGS, RAFT_GRID_CONFIG, buildingCenter, nextBuildingLevel } from '../shared/config/buildings.ts';
import { LAMP_LABELS } from '../shared/config/lamps.ts';
import { awardShelterXp, campUpgrade } from '../shared/sim/progression.ts';
import {
  captiveExtractionFailureChance,
  abandonCaptive,
  assignCaptive,
  assignCaptiveToAutoHarvest,
  assignCaptiveToMaintenance,
  assignCaptiveToSalvage,
  extinguishFire,
  feedCaptive,
  releaseCaptiveStandby,
  setAutoDispatch,
  treatCaptive,
  toggleOverload,
  tryAddCaptive,
  unassignCaptive
} from '../shared/sim/powerSystem.ts';
import {
  activateBoatSonar,
  activateBoatTurboBoost,
  addRaidPing,
  createSeaRaidRuntime,
  firePlayerHook,
  firePlayerWeapon,
  jettisonCargo,
  killPlayerInRaid,
  pickupNearbyInRaid,
  requestEmergencyEvac,
  spawnPlayerInRaid,
  stepSeaRaidTick,
  type SeaRaidRuntime
} from '../shared/sim/seaRaidSim.ts';
import { buildRaidReport } from '../shared/sim/raidReport.ts';
import { describeCrateOpen, openSealedCrate } from '../shared/sim/crateSystem.ts';
import {
  claimNpcQuestStep,
  parseNpcQuestEventId,
  resolveNpcOption
} from '../shared/sim/npcEvents.ts';
import {
  calcShelterRespawnBonus,
  calcShelterStorageCapacity,
  clampToNearestShelterDeckPos,
  collectShelterProductionDetailed,
  craftAtBench,
  demolishBuilding,
  expandRaftTile,
  relocateBuilding,
  setLampVariety,
  startBuildingConstruction,
  reinforceRaftTile,
  repairGearAtBench,
  repairRaftTile,
  resolveShelterDeckMove,
  startBuilding,
  stepShelterTick,
  stopBuilding,
  toggleFacilityLink,
  upgradeBuilding,
  upgradeGearAtBench
} from '../shared/sim/shelterSim.ts';
import { placeBarricade, placeWall, repairWall, demolishWall, upgradeWall, wallPlacementSides } from '../shared/sim/shelterSim.ts';
import {
  feedAllCaptives,
  reinforceTilesBatch,
  repairAllShelter,
  upgradeWallsBatch,
  sootheCaptives
} from '../shared/sim/shelterOps.ts';
import { WALL_DEFS, isWallKind } from '../shared/config/walls.ts';
import { QUICK_CHAT_BY_ID, QUICK_CHAT_COOLDOWN_MS, QUICK_CHAT_TTL_SEC } from '../shared/config/quickChat.ts';
import {
  setShelterFocusFish,
  startShelterDefenseWaveNow,
  shelterStrikeCooldownMs,
  strikeShelterFish
} from '../shared/sim/shelterDefense.ts';
import { stepPlayerVitals, useConsumableItem } from '../shared/sim/survivalSim.ts';
import type {
  AuthoritativeWorldSnapshot,
  AvatarStyleId,
  ClientInputState,
  GameMode,
  ItemId,
  PlayerSimState,
  ProjectileState,
  RoomMemberInfo,
  SeaRaidSnapshot,
  TutorialEvent
} from '../shared/types.ts';
import { LagCompensationHistory } from './lagCompensation.ts';
import { computeRaidStaticsSig, encodeShelterWire } from '../shared/protocol/snapshotWire.ts';
import type { ShelterWireFrame } from '../shared/protocol/snapshotCodec.ts';
import { MemorySaveStore, type SaveStore } from '../shared/save/saveStore.ts';

/** Snapshot view of a player's quick phrase while its bubble is still up. */
function quickChatView(
  chat: { phraseId: string; seq: number; atMs: number } | undefined,
  nowMs: number
): RoomMemberInfo['quickChat'] {
  if (!chat) return undefined;
  const ageSec = Math.max(0, (nowMs - chat.atMs) / 1000);
  if (ageSec >= QUICK_CHAT_TTL_SEC) return undefined;
  return { phraseId: chat.phraseId, seq: chat.seq, ageSec: Math.round(ageSec * 10) / 10 };
}

interface ConnectedPlayerSession {
  playerId: string;
  authToken: string;
  name: string;
  avatar: AvatarStyleId;
  roomCode: string;
  teamId: string;
  online: boolean;
  mode: GameMode;
  activeRaidId: string | null;
  sleepingInCamp: boolean;
  shelterPos: { x: number; z: number; vx: number; vz: number; facingAngle: number };
  lastInput: ClientInputState;
  lastAckSeq: number;
  lastActionMs: number;
  /** Earliest time the next manual strike at the base may land. */
  nextStrikeAtMs: number;
  /** Backpack quantity on the previous tick, used to emit authoritative SALVAGE_STORED events. */
  lastBackpackQty: number;
  profile: PlayerProfileSave;
  /** Latest quick tactical phrase, relayed to the room through the member list. */
  quickChat?: { phraseId: string; seq: number; atMs: number };
}

interface RoomRuntime {
  roomCode: string;
  save: RoomSaveDataV2;
  memberIds: Set<string>;
  /** Set once the simulation advanced the room since the last save. */
  dirty?: boolean;
  /** Last time the room had an online member; drives idle-room eviction. */
  lastActiveAtMs: number;
  /** Set while waiting for the final snapshot to reach disk before the room is unloaded. */
  evicting?: boolean;
  /** Bumped whenever the shelter changes structurally; lets transports skip unchanged payloads. */
  shelterVersion?: number;
  /** Last serialised structural shelter JSON and the tick it was computed for. */
  shelterJson?: string;
  /** Hot shelter payload (clocks, progress, HP, grid, wave) of `shelterJsonTick`. */
  shelterHotJson?: string;
  /** Tick the cached wire was computed for; cleared when an action changes the room mid-tick. */
  shelterJsonTick?: number;
  /** Consecutive ticks whose simulation threw. */
  faultStreak?: number;
  /** Set after FAULT_TICK_LIMIT failing ticks: the room is no longer simulated. */
  faulted?: boolean;
}

interface RaidContainer {
  runtime: SeaRaidRuntime;
  lagComp: LagCompensationHistory;
  recentShotTimes: Map<string, number>;
  /** Bounties already paid out, as `roomCode:bountyId`: each one pays a room once per raid. */
  paidBounties: Set<string>;
  /** Consecutive ticks whose simulation threw. */
  faultStreak?: number;
}

/** Slack for packets that arrive bunched up, so an honest client is never refused. */
const STRIKE_JITTER_MS = 60;

/** Failing ticks in a row (3 s at 20Hz) after which a room or raid is taken out of the loop. */
const FAULT_TICK_LIMIT = 60;

export type OutboundSender = (playerId: string, msg: ServerMessage) => void;

/** Answers the connection a packet came from, even before it is bound to a player. */
export type DirectReply = (msg: ServerMessage) => void;

/**
 * Pure TypeScript Authoritative Game Server Core.
 * Drives both single-player local simulation and multi-client Node WebSocket multiplayer.
 */
export class AuthoritativeServerCore {
  private store: SaveStore;
  private send: OutboundSender;
  private rooms = new Map<string, RoomRuntime>();
  private sessionsByPlayerId = new Map<string, ConnectedPlayerSession>();
  private tokenToPlayerId = new Map<string, string>();
  private raids = new Map<string, RaidContainer>();
  private globalTick = 0;
  private roomSeq = 1;
  private raidSeq = 1;
  private autosaveAccumSec = 0;
  private evictAccumSec = 0;
  private idleRoomTtlMs: number;
  private nowMsFn: () => number;
  private createMissingRooms: boolean;
  private maxLoadedRooms: number;
  private maxRoomCreatesPerMinute: number;
  /** Creation times (ms) of the rooms made in the last minute, oldest first. */
  private recentRoomCreates: number[] = [];
  /** How often each failing tick step was seen (log throttling). */
  private faultLogCounts = new Map<string, number>();

  constructor(options?: {
    store?: SaveStore;
    sender?: OutboundSender;
    nowMsFn?: () => number;
    /** How long a room without online members stays in memory (default 10 minutes). */
    idleRoomTtlMs?: number;
    /**
     * Whether joining an unknown room code creates that room (default true: the single-player
     * loopback relies on it for SOLO01). The public server turns it off, so only an explicit
     * "create room" makes a room and nobody can mint save files by guessing codes.
     */
    createMissingRooms?: boolean;
    /** Refuse new rooms while this many are loaded (default unlimited). */
    maxLoadedRooms?: number;
    /** Server-wide budget of newly created rooms per minute (default unlimited). */
    maxRoomCreatesPerMinute?: number;
  }) {
    this.store = options?.store ?? new MemorySaveStore();
    this.send = options?.sender ?? (() => undefined);
    this.nowMsFn = options?.nowMsFn ?? (() => Date.now());
    this.idleRoomTtlMs = options?.idleRoomTtlMs ?? 10 * 60 * 1000;
    this.createMissingRooms = options?.createMissingRooms ?? true;
    this.maxLoadedRooms = options?.maxLoadedRooms ?? Number.POSITIVE_INFINITY;
    this.maxRoomCreatesPerMinute = options?.maxRoomCreatesPerMinute ?? Number.POSITIVE_INFINITY;
  }

  /** True while the room budgets still allow one more new room. */
  private canCreateRoom(): boolean {
    const now = this.nowMsFn();
    while (this.recentRoomCreates.length > 0 && now - this.recentRoomCreates[0] >= 60_000) {
      this.recentRoomCreates.shift();
    }
    return (
      this.rooms.size < this.maxLoadedRooms &&
      this.recentRoomCreates.length < this.maxRoomCreatesPerMinute
    );
  }

  public getRoomSave(roomCode: string): RoomSaveDataV2 | null {
    return this.rooms.get(roomCode.toUpperCase())?.save ?? null;
  }

  public getActiveRaid(raidId: string): SeaRaidRuntime | null {
    return this.raids.get(raidId)?.runtime ?? null;
  }

  public getSession(playerId: string): ConnectedPlayerSession | undefined {
    return this.sessionsByPlayerId.get(playerId);
  }

  /**
   * Serialised shelter payload for a room, computed at most once per tick and reused by every
   * player in that room. The structural part is versioned: the version only changes when the
   * structure does (the per-tick fields travel in the hot payload, see snapshotWire.ts), so
   * encoders compare integers instead of re-serialising per player.
   */
  public getShelterWire(roomCode: string): ShelterWireFrame | null {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return null;
    if (
      room.shelterJsonTick === this.globalTick &&
      room.shelterJson !== undefined &&
      room.shelterHotJson !== undefined &&
      room.shelterVersion !== undefined
    ) {
      return { version: room.shelterVersion, structJson: room.shelterJson, hotJson: room.shelterHotJson };
    }
    const { structJson, hotJson } = encodeShelterWire(room.save.shelter);
    if (structJson !== room.shelterJson) {
      room.shelterJson = structJson;
      room.shelterVersion = (room.shelterVersion ?? 0) + 1;
    }
    room.shelterHotJson = hotJson;
    room.shelterJsonTick = this.globalTick;
    return { version: room.shelterVersion ?? 0, structJson, hotJson };
  }

  private getOrLoadRoom(roomCode: string): RoomRuntime | null {
    const code = roomCode.toUpperCase();
    const existing = this.rooms.get(code);
    if (existing) return existing;
    const loaded = this.store.loadRoom(code);
    if (!loaded) return null;
    const rt: RoomRuntime = {
      roomCode: code,
      save: loaded,
      memberIds: new Set(),
      lastActiveAtMs: this.nowMsFn()
    };
    this.rooms.set(code, rt);
    return rt;
  }

  private createUniqueRoom(preferredCode?: string): RoomRuntime {
    this.recentRoomCreates.push(this.nowMsFn());
    let code = preferredCode?.toUpperCase() || '';
    while (!code || this.rooms.has(code) || this.store.loadRoom(code)) {
      code = generateRoomCode(this.nowMsFn() + this.roomSeq++ * 7919);
    }
    const save = createNewRoomSaveV2(code, false);
    const rt: RoomRuntime = {
      roomCode: code,
      save,
      memberIds: new Set(),
      lastActiveAtMs: this.nowMsFn()
    };
    this.rooms.set(code, rt);
    this.persistRoom(rt);
    return rt;
  }

  /**
   * Handles raw untrusted JSON packet from a client transport. `reply` reaches the sending
   * connection directly, which matters for refusals sent before a player is bound to it.
   */
  public handleRawPacket(
    connectionPlayerId: string | null,
    raw: unknown,
    onBindPlayer?: (playerId: string) => void,
    reply?: DirectReply
  ): string | null {
    const answer = (msg: ServerMessage): void => {
      if (reply) reply(msg);
      else if (connectionPlayerId) this.send(connectionPlayerId, msg);
    };
    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      const isHello =
        typeof raw === 'object' && raw !== null && (raw as { type?: unknown }).type === 'HELLO';
      answer(
        isHello && parsed.reason === 'Invalid roomCode'
          ? {
              type: 'ERROR_NOTICE',
              protocolVersion: PROTOCOL_VERSION,
              code: 'BAD_ROOM_CODE',
              text: '房间码格式不对：只能是 3–8 位字母或数字'
            }
          : {
              type: 'ERROR_NOTICE',
              protocolVersion: PROTOCOL_VERSION,
              code: 'BAD_PACKET',
              text: `非法协议包: ${parsed.reason}`
            }
      );
      return connectionPlayerId;
    }

    const msg = parsed.msg;
    if (msg.type === 'HELLO') {
      return this.handleHello(msg, onBindPlayer, answer) ?? connectionPlayerId;
    }

    if (!connectionPlayerId) return null;
    const session = this.sessionsByPlayerId.get(connectionPlayerId);
    if (!session) return null;

    this.handleAuthorizedMessage(session, msg);
    return connectionPlayerId;
  }

  public handleDisconnect(playerId: string): void {
    const s = this.sessionsByPlayerId.get(playerId);
    if (!s) return;
    s.online = false;
    // Leaving the world (tab close, reload, "return to lobby", network drop) must not let a
    // raider keep the sea loot: treat it as a death drop and pull the avatar out of the raid.
    this.abandonRaidOnExit(s, '断线退出了海域');
    const room = this.rooms.get(s.roomCode);
    if (room) {
      this.persistRoom(room);
    }
  }

  /**
   * Forcibly leaves an active sea raid without extraction: the backpack is dropped in place,
   * the gear takes the normal death durability penalty, the simulated avatar is removed from
   * the raid and the session returns to the shelter. Used by disconnects and by the legacy
   * RESPAWN_SHELTER action, so neither can be used to bank unextracted loot (or to reset
   * vitals for free while standing in the shelter).
   */
  public abandonRaidOnExit(session: ConnectedPlayerSession, reason: string): void {
    const raidId = session.activeRaidId;
    if (session.mode !== 'SEA_RAID' || !raidId) {
      session.mode = 'SHELTER';
      session.activeRaidId = null;
      return;
    }
    session.activeRaidId = null;
    session.mode = 'SHELTER';

    const container = this.raids.get(raidId);
    if (container) {
      const rt = container.runtime;
      const player = rt.snapshot.players.find((p) => p.playerId === session.playerId);
      if (player) {
        if (player.alive && !player.extracted) {
          const notices: Parameters<typeof killPlayerInRaid>[3] = [];
          const completions: Parameters<typeof killPlayerInRaid>[4] = [];
          killPlayerInRaid(rt, player, reason, notices, completions);
        }
        const idx = rt.snapshot.players.indexOf(player);
        if (idx >= 0) rt.snapshot.players.splice(idx, 1);
      }
      if (rt.snapshot.players.every((p) => p.isBot)) {
        this.raids.delete(raidId);
      }
    }

    const v = session.profile.vitals;
    v.hp = SURVIVAL_CONFIG.respawnHp;
    v.hunger = Math.max(SURVIVAL_CONFIG.respawnHunger, v.hunger);
    v.thirst = Math.max(SURVIVAL_CONFIG.respawnThirst, v.thirst);
    v.oxygen = v.maxOxygen;
  }

  /**
   * Explicit first-run tutorial state machine. Only authoritative game events may advance it;
   * steps are never assigned ad-hoc from other modules, and late/duplicate events are ignored.
   */
  private advanceTutorial(room: RoomRuntime, event: TutorialEvent): string[] {
    const t = room.save.shelter.tutorial;
    const notices: string[] = [];
    if (!t || t.completed || t.hidden) return notices;
    switch (event.type) {
      case 'RAID_STARTED':
        if (t.step === 'AWAIT_LAUNCH') t.step = 'AWAIT_FIRST_SALVAGE';
        break;
      case 'SALVAGE_STORED':
        if (t.step === 'AWAIT_FIRST_SALVAGE' && event.qty > 0) {
          t.step = 'AWAIT_RETURN';
          notices.push('第一份物资已收进背包：回到绿色回归点，在船上按 R 或点击返航按钮直接撤离。');
        }
        break;
      case 'EXTRACTION_COMPLETED':
        if (t.step === 'AWAIT_RETURN' && event.extractedQty > 0) {
          t.step = 'AWAIT_PURIFIER';
          notices.push('材料已真实入库：打开「扩建/建造」，用 浮木板×2 + 聚酯瓶捆×3 建造集露净水器。');
        }
        break;
      case 'BUILDING_PLACED':
        if (t.step === 'AWAIT_PURIFIER' && event.kind === 'water_purifier') {
          t.step = 'AWAIT_FIRST_WATER';
          notices.push('集露净水器已就位：按住「启动」0.8 秒让它开始运行。');
        }
        break;
      case 'ITEM_COLLECTED_FROM_BUILDING':
        if (
          t.step === 'AWAIT_FIRST_WATER' &&
          event.buildingKind === 'water_purifier' &&
          event.itemId === 'water_pouch' &&
          event.qty > 0
        ) {
          t.step = 'COMPLETE';
          t.completed = true;
          notices.push('净水器已开始改变庇护所：淡水 +1');
        }
        break;
      default:
        break;
    }
    return notices;
  }

  private sendRoomNotice(
    room: RoomRuntime,
    level: 'info' | 'warn' | 'danger' | 'success',
    text: string
  ): void {
    for (const pid of room.memberIds) {
      const s = this.sessionsByPlayerId.get(pid);
      if (s?.online) this.sendNotice(pid, level, text);
    }
  }

  /** Shared XP award: every level-up and every newly unlocked camp tier is announced. */
  private awardRoomXp(room: RoomRuntime, amount: number): void {
    if (amount <= 0) return;
    const beforeCamp = room.save.shelter.progression.campLevel;
    const result = awardShelterXp(room.save.shelter, amount);
    if (result.levelsGained <= 0) return;
    this.sendRoomNotice(room, 'success', `⭐ 船长升级到 Lv.${result.levelAfter}！新建筑与功能可能已解锁。`);
    if (
      result.levelAfter >= beforeCamp * 10 &&
      result.levelBefore < beforeCamp * 10 &&
      beforeCamp < 5
    ) {
      this.sendRoomNotice(
        room,
        'info',
        `🏕 已达到 Lv.${beforeCamp * 10}：大本营升级资格解锁，可在顶部等级栏升级大本营。`
      );
    }
    this.persistRoom(room);
  }

  /** First purifier water collected: unlock the real Hook Lv.2 service (once per room). */
  private unlockFirstWaterMilestone(room: RoomRuntime, qty: number): void {
    for (const pid of room.memberIds) {
      const s = this.sessionsByPlayerId.get(pid);
      if (s) s.profile.unlockedHookLv2 = true;
    }
    this.sendRoomNotice(
      room,
      'success',
      `净水器已产出并收取 ${qty} 份淡水：整备工坊的「钩爪 Lv.2」入口已真实解锁。`
    );
    if (!room.save.shelter.tutorial.seenRadio) {
      room.save.shelter.tutorial.seenRadio = true;
      this.sendRoomNotice(
        room,
        'info',
        '机修岑姐：「淡水稳定供上了？那我把钩爪 Lv.2 的整备台权限给你打开——别把绳子拉断。」'
      );
    }
  }

  /** Returns the bound player id, or null when the HELLO was refused (the refusal is replied). */
  private handleHello(
    msg: Extract<ClientMessage, { type: 'HELLO' }>,
    onBindPlayer: ((playerId: string) => void) | undefined,
    reply: DirectReply
  ): string | null {
    const token = msg.authToken;
    let playerId = this.tokenToPlayerId.get(token);
    const refuse = (code: string, text: string): null => {
      reply({ type: 'ERROR_NOTICE', protocolVersion: PROTOCOL_VERSION, code, text });
      return null;
    };
    const busy = (): null =>
      refuse('SERVER_BUSY', '服务器正忙，暂时不能新开房间，请稍后再试或加入已有房间');

    let room: RoomRuntime | null = null;
    if (msg.createRoom || !msg.roomCode) {
      // If reconnecting with existing token and no explicit roomCode requested, restore previous room unless createRoom is forced
      const prevSession = playerId ? this.sessionsByPlayerId.get(playerId) : undefined;
      if (!msg.createRoom && prevSession) {
        room = this.getOrLoadRoom(prevSession.roomCode);
      }
      if (!room) {
        if (!this.canCreateRoom()) return busy();
        room = this.createUniqueRoom(msg.createRoom ? undefined : msg.roomCode);
      }
    } else {
      room = this.getOrLoadRoom(msg.roomCode);
      if (!room) {
        if (!this.createMissingRooms) {
          return refuse(
            'ROOM_NOT_FOUND',
            `房间 ${msg.roomCode} 不存在：请核对房间码，或点「创建房间」新开一间`
          );
        }
        if (!this.canCreateRoom()) return busy();
        room = this.createUniqueRoom(msg.roomCode);
      }
    }

    // Somebody is joining: a pending idle eviction must not unload the room under them.
    room.evicting = false;
    room.lastActiveAtMs = this.nowMsFn();

    // Enforce co-op limit (max 4 players per shelter)
    const isAlreadyInRoom =
      Boolean(room.save.profiles[token]) ||
      (playerId ? room.memberIds.has(playerId) : false);
    if (!isAlreadyInRoom && Object.keys(room.save.profiles).length >= MULTIPLAYER_CONFIG.maxPlayersPerShelter) {
      // Replied on the connection itself: the old code addressed an unbound temporary id,
      // so a refused WebSocket client never saw why nothing happened.
      return refuse(
        'ROOM_FULL',
        `房间 ${room.roomCode} 已满（最多 ${MULTIPLAYER_CONFIG.maxPlayersPerShelter} 人共建庇护所）`
      );
    }

    // Move out of previous room if joining a new room code
    if (playerId) {
      const old = this.sessionsByPlayerId.get(playerId);
      if (old && old.roomCode !== room.roomCode) {
        this.abandonRaidOnExit(old, '切换房间退出了海域');
        const oldRoom = this.rooms.get(old.roomCode);
        oldRoom?.memberIds.delete(playerId);
        // Player ids are per room profile, so the session made below may carry another id. Left in
        // the map, the old one would stay online forever and get a snapshot built every tick.
        this.sessionsByPlayerId.delete(playerId);
      }
    }

    let profile = room.save.profiles[token];
    if (!profile) {
      playerId = playerId ?? `p_${Object.keys(room.save.profiles).length + 1}_${room.roomCode}`;
      profile = createDefaultPlayerProfile(playerId, token, msg.playerName, msg.avatar);
      room.save.profiles[token] = profile;
    } else {
      playerId = profile.playerId;
      profile.name = msg.playerName || profile.name;
      profile.avatar = msg.avatar;
    }
    this.tokenToPlayerId.set(token, playerId);
    const campDurability = maxDurabilityForCamp(room.save.shelter.progression.campLevel);
    if (profile.gear.maxDurability !== campDurability) {
      const oldMax = profile.gear.maxDurability;
      profile.gear.maxDurability = campDurability;
      profile.gear.durability = Math.min(
        campDurability,
        profile.gear.durability + Math.max(0, campDurability - oldMax)
      );
    }

    const prevSession = this.sessionsByPlayerId.get(playerId);
    const activeRaid =
      prevSession?.roomCode === room.roomCode &&
      prevSession?.activeRaidId &&
      this.raids.has(prevSession.activeRaidId)
        ? prevSession.activeRaidId
        : null;

    const initShelterPos = clampToNearestShelterDeckPos(
      room.save.shelter,
      prevSession?.shelterPos?.x ?? 0,
      prevSession?.shelterPos?.z ?? 2.0
    );

    const session: ConnectedPlayerSession = {
      playerId,
      authToken: token,
      name: profile.name,
      avatar: profile.avatar,
      roomCode: room.roomCode,
      teamId: room.roomCode,
      online: true,
      mode: activeRaid ? 'SEA_RAID' : 'SHELTER',
      activeRaidId: activeRaid,
      sleepingInCamp: false,
      shelterPos: {
        x: initShelterPos.x,
        z: initShelterPos.z,
        vx: 0,
        vz: 0,
        facingAngle: prevSession?.shelterPos?.facingAngle ?? 0
      },
      lastInput: { seq: 0, moveX: 0, moveZ: 0, diveDelta: 0, sprint: false, extractHold: false },
      lastAckSeq: 0,
      lastActionMs: this.nowMsFn(),
      nextStrikeAtMs: prevSession?.nextStrikeAtMs ?? 0,
      lastBackpackQty: profile.inventory.backpack.reduce((n, st) => n + st.qty, 0),
      profile
    };

    this.sessionsByPlayerId.set(playerId, session);
    room.memberIds.add(playerId);
    this.persistRoom(room);
    onBindPlayer?.(playerId);

    this.send(playerId, {
      type: 'WELCOME',
      protocolVersion: PROTOCOL_VERSION,
      playerId,
      teamId: session.teamId,
      roomCode: room.roomCode,
      authToken: token
    });
    this.sendSnapshotToPlayer(session);
    return playerId;
  }

  private handleAuthorizedMessage(session: ConnectedPlayerSession, msg: ClientMessage): void {
    const room = this.rooms.get(session.roomCode);
    if (!room) return;
    // Anything but the two keepalive messages may change the room save. Dropping the cached
    // shelter wire makes the snapshot sent right after the action carry the change.
    if (msg.type !== 'PING' && msg.type !== 'INPUT_FRAME') {
      room.dirty = true;
      room.shelterJsonTick = undefined;
    }

    switch (msg.type) {
      case 'PING': {
        this.send(session.playerId, {
          type: 'PONG',
          protocolVersion: PROTOCOL_VERSION,
          clientTimeMs: msg.clientTimeMs,
          serverTimeMs: this.nowMsFn()
        });
        return;
      }
      case 'QUICK_CHAT': {
        const nowMs = this.nowMsFn();
        const prev = session.quickChat;
        if (prev && nowMs - prev.atMs < QUICK_CHAT_COOLDOWN_MS) return;
        if (!QUICK_CHAT_BY_ID.has(msg.phraseId)) return;
        session.quickChat = { phraseId: msg.phraseId, seq: (prev?.seq ?? 0) + 1, atMs: nowMs };
        this.broadcastRoomSnapshot(room);
        return;
      }
      case 'INPUT_FRAME': {
        if (msg.input.seq >= session.lastAckSeq) {
          session.lastInput = msg.input;
          session.lastAckSeq = msg.input.seq;
        }
        return;
      }
      case 'FIRE_HOOK': {
        if (session.mode !== 'SEA_RAID' || !session.activeRaidId) return;
        const container = this.raids.get(session.activeRaidId);
        const p = container?.runtime.snapshot.players.find((x) => x.playerId === session.playerId);
        if (container && p) {
          // Point-targeted salvage: the clicked sea point becomes the centre of a small circle.
          const res = firePlayerHook(container.runtime, p, msg.aimX, msg.aimZ, msg.aimY, { defer: true });
          for (const n of res.notices) {
            this.sendNotice(n.playerId ?? session.playerId, n.level, n.text);
          }
        }
        return;
      }
      case 'FIRE_WEAPON': {
        if (session.mode !== 'SEA_RAID' || !session.activeRaidId) return;
        const container = this.raids.get(session.activeRaidId);
        const p = container?.runtime.snapshot.players.find((x) => x.playerId === session.playerId);
        if (container && p) {
          if (firePlayerWeapon(container.runtime, p, msg.aimX, msg.aimY, msg.aimZ)) {
            container.recentShotTimes.set(
              container.runtime.snapshot.projectiles[container.runtime.snapshot.projectiles.length - 1].uid,
              msg.clientShotTimeMs
            );
          }
        }
        return;
      }
      case 'PICKUP_NEARBY': {
        if (session.mode !== 'SEA_RAID' || !session.activeRaidId) return;
        const container = this.raids.get(session.activeRaidId);
        const p = container?.runtime.snapshot.players.find((x) => x.playerId === session.playerId);
        if (container && p) {
          const res = pickupNearbyInRaid(container.runtime, p, msg.targetUid);
          if (!res.ok && res.reason) {
            this.sendNotice(session.playerId, 'warn', res.reason);
          }
        }
        return;
      }
      case 'USE_CONSUMABLE': {
        // While at sea the simulation avatar owns the vitals/inventory; the profile must keep
        // pointing at exactly those objects or the HUD would read stale values and consumables
        // would re-apply an old HP/oxygen snapshot (free heal exploit).
        const raidPlayer =
          session.mode === 'SEA_RAID' && session.activeRaidId
            ? this.raids
                .get(session.activeRaidId)
                ?.runtime.snapshot.players.find((p) => p.playerId === session.playerId)
            : undefined;
        const res = useConsumableItem({
          inv: raidPlayer ? raidPlayer.inventory : session.profile.inventory,
          storage: room.save.shelter.storage,
          vitals: raidPlayer ? raidPlayer.vitals : session.profile.vitals,
          itemId: msg.itemId,
          fromStorage: Boolean(msg.fromStorage),
          inRaid: session.mode === 'SEA_RAID'
        });
        if (res.ok && raidPlayer) {
          session.profile.vitals = raidPlayer.vitals;
          session.profile.inventory = raidPlayer.inventory;
        }
        if (!res.ok && res.reason) {
          this.sendNotice(session.playerId, 'warn', res.reason);
        }
        this.sendSnapshotToPlayer(session);
        return;
      }
      case 'MOVE_ITEM': {
        const cap = calcShelterStorageCapacity(room.save.shelter);
        const raidPlayer =
          session.mode === 'SEA_RAID' && session.activeRaidId
            ? this.raids
                .get(session.activeRaidId)
                ?.runtime.snapshot.players.find((x) => x.playerId === session.playerId)
            : undefined;
        const res = moveItemBetweenContainers({
          inv: raidPlayer ? raidPlayer.inventory : session.profile.inventory,
          gear: session.profile.gear,
          storage: room.save.shelter.storage,
          maxStorageSlots: cap,
          inRaid: session.mode === 'SEA_RAID',
          from: msg.from,
          to: msg.to,
          itemId: msg.itemId,
          qty: msg.qty
        });
        if (!res.ok && res.reason) {
          this.sendNotice(session.playerId, 'warn', res.reason);
        } else if (raidPlayer) {
          session.profile.inventory = raidPlayer.inventory;
          session.lastBackpackQty = raidPlayer.inventory.backpack.reduce((n, st) => n + st.qty, 0);
        }
        this.sendSnapshotToPlayer(session);
        return;
      }
      case 'BUILD_ACTION': {
        if (session.mode !== 'SHELTER') {
          this.sendNotice(session.playerId, 'warn', '必须在庇护所中才能建造或收取');
          return;
        }
        const sh = room.save.shelter;
        let resultMsg = '';
        let ok = true;
        if (msg.action === 'EXPAND_TILE') {
          const r = expandRaftTile(sh, msg.gx, msg.gz);
          ok = r.ok;
          resultMsg = r.ok ? '扩建木筏甲板成功' : (r.reason ?? '扩建失败');
        } else if (msg.action === 'REINFORCE_TILE') {
          const r = reinforceRaftTile(sh, msg.gx, msg.gz);
          ok = r.ok;
          resultMsg = r.ok ? '加固甲板成功' : (r.reason ?? '加固失败');
        } else if (msg.action === 'REPAIR_TILE') {
          const r = repairRaftTile(sh, msg.gx, msg.gz);
          ok = r.ok;
          resultMsg = r.ok ? '修补木筏成功' : (r.reason ?? '修补失败');
        } else if (msg.action === 'REPAIR_ALL') {
          // One message instead of one packet per damaged tile/wall: a big base can need dozens
          // of repairs, which would trip the per-connection flood guard.
          const r = repairAllShelter(sh);
          ok = r.ok;
          const spent = r.cost.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join('、');
          const parts: string[] = [];
          if (r.repairedTiles > 0) parts.push(`甲板 ${r.repairedTiles} 块`);
          if (r.repairedWalls > 0) parts.push(`围墙 ${r.repairedWalls} 段`);
          resultMsg = r.ok
            ? `🔧 已修补${parts.join('、')}${spent ? `（消耗 ${spent}）` : ''}${
                r.skipped > 0 ? `；材料不足，剩余 ${r.skipped} 处未修` : ''
              }`
            : (r.reason ?? '一键修复失败');
        } else if (msg.action === 'PLACE' && msg.kind) {
          const playerPoints: Array<{ x: number; z: number }> = [];
          for (const pid of room.memberIds) {
            const ms = this.sessionsByPlayerId.get(pid);
            if (ms && ms.online && ms.mode === 'SHELTER') {
              playerPoints.push({ x: ms.shelterPos.x, z: ms.shelterPos.z });
            }
          }
          const r = isBuildingUnlocked(msg.kind, sh.progression)
            ? startBuildingConstruction(sh, msg.kind, msg.gx, msg.gz, msg.builderUid ?? null, {
                lampVariety: msg.lampVariety
              })
            : { ok: false, reason: `尚未解锁：${buildingUnlockText(msg.kind)}` };
          ok = r.ok;
          resultMsg = r.ok
            ? msg.builderUid
              ? '俘虏已开始建造，完成前不能做其他工作'
              : '设施正在建造，基础建筑很快完成'
            : (r.reason ?? '建造失败');
          if (r.ok) {
            for (const pid of room.memberIds) {
              const ms = this.sessionsByPlayerId.get(pid);
              if (ms && ms.mode === 'SHELTER') {
                const clamped = clampToNearestShelterDeckPos(sh, ms.shelterPos.x, ms.shelterPos.z);
                ms.shelterPos.x = clamped.x;
                ms.shelterPos.z = clamped.z;
              }
            }
            for (const text of this.advanceTutorial(room, {
              type: 'BUILDING_PLACED',
              kind: msg.kind
            })) {
              this.sendRoomNotice(room, 'success', text);
            }
          }
        } else if (msg.action === 'RELOCATE' && msg.uid) {
          const playerPoints: Array<{ x: number; z: number }> = [];
          for (const pid of room.memberIds) {
            const ms = this.sessionsByPlayerId.get(pid);
            if (ms && ms.online && ms.mode === 'SHELTER') {
              playerPoints.push({ x: ms.shelterPos.x, z: ms.shelterPos.z });
            }
          }
          const r = relocateBuilding(sh, msg.uid, msg.gx, msg.gz, playerPoints);
          ok = r.ok;
          resultMsg = r.ok
            ? `🚚 已免费搬迁 ${BUILDINGS[r.building!.kind].name} 至新甲板位`
            : (r.reason ?? '搬迁失败');
          if (r.ok) {
            for (const pid of room.memberIds) {
              const ms = this.sessionsByPlayerId.get(pid);
              if (ms && ms.mode === 'SHELTER') {
                const clamped = clampToNearestShelterDeckPos(sh, ms.shelterPos.x, ms.shelterPos.z);
                ms.shelterPos.x = clamped.x;
                ms.shelterPos.z = clamped.z;
              }
            }
          }
        } else if (msg.action === 'PLACE_BARRICADE') {
          const r = placeBarricade(sh, msg.gx, msg.gz, msg.side ?? 'N');
          ok = r.ok;
          resultMsg = r.ok ? '防护墙已挂载到甲板边缘' : (r.reason ?? '防护墙建造失败');
        } else if (msg.action === 'PLACE_WALL') {
          const kind = msg.wallKind;
          if (!kind || !isWallKind(kind)) {
            ok = false;
            resultMsg = '未知围墙类型';
          } else {
            const playerPoints: Array<{ x: number; z: number }> = [];
            for (const pid of room.memberIds) {
              const ms = this.sessionsByPlayerId.get(pid);
              if (ms && ms.online && ms.mode === 'SHELTER') {
                playerPoints.push({ x: ms.shelterPos.x, z: ms.shelterPos.z });
              }
            }
            // Clients normally send the facing side they picked; fall back to the first valid rim.
            const validSides = wallPlacementSides(sh, kind, msg.gx, msg.gz);
            const side =
              msg.side && validSides.includes(msg.side) ? msg.side : validSides[0] ?? 'S';
            const r = placeWall(sh, kind, msg.gx, msg.gz, side, { avoidPoints: playerPoints });
            ok = r.ok;
            resultMsg = r.ok
              ? `${WALL_DEFS[kind].name} 已部署（Lv1 · 耐久 ${r.wall?.maxHp ?? 0}）`
              : (r.reason ?? '围墙建造失败');
            if (r.ok) {
              for (const pid of room.memberIds) {
                const ms = this.sessionsByPlayerId.get(pid);
                if (ms && ms.online && ms.mode === 'SHELTER') {
                  const clamped = clampToNearestShelterDeckPos(sh, ms.shelterPos.x, ms.shelterPos.z);
                  ms.shelterPos.x = clamped.x;
                  ms.shelterPos.z = clamped.z;
                }
              }
            }
          }
        } else if (msg.action === 'UPGRADE_WALL' && msg.uid) {
          const r = upgradeWall(sh, msg.uid);
          ok = r.ok;
          resultMsg = r.ok
            ? `围墙升至 Lv${r.wall?.level} · 耐久 ${r.wall?.maxHp}`
            : (r.reason ?? '围墙升级失败');
          if (r.ok) {
            for (const pid of room.memberIds) {
              const ms = this.sessionsByPlayerId.get(pid);
              if (ms && ms.online && ms.mode === 'SHELTER') {
                const clamped = clampToNearestShelterDeckPos(sh, ms.shelterPos.x, ms.shelterPos.z);
                ms.shelterPos.x = clamped.x;
                ms.shelterPos.z = clamped.z;
              }
            }
          }
        } else if (msg.action === 'UPGRADE_WALLS_BATCH') {
          const kind = msg.wallKind;
          const fromLevel = msg.fromLevel ?? 1;
          if (!kind || !isWallKind(kind)) {
            ok = false;
            resultMsg = '未知围墙类型';
          } else {
            // One message for a whole wall line: dozens of single UPGRADE_WALL packets would trip
            // the per-connection flood guard on a big base.
            const r = upgradeWallsBatch(sh, kind, fromLevel);
            ok = r.ok;
            const spent = r.cost.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join('、');
            resultMsg = r.ok
              ? `🧱 ${WALL_DEFS[kind].name} ${r.upgraded} 段升到 Lv${fromLevel + 1}${spent ? `（消耗 ${spent}）` : ''}${
                  r.skipped > 0 ? `；材料不足，剩余 ${r.skipped} 段未升级` : ''
                }`
              : (r.reason ?? '批量升级失败');
          }
        } else if (msg.action === 'REINFORCE_TILES_BATCH') {
          const fromTier = msg.fromLevel ?? 1;
          const r = reinforceTilesBatch(sh, fromTier);
          ok = r.ok;
          const spent = r.cost.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join('、');
          resultMsg = r.ok
            ? `🪵 ${r.upgraded} 块甲板加固到 Lv${fromTier + 1}${spent ? `（消耗 ${spent}）` : ''}${
                r.skipped > 0 ? `；材料不足，剩余 ${r.skipped} 块未加固` : ''
              }`
            : (r.reason ?? '批量加固失败');
        } else if (msg.action === 'REPAIR_WALL' && msg.uid) {
          const r = repairWall(sh, msg.uid);
          ok = r.ok;
          resultMsg = r.ok ? '围墙已修补至满耐久' : (r.reason ?? '围墙修补失败');
        } else if (msg.action === 'DEMOLISH_WALL' && msg.uid) {
          const r = demolishWall(sh, msg.uid);
          ok = r.ok;
          resultMsg = r.ok ? '已拆除围墙并返还 90% 材料' : (r.reason ?? '围墙拆除失败');
        } else if (msg.action === 'TOGGLE_OVERLOAD') {
          const r = toggleOverload(sh);
          ok = r.ok;
          resultMsg = r.ok
            ? sh.power?.overload
              ? '⚡ 电网已拉闸超载 150%：火力提升，但设备会起火'
              : '已恢复 100% 正常电网'
            : (r.reason ?? '无法切换超载');
        } else if (msg.action === 'EXTINGUISH_FIRE' && msg.uid) {
          const r = extinguishFire(sh, msg.uid);
          ok = r.ok;
          resultMsg = r.ok ? '抢修成功：火已扑灭' : (r.reason ?? '扑火失败');
        } else if (msg.action === 'START_MACHINE' && msg.uid) {
          const r = startBuilding(sh, msg.uid);
          ok = r.ok;
          resultMsg = r.ok ? '设施已启动' : (r.reason ?? '启动失败');
        } else if (msg.action === 'STOP_MACHINE' && msg.uid) {
          const r = stopBuilding(sh, msg.uid);
          ok = r.ok;
          resultMsg = r.ok ? '设施已停止' : (r.reason ?? '停止失败');
        } else if (msg.action === 'UPGRADE' && msg.uid) {
          const target = sh.buildings.find((b) => b.uid === msg.uid);
          const finished = Boolean(target) && !nextBuildingLevel(target!.kind, target!.level);
          const nextLevel = target ? Math.min(3, target.level + 1) : 2;
          const upgradeAllowed =
            Boolean(target) &&
            !finished &&
            canUpgradeBuildingLevel(sh.progression, nextLevel as 2 | 3);
          const r = upgradeAllowed
            ? upgradeBuilding(sh, msg.uid)
            : {
                ok: false,
                reason:
                  finished
                    ? '设施已满级'
                    : `升级条件未满足：需要 ${buildingUpgradeRequirementText(nextLevel as 2 | 3)}`
              };
          ok = r.ok;
          resultMsg = r.ok ? '设施升级成功' : (r.reason ?? '升级失败');
          if (r.ok) {
            // The upgraded model may have a bigger footprint; push anyone standing in it out.
            for (const pid of room.memberIds) {
              const ms = this.sessionsByPlayerId.get(pid);
              if (ms && ms.online && ms.mode === 'SHELTER') {
                const clamped = clampToNearestShelterDeckPos(sh, ms.shelterPos.x, ms.shelterPos.z);
                ms.shelterPos.x = clamped.x;
                ms.shelterPos.z = clamped.z;
              }
            }
          }
        } else if (msg.action === 'SET_LAMP' && msg.uid) {
          const r = setLampVariety(sh, msg.uid, msg.lampVariety);
          ok = r.ok;
          resultMsg = r.ok
            ? `水母灯已换成${LAMP_LABELS[r.building!.lampVariety!].name}`
            : (r.reason ?? '更换失败');
        } else if (msg.action === 'DEMOLISH' && msg.uid) {
          const r = demolishBuilding(sh, msg.uid);
          ok = r.ok;
          resultMsg = r.ok ? '已拆除并返还 90% 材料' : (r.reason ?? '拆除失败');
        } else if (msg.action === 'TOGGLE_LINK' && msg.uid && msg.targetUid) {
          const r = toggleFacilityLink(sh, msg.uid, msg.targetUid, msg.linkKind);
          ok = r.ok;
          resultMsg = r.ok
            ? r.action === 'connected'
              ? `${r.kind === 'power' ? '⚡ 已接通电线' : '💧 已接通水管'}`
              : `${r.kind === 'power' ? '⚡ 已断开电线' : '💧 已断开水管'}`
            : (r.reason ?? '连线失败');
        } else if (msg.action === 'SLEEP_CAMP') {
          const camp = sh.buildings.find(
            (b) => b.kind === 'camp_core' && b.hp > 0 && (b.constructionSec ?? 0) <= 0
          );
          if (!camp) {
            ok = false;
            resultMsg = '需先建成「大本营」才能进屋睡觉';
          } else {
            const center = buildingCenter(
              camp.gx,
              camp.gz,
              camp.kind,
              RAFT_GRID_CONFIG.tileSizeMeters
            );
            const dist = Math.hypot(
              session.shelterPos.x - center.x,
              session.shelterPos.z - center.z
            );
            if (dist > 6.2) {
              ok = false;
              resultMsg = '请走近大本营门口再进去休息';
            } else {
              session.sleepingInCamp = true;
              session.shelterPos.vx = 0;
              session.shelterPos.vz = 0;
              ok = true;
              resultMsg = '🛏 已进入大本营休息，体力与生命持续恢复中…';
            }
          }
        } else if (msg.action === 'WAKE_CAMP') {
          session.sleepingInCamp = false;
          ok = true;
          resultMsg = '☀ 已走出大本营';
        } else if (msg.action === 'SHELTER_STRIKE') {
          const strikeNowMs = this.nowMsFn();
          // Same rhythm as firing the weapon at sea. Early clicks are dropped without a notice.
          if (strikeNowMs < session.nextStrikeAtMs) return;
          const r = strikeShelterFish(
            sh,
            session.shelterPos.x,
            session.shelterPos.z,
            session.profile.gear.weaponLevel
          );
          ok = r.ok;
          if (r.ok) {
            session.nextStrikeAtMs =
              strikeNowMs + shelterStrikeCooldownMs(session.profile.gear.weaponLevel) - STRIKE_JITTER_MS;
          }
          if (r.ok && r.killed) {
            this.awardRoomXp(room, XP_REWARD.fishKill);
          }
          resultMsg = r.ok
            ? r.killed
              ? `🎯 击退敌鱼（造成 ${r.damage} 伤害，战利品已入库）`
              : `⚡ 命中敌鱼（造成 ${r.damage} 伤害）`
            : (r.reason ?? '附近没有可攻击目标');
        } else if (msg.action === 'UPGRADE_CAMP') {
          const r = sh.buildings.some((b) => b.kind === 'camp_core')
            ? campUpgrade(sh)
            : { ok: false, reason: '请先在甲板上建造「浮动大本营」，再升级大本营等级' };
          ok = r.ok;
          resultMsg = r.ok
            ? `🏕 大本营升到 Lv.${(r as { newCampLevel?: number }).newCampLevel}！建筑生产与人口上限获得加持，工具耐久提升，敌人也变强了`
            : (r.reason ?? '大本营升级失败');
          if (r.ok) {
            const newCamp = (r as { newCampLevel?: number }).newCampLevel ?? sh.progression.campLevel;
            const campBuilding = sh.buildings.find((b) => b.kind === 'camp_core');
            if (campBuilding) {
              campBuilding.level = Math.min(3, Math.max(1, newCamp)) as 1 | 2 | 3;
              const campSpec = BUILDINGS.camp_core.levels[campBuilding.level];
              campBuilding.maxHp = campSpec.maxHp;
              campBuilding.hp = campSpec.maxHp;
            }
            const maxDurability = maxDurabilityForCamp(newCamp);
            for (const pid of room.memberIds) {
              const s = this.sessionsByPlayerId.get(pid);
              if (!s) continue;
              const oldMax = s.profile.gear.maxDurability;
              s.profile.gear.maxDurability = maxDurability;
              s.profile.gear.durability = Math.min(
                maxDurability,
                s.profile.gear.durability + Math.max(0, maxDurability - oldMax)
              );
            }
          }
        } else if (msg.action === 'COLLECT_ALL') {
          const picks = collectShelterProductionDetailed(sh);
          ok = picks.length > 0;
          const fishNames = [
            ...new Set(
              picks
                .map((p) => p.fishSpecies)
                .filter((id): id is NonNullable<typeof id> => Boolean(id))
                .map((id) => FISH_CATALOG[id]?.name)
                .filter(Boolean)
            )
          ];
          resultMsg = ok
            ? fishNames.length > 0
              ? `收鱼：${fishNames.join('、')}！其余设施产出已入库`
              : '已将所有设施产出收入仓库'
            : '暂无可收取的产出';
          if (ok) {
            let harvestXp = 0;
            for (const pick of picks) {
              harvestXp += pick.qty * XP_REWARD.harvestPerItem;
              if (pick.fishSpecies) harvestXp += 2;
              for (const text of this.advanceTutorial(room, {
                type: 'ITEM_COLLECTED_FROM_BUILDING',
                buildingKind: pick.buildingKind,
                itemId: pick.itemId,
                qty: pick.qty
              })) {
                this.sendRoomNotice(room, 'success', text);
              }
              if (pick.buildingKind === 'water_purifier' && pick.itemId === 'water_pouch') {
                this.unlockFirstWaterMilestone(room, pick.qty);
              }
            }
            this.awardRoomXp(room, harvestXp);
          }
        }
        this.sendNotice(session.playerId, ok ? 'success' : 'warn', resultMsg);
        this.persistRoom(room);
        this.broadcastRoomSnapshot(room);
        return;
      }
      case 'CAPTIVE_ACTION': {
        if (session.mode !== 'SHELTER') {
          this.sendNotice(session.playerId, 'warn', '必须先回到庇护所才能管理俘虏');
          return;
        }
        const sh = room.save.shelter;
        let ok = true;
        let resultMsg = '';
        // The protocol validator guarantees a uid for every action except the FEED_ALL batch.
        const captiveUid = msg.captiveUid ?? '';
        if (msg.action === 'FEED_ALL') {
          const r = feedAllCaptives(sh);
          ok = r.ok;
          const spent = r.cost.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join('、');
          resultMsg = r.ok
            ? `🐟 已投喂 ${r.fed} 名俘虏${spent ? `（消耗 ${spent}）` : ''}${
                r.skipped > 0 ? `；食物不足，剩余 ${r.skipped} 人未喂` : ''
              }`
            : (r.reason ?? '一键投喂失败');
        } else if (msg.action === 'SOOTHE_ALL') {
          const r = sootheCaptives(sh);
          ok = r.ok;
          resultMsg = r.ok
            ? `📢 喊话安抚：${r.soothed} 名俘虏士气回升，${r.cooldownSec} 秒后可再喊`
            : (r.reason ?? '喊话安抚失败');
        } else if (msg.action === 'FEED') {
          const r = feedCaptive(sh, captiveUid);
          ok = r.ok;
          resultMsg = r.ok
            ? `已投喂 ${r.foodId ? ITEMS[r.foodId].name : '食物'}：俘虏士气 +35、饥饿 -45`
            : (r.reason ?? '投喂失败');
        } else if (msg.action === 'TREAT') {
          const r = treatCaptive(sh, captiveUid);
          ok = r.ok;
          resultMsg = r.ok ? `已治疗${r.disease ?? ''}，消耗医疗凝胶×1` : (r.reason ?? '治疗失败');
        } else if (msg.action === 'ABANDON') {
          const r = abandonCaptive(sh, captiveUid);
          ok = r.ok;
          resultMsg = r.ok ? '已将俘虏放逐下海' : (r.reason ?? '放逐失败');
        } else if (msg.action === 'ASSIGN_SALVAGE') {
          const r = assignCaptiveToSalvage(sh, captiveUid);
          ok = r.ok;
          resultMsg = r.ok ? '俘虏已下海打捞，产物会自动入库' : (r.reason ?? '安排打捞失败');
        } else if (msg.action === 'ASSIGN_AUTO_HARVEST') {
          const r = assignCaptiveToAutoHarvest(sh, captiveUid);
          ok = r.ok;
          resultMsg = r.ok ? '📦 俘虏开始自动巡收设施产出入库' : (r.reason ?? '安排巡收失败');
        } else if (msg.action === 'ASSIGN_MAINTENANCE') {
          const r = assignCaptiveToMaintenance(sh, captiveUid);
          ok = r.ok;
          resultMsg = r.ok ? '🔧 俘虏担任损管维修员，将自动灭火与修补甲板/围墙' : (r.reason ?? '安排损管失败');
        } else if (msg.action === 'ASSIGN') {
          if (!msg.buildingUid) {
            ok = false;
            resultMsg = '请选择要安排工作的设施';
          } else {
            const r = assignCaptive(sh, captiveUid, msg.buildingUid);
            ok = r.ok;
            resultMsg = r.ok
              ? `俘虏已上工：${
                  r.workKind === 'pedal_generator'
                    ? '蹬脚踏发电机'
                    : r.workKind === 'turret_gunner'
                      ? '驻守防御炮台（射速/伤害提升并优先拦截威胁鱼）'
                      : '手摇海水过滤器'
                }`
              : (r.reason ?? '安排工作失败');
          }
        } else if (msg.action === 'SET_AUTO_DISPATCH') {
          const r = setAutoDispatch(sh, msg.enabled !== false);
          ok = r.ok;
          resultMsg = r.enabled
            ? '🤖 自动派工已开启：空闲俘虏会自己下海打捞'
            : '🤖 自动派工已关闭：空闲俘虏回宿舍休息';
        } else if (msg.action === 'RELEASE_STANDBY') {
          const r = releaseCaptiveStandby(sh, captiveUid);
          ok = r.ok;
          resultMsg = r.ok ? '已解除待命，俘虏会重新找活干' : (r.reason ?? '解除待命失败');
        } else {
          const r = unassignCaptive(sh, captiveUid);
          ok = r.ok;
          resultMsg = r.ok ? '俘虏已解除劳作，回到甲板待命' : (r.reason ?? '解除劳作失败');
        }
        this.sendNotice(session.playerId, ok ? 'success' : 'warn', resultMsg);
        this.persistRoom(room);
        this.broadcastRoomSnapshot(room);
        return;
      }
      case 'DEFENSE_ACTION': {
        if (session.mode !== 'SHELTER') {
          this.sendNotice(session.playerId, 'warn', '必须在庇护所中才能指挥基地防御');
          return;
        }
        if (msg.action === 'START_WAVE') {
          const res = startShelterDefenseWaveNow(room.save.shelter);
          if (!res.ok) this.sendNotice(session.playerId, 'warn', res.reason ?? '暂时无法开始防御');
          this.sendSnapshotToPlayer(session);
        } else if (msg.action === 'SET_FOCUS' || msg.action === 'CLEAR_FOCUS') {
          const res = setShelterFocusFish(
            room.save.shelter,
            msg.action === 'SET_FOCUS' ? (msg.fishUid ?? null) : null
          );
          if (!res.ok) {
            this.sendNotice(session.playerId, 'warn', res.reason ?? '无法标记集火目标');
          } else if (msg.action === 'CLEAR_FOCUS') {
            this.sendNotice(session.playerId, 'info', '已取消集火标记');
          }
          this.sendSnapshotToPlayer(session);
        }
        return;
      }
      case 'NPC_ACTION': {
        if (session.mode !== 'SHELTER') {
          this.sendNotice(session.playerId, 'warn', '请先回到庇护所再和 NPC 交谈');
          return;
        }
        const questNpc = parseNpcQuestEventId(msg.eventId);
        if (questNpc) {
          if (msg.optionId !== 'claim') {
            this.sendNotice(session.playerId, 'warn', '没有这个选项');
            return;
          }
          const q = claimNpcQuestStep(room.save.shelter, questNpc);
          this.sendNotice(session.playerId, q.ok ? 'success' : 'warn', q.text);
          if (q.ok) {
            if (q.xp) this.awardRoomXp(room, q.xp);
            this.persistRoom(room);
            this.broadcastRoomSnapshot(room);
          }
          return;
        }
        const r = resolveNpcOption(
          room.save.shelter,
          msg.eventId,
          msg.optionId,
          session.profile.vitals
        );
        this.sendNotice(session.playerId, r.ok ? (r.success ? 'success' : 'warn') : 'warn', r.text);
        if (r.ok) {
          this.persistRoom(room);
          this.broadcastRoomSnapshot(room);
        }
        return;
      }
      case 'CRAFT_ACTION': {
        if (session.mode !== 'SHELTER') {
          this.sendNotice(session.playerId, 'warn', '请先回到庇护所整备台');
          return;
        }
        const sh = room.save.shelter;
        if (msg.action === 'CRAFT' && msg.recipeId) {
          const r = craftAtBench(sh, msg.recipeId);
          this.sendNotice(session.playerId, r.ok ? 'success' : 'warn', r.ok ? '合成成功并存入仓库' : (r.reason ?? '合成失败'));
        } else if (msg.action === 'UPGRADE_GEAR' && msg.recipeId) {
          const recipe = GEAR_UPGRADE_RECIPES.find(
            (it) => `${it.kind}:${it.targetLevel}` === msg.recipeId
          );
          const allowed =
            !recipe ||
            canUpgradeGear(
              sh.progression,
              recipe.kind as Parameters<typeof canUpgradeGear>[1],
              recipe.targetLevel
            );
          const r = allowed
            ? upgradeGearAtBench(sh, session.profile.gear, session.profile.vitals, msg.recipeId, {
                hookLv2Unlocked: Boolean(session.profile.unlockedHookLv2)
              })
            : {
                ok: false,
                reason: recipe
                  ? `升级条件未满足：需要 ${gearUnlockText(
                      recipe.kind as Parameters<typeof gearUnlockText>[0],
                      recipe.targetLevel
                    )}`
                  : '未知装备配方'
              };
          if (r.ok && recipe?.kind === 'boat') {
            session.profile.inventory.maxWeightKg =
              GEAR_CONFIG.backpackMaxWeightKg + boatTierConfig(session.profile.gear.boatLevel).loadBonusKg;
          }
          this.sendNotice(session.playerId, r.ok ? 'success' : 'warn', r.ok ? '装备升级成功！' : (r.reason ?? '升级失败'));
        } else if (msg.action === 'REPAIR_GEAR') {
          const r = repairGearAtBench(sh, session.profile.gear);
          this.sendNotice(session.playerId, r.ok ? 'success' : 'warn', r.ok ? '装备耐久已修复' : (r.reason ?? '修理失败'));
        } else if (msg.action === 'OPEN_CRATE') {
          const r = openSealedCrate(sh, session.profile.vitals);
          this.sendNotice(
            session.playerId,
            r.ok ? (r.kind === 'prank' ? 'warn' : 'success') : 'warn',
            describeCrateOpen(r)
          );
        }
        this.persistRoom(room);
        this.sendSnapshotToPlayer(session);
        return;
      }
      case 'RAID_ACTION': {
        if (msg.action === 'SKIP_TUTORIAL') {
          // Skipping only hides the first-run hints; it never grants items or unlocks.
          room.save.shelter.tutorial.hidden = true;
          this.broadcastRoomSnapshot(room);
          return;
        }
        if (msg.action === 'RESPAWN_SHELTER') {
          // Legacy client action sent from the raid-result modal. Leaving a live raid this way
          // is an abandon (death drop), never a free teleport that keeps the loot; while
          // already in the shelter it is a no-op, so it cannot be used as a free heal.
          if (session.mode === 'SEA_RAID' && session.activeRaidId) {
            this.abandonRaidOnExit(session, '主动撤回了庇护所');
            this.persistRoom(room);
            this.sendNotice(
              session.playerId,
              'warn',
              '已放弃本次出海：背包物资掉落在海面，安全箱物资保留'
            );
          }
          this.sendSnapshotToPlayer(session);
          return;
        }
        if (msg.action === 'JETTISON') {
          if (session.mode !== 'SEA_RAID' || !session.activeRaidId) {
            this.sendNotice(session.playerId, 'warn', '只有出海时才能甩货引鲨');
            return;
          }
          const container = this.raids.get(session.activeRaidId);
          const sim = container?.runtime.snapshot.players.find(
            (p) => p.playerId === session.playerId
          );
          if (!container || !sim) {
            this.sendNotice(session.playerId, 'warn', '当前海域状态异常，无法甩货');
            return;
          }
          const res = jettisonCargo(container.runtime, sim);
          const itemName = res.itemId ? ITEMS[res.itemId].name : '货物';
          this.sendNotice(
            session.playerId,
            res.ok ? 'success' : 'warn',
            res.ok
              ? res.sharksFed
                ? `甩出 ${itemName}！${res.sharksFed} 条鲨鱼被诱饵引开，船身减重并短暂加速。`
                : `甩出 ${itemName} 减重，船身获得 2 秒加速。`
              : (res.reason ?? '甩货失败')
          );
          this.sendSnapshotToPlayer(session);
          return;
        }
        if (msg.action === 'EMERGENCY_EVAC') {
          if (session.mode !== 'SEA_RAID' || !session.activeRaidId) {
            this.sendNotice(session.playerId, 'warn', '只有出海时才能紧急撤离');
            return;
          }
          const container = this.raids.get(session.activeRaidId);
          const sim = container?.runtime.snapshot.players.find(
            (p) => p.playerId === session.playerId
          );
          if (!container || !sim) {
            this.sendNotice(session.playerId, 'warn', '当前海域状态异常，无法撤离');
            return;
          }
          const res = requestEmergencyEvac(container.runtime, sim);
          if (!res.ok) {
            this.sendNotice(session.playerId, 'warn', res.reason ?? '无法紧急撤离');
          }
          return;
        }
        if (msg.action === 'TURBO_BOOST' || msg.action === 'SONAR_PULSE' || msg.action === 'SEND_PING') {
          if (session.mode !== 'SEA_RAID' || !session.activeRaidId) {
            this.sendNotice(session.playerId, 'warn', '只有出海时才能使用船艇技能或战术标点');
            return;
          }
          const container = this.raids.get(session.activeRaidId);
          const sim = container?.runtime.snapshot.players.find(
            (p) => p.playerId === session.playerId
          );
          if (!container || !sim) {
            this.sendNotice(session.playerId, 'warn', '当前海域状态异常');
            return;
          }
          if (msg.action === 'TURBO_BOOST') {
            const res = activateBoatTurboBoost(container.runtime, sim);
            this.sendNotice(
              session.playerId,
              res.ok ? 'success' : 'warn',
              res.ok ? '⚡ 船尾电鳗涡轮点火加速！' : (res.reason ?? '涡轮启动失败')
            );
          } else if (msg.action === 'SONAR_PULSE') {
            const res = activateBoatSonar(container.runtime, sim);
            this.sendNotice(
              session.playerId,
              res.ok ? 'success' : 'warn',
              res.ok
                ? `📡 声呐扫描完成：探测到 ${res.detectedCount} 处高价值目标或威胁！`
                : (res.reason ?? '声呐扫描失败')
            );
          } else {
            const ping = addRaidPing(container.runtime, sim, msg.pingKind ?? 'loot', msg.x, msg.z);
            this.sendRoomNotice(room, 'info', `📍 ${session.name} 标记了【${ping.label}】`);
          }
          this.sendSnapshotToPlayer(session);
          return;
        }
        if (msg.action === 'START_RAID') {
          this.startOrJoinRaidForTeam(room, session, msg.withBots !== false);
          return;
        }
      }
    }
  }

  /** Launches or joins a shared multi-team sea raid instance for the player (and optionally teammates). */
  private startOrJoinRaidForTeam(
    room: RoomRuntime,
    initiator: ConnectedPlayerSession,
    withBots: boolean
  ): void {
    if (initiator.mode === 'SEA_RAID' && initiator.activeRaidId && this.raids.has(initiator.activeRaidId)) {
      return;
    }
    initiator.sleepingInCamp = false;

    // Check if team already has an active raid running
    let container: RaidContainer | undefined;
    for (const pid of room.memberIds) {
      const m = this.sessionsByPlayerId.get(pid);
      if (m?.activeRaidId && this.raids.has(m.activeRaidId)) {
        container = this.raids.get(m.activeRaidId);
        break;
      }
    }

    // Otherwise check open multi-team raid with < 4 teams and < 12 players and elapsed < 120s
    if (!container) {
      for (const c of this.raids.values()) {
        const s = c.runtime.snapshot;
        if (
          c.runtime.elapsedSec < 120 &&
          s.beacons.length < 4 &&
          s.players.length < MULTIPLAYER_CONFIG.maxPlayersPerRaid &&
          !s.beacons.some((b) => b.teamId === room.roomCode)
        ) {
          // Only matchmake human rooms into existing human-only or compatible raids
          const idx = s.beacons.length;
          const angle = (idx / 4) * Math.PI * 2 + 0.35;
          const colors = ['#22c55e', '#38bdf8', '#f59e0b', '#a855f7'];
          s.beacons.push({
            teamId: room.roomCode,
            name: `${room.roomCode}小队回归点`,
            x: Math.round(Math.cos(angle) * SEA_MAP_CONFIG.beaconRingRadius),
            z: Math.round(Math.sin(angle) * SEA_MAP_CONFIG.beaconRingRadius),
            safeRadius: SEA_MAP_CONFIG.beaconSafeNoLootRadius,
            interactRadius: SEA_MAP_CONFIG.beaconInteractRadius,
            color: colors[idx % colors.length]
          });
          c.runtime.teamExtractionSpeedMult.set(
            room.roomCode,
            calcShelterRespawnBonus(room.save.shelter).extractionSpeedMult
          );
          container = c;
          break;
        }
      }
    }

    if (!container) {
      const raidId = `raid_${this.raidSeq++}`;
      const bonus = calcShelterRespawnBonus(room.save.shelter);
      const teaching = !room.save.shelter.tutorial.completed;
      const useBots = withBots && !teaching;
      const teamIds = [room.roomCode];
      const teamNames: Record<string, string> = { [room.roomCode]: room.roomCode };
      if (useBots) {
        teamIds.push('BOT_TEAM_A');
        teamIds.push('BOT_TEAM_B');
        teamNames['BOT_TEAM_A'] = '黑礁拾荒队';
        teamNames['BOT_TEAM_B'] = '银鸥漂流队';
      }
      const runtime = createSeaRaidRuntime({
        raidId,
        seed: this.nowMsFn() + this.raidSeq * 997,
        teamIds,
        teamNames,
        teamExtractionSpeedMult: { [room.roomCode]: bonus.extractionSpeedMult },
        teaching,
        enemyPowerMult: enemyPowerMultiplier(room.save.shelter)
      });
      this.awardRoomXp(room, XP_REWARD.explorationRaid);

      if (useBots) {
        for (const [bIdx, bTeam] of ['BOT_TEAM_A', 'BOT_TEAM_B'].entries()) {
          const botProfile = createDefaultPlayerProfile(
            `bot_${raidId}_${bIdx}`,
            `bot_${bIdx}`,
            bIdx === 0 ? '竞争海员·阿铁' : '竞争海员·海鸥',
            bIdx === 0 ? 'cyan_ranger' : 'lime_tinker'
          );
          const botSim: PlayerSimState = {
            playerId: botProfile.playerId,
            teamId: bTeam,
            name: botProfile.name,
            avatar: botProfile.avatar,
            isBot: true,
            alive: true,
            extracted: false,
            inWater: false,
            aboardBoat: true,
            boatX: 0,
            boatZ: 0,
            boatFacing: 0,
            boatHp: BOAT_CONFIG.maxHullHp,
            boatMaxHp: BOAT_CONFIG.maxHullHp,
            x: 0,
            y: 0,
            z: 0,
            vx: 0,
            vy: 0,
            vz: 0,
            facingAngle: 0,
            vitals: botProfile.vitals,
            gear: botProfile.gear,
            inventory: botProfile.inventory,
            hook: {
              active: false,
              returning: false,
              x: 0,
              y: 0,
              z: 0,
              targetX: 0,
              targetY: 0,
              targetZ: 0,
              speed: 0,
              dirX: 0,
              dirY: 0,
              dirZ: -1,
              dist: 0,
              latchedNodeUid: null
            },
            fireCooldownSec: 0,
            attackCooldownSec: 0,
            extractionProgressSec: 0,
            spawnProtectionSec: 3,
            lastDamagerId: null,
            lastDeathReason: null
          };
          spawnPlayerInRaid(runtime, botSim);
        }
      }

      container = {
        runtime,
        lagComp: new LagCompensationHistory(),
        recentShotTimes: new Map(),
        paidBounties: new Set()
      };
      this.raids.set(raidId, container);
    }

    // Spawn player into the raid
    if (
      room.save.shelter.buildings.some((b) => b.kind === 'wok_radar' && b.hp > 0)
    ) {
      container.runtime.snapshot.radarOwned = true;
    }
    initiator.mode = 'SEA_RAID';
    initiator.activeRaidId = container.runtime.snapshot.raidId;
    initiator.profile.vitals.hp = Math.max(40, initiator.profile.vitals.hp);
    initiator.profile.vitals.oxygen = initiator.profile.vitals.maxOxygen;

    const simPlayer: PlayerSimState = {
      playerId: initiator.playerId,
      teamId: room.roomCode,
      name: initiator.name,
      avatar: initiator.avatar,
      alive: true,
      extracted: false,
      inWater: false,
      aboardBoat: true,
      boatX: 0,
      boatZ: 0,
      boatFacing: 0,
      boatHp: BOAT_CONFIG.maxHullHp,
      boatMaxHp: BOAT_CONFIG.maxHullHp,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      facingAngle: 0,
      vitals: initiator.profile.vitals,
      gear: initiator.profile.gear,
      inventory: initiator.profile.inventory,
      hook: {
        active: false,
        returning: false,
        x: 0,
        y: 0,
        z: 0,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
        speed: 0,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
        dist: 0,
        latchedNodeUid: null
      },
      fireCooldownSec: 0,
      attackCooldownSec: 0,
      extractionProgressSec: 0,
      spawnProtectionSec: 3,
      lastDamagerId: null,
      lastDeathReason: null
    };
    spawnPlayerInRaid(container.runtime, simPlayer);
    initiator.lastBackpackQty = initiator.profile.inventory.backpack.reduce((n, st) => n + st.qty, 0);

    for (const text of this.advanceTutorial(room, { type: 'RAID_STARTED' })) {
      this.sendRoomNotice(room, 'info', text);
    }
    this.sendNotice(
      initiator.playerId,
      'info',
      container.runtime.snapshot.teaching
        ? '教学出海：船头前方有保底物资，前 90 秒无海盗。点「打捞钩」后再点按钮即可智能打捞。'
        : '已出航！点「打捞钩」后再点按钮智能打捞，或点击海面精确投放；远处物资更丰富。'
    );
    this.sendSnapshotToPlayer(initiator);
  }

  /**
   * Advances authoritative server simulation by one fixed step (default TICK_DT = 0.05s).
   */
  public stepTick(dt = TICK_DT): void {
    this.globalTick += 1;
    const nowMs = this.nowMsFn();

    // 1. Step all rooms (shelter survival + shelter production + shelter walk movement). Each
    //    room is isolated: an exception is logged and, if it keeps failing, only that room stops.
    for (const room of this.rooms.values()) {
      // Frozen while its final snapshot is on the way to disk (see evictIdleRooms).
      if (room.evicting || room.faulted) continue;
      try {
        this.stepRoom(room, dt);
        room.faultStreak = 0;
      } catch (err) {
        this.onRoomFault(room, err);
      }
    }

    // 2. Step all active sea raids, isolated the same way as rooms.
    for (const [raidId, container] of [...this.raids.entries()]) {
      // Skip a raid that an earlier one in this tick already closed.
      if (this.raids.get(raidId) !== container) continue;
      try {
        this.stepRaid(raidId, container, dt, nowMs);
        container.faultStreak = 0;
      } catch (err) {
        this.onRaidFault(raidId, container, err);
      }
    }

    // 3. Broadcast authoritative snapshots to online players (AOI culled). Raid results above
    // may have banked loot after an earlier mid-tick broadcast cached the shelter wire.
    for (const room of this.rooms.values()) room.shelterJsonTick = undefined;
    for (const s of this.sessionsByPlayerId.values()) {
      if (!s.online) continue;
      try {
        this.sendSnapshotToPlayer(s);
      } catch (err) {
        this.logFault(`snapshot for ${s.playerId}`, err);
      }
    }

    // 4. Periodic persistence every 5 seconds (only rooms whose state advanced)
    this.autosaveAccumSec += dt;
    if (this.autosaveAccumSec >= 5) {
      this.autosaveAccumSec = 0;
      for (const room of this.rooms.values()) {
        if (!room.dirty) continue;
        try {
          this.persistRoom(room);
        } catch (err) {
          this.logFault(`autosave of ${room.roomCode}`, err);
        }
      }
    }

    // 5. Unload rooms nobody has been online in for a while, so memory cannot grow forever
    this.evictAccumSec += dt;
    if (this.evictAccumSec >= 1) {
      this.evictAccumSec = 0;
      try {
        this.evictIdleRooms();
      } catch (err) {
        this.logFault('idle room eviction', err);
      }
    }
  }

  /** One simulation step of a loaded room: shelter sim plus the walking of its online members. */
  private stepRoom(room: RoomRuntime, dt: number): void {
    const hasShelterPlayer = Array.from(room.memberIds).some((pid) => {
      const ps = this.sessionsByPlayerId.get(pid);
      return Boolean(ps && ps.online && ps.mode === 'SHELTER');
    });
    const killsBefore = room.save.shelter.defense?.kills ?? 0;
    stepShelterTick(room.save.shelter, dt, { defense: hasShelterPlayer });
    // Production, weather and survival timers advanced: the room has state worth saving.
    room.dirty = true;
    const killDelta = (room.save.shelter.defense?.kills ?? 0) - killsBefore;
    if (killDelta > 0) this.awardRoomXp(room, killDelta * XP_REWARD.fishKill);

    for (const pid of room.memberIds) {
      const s = this.sessionsByPlayerId.get(pid);
      if (!s || !s.online || s.mode !== 'SHELTER') continue;

      const inp = s.lastInput;
      const mag = Math.hypot(inp.moveX, inp.moveZ);
      const nx = mag > 1 ? inp.moveX / mag : inp.moveX;
      const nz = mag > 1 ? inp.moveZ / mag : inp.moveZ;

      const hasCamp = room.save.shelter.buildings.some(
        (b) => b.kind === 'camp_core' && b.hp > 0 && (b.constructionSec ?? 0) <= 0
      );
      if (s.sleepingInCamp && (!hasCamp || mag > 0.12)) {
        s.sleepingInCamp = false;
      }

      const vRes = stepPlayerVitals(s.profile.vitals, s.profile.gear, dt, {
        inRaid: false,
        submergedDepthMeters: 0,
        wantsSprint: inp.sprint,
        isMoving: mag > 0.05,
        sleepingInCamp: s.sleepingInCamp
      });
      // Auto-wake once both stamina and HP are full so players aren't stuck in sleep state.
      if (
        s.sleepingInCamp &&
        s.profile.vitals.stamina >= s.profile.vitals.maxStamina - 0.1 &&
        s.profile.vitals.hp >= s.profile.vitals.maxHp - 0.1
      ) {
        s.sleepingInCamp = false;
        this.sendNotice(s.playerId, 'success', '☀ 睡醒啦！体力与生命已完全恢复。');
      }
      // In shelter, prevent accidental death at 10 HP unless ignored? Plan says survival needs take effect in shelter too: if hp hits 0, revive gently at beacon!
      if (vRes.diedFromSurvival) {
        s.sleepingInCamp = false;
        s.profile.vitals.hp = SURVIVAL_CONFIG.respawnHp;
        s.profile.vitals.hunger = SURVIVAL_CONFIG.respawnHunger;
        s.profile.vitals.thirst = SURVIVAL_CONFIG.respawnThirst;
        this.sendNotice(s.playerId, 'warn', '你在庇护所因饥渴昏迷，已在复活信标旁醒来！');
      }

      if (s.sleepingInCamp) {
        s.shelterPos.vx = 0;
        s.shelterPos.vz = 0;
      } else {
        const spd = 7.5 * vRes.speedMultiplier;
        const desiredX = s.shelterPos.x + nx * spd * dt;
        const desiredZ = s.shelterPos.z + nz * spd * dt;
        const moved = resolveShelterDeckMove(
          room.save.shelter,
          s.shelterPos.x,
          s.shelterPos.z,
          desiredX,
          desiredZ
        );
        s.shelterPos.vx = (moved.x - s.shelterPos.x) / Math.max(1e-4, dt);
        s.shelterPos.vz = (moved.z - s.shelterPos.z) / Math.max(1e-4, dt);
        s.shelterPos.x = moved.x;
        s.shelterPos.z = moved.z;
        if (mag > 0.05) {
          s.shelterPos.facingAngle = Math.atan2(nx, nz);
        }
      }
    }
  }

  /** One simulation step of an active sea raid plus everything its results feed back into rooms. */
  private stepRaid(raidId: string, container: RaidContainer, dt: number, nowMs: number): void {
    const rt = container.runtime;
    container.lagComp.recordSnapshot(nowMs, rt.snapshot.players);

    const res = stepSeaRaidTick(
      rt,
      dt,
      (pid) => this.sessionsByPlayerId.get(pid)?.lastInput,
      {
        hitTestPlayerAt: (proj: ProjectileState, target: PlayerSimState): boolean => {
          if (!proj.isPirate) {
            const shotTime = container.recentShotTimes.get(proj.uid);
            if (shotTime !== undefined) {
              const lagPos = container.lagComp.getInterpolatedPos(target.playerId, shotTime, nowMs);
              if (lagPos && Math.hypot(lagPos.x - proj.x, lagPos.y + 0.5 - proj.y, lagPos.z - proj.z) <= 2.1) {
                return true;
              }
            }
          }
          return Math.hypot(target.x - proj.x, target.y + 0.5 - proj.y, target.z - proj.z) <= 1.9;
        }
      }
    );

    // Keep every online session pointing at its authoritative raid avatar, so the HUD
    // (snapshot.selfVitals) always reflects real damage/drowning and consumables never
    // resurrect a stale vitals snapshot. Backpack growth is also the single authoritative
    // source of the SALVAGE_STORED tutorial event (hook, E pickup and auto-scoop alike).
    for (const p of rt.snapshot.players) {
      if (p.isBot) continue;
      const sess = this.sessionsByPlayerId.get(p.playerId);
      // Avatars of the dead and the extracted stay in the raid until it ends, but their owner is
      // back home: moving items between storage and backpack there is not salvage.
      if (!sess || sess.activeRaidId !== raidId) continue;
      sess.profile.vitals = p.vitals;
      const ownerRoom = this.rooms.get(sess.roomCode);
      if (ownerRoom) ownerRoom.dirty = true;
      const backpackQty = p.inventory.backpack.reduce((n, st) => n + st.qty, 0);
      if (backpackQty > sess.lastBackpackQty + 0.5) {
        const room = this.rooms.get(sess.roomCode);
        if (room) {
          for (const text of this.advanceTutorial(room, {
            type: 'SALVAGE_STORED',
            itemId: '*',
            qty: backpackQty - sess.lastBackpackQty,
            source: 'HOOK'
          })) {
            this.sendRoomNotice(room, 'success', text);
          }
          this.awardRoomXp(
            room,
            Math.max(1, Math.round((backpackQty - sess.lastBackpackQty) * XP_REWARD.salvagePerItem))
          );
          room.dirty = true;
        }
      }
      sess.lastBackpackQty = backpackQty;
    }

    // Hooked stunned pirates are converted into shelter labour immediately.
    for (const cap of res.captures) {
      const sess = this.sessionsByPlayerId.get(cap.playerId);
      if (!sess) continue;
      const room = this.rooms.get(sess.roomCode);
      if (!room) continue;
      const added = tryAddCaptive(room.save.shelter, cap.pirateName, cap.tier);
      if (added.ok) {
        this.sendRoomNotice(
          room,
          'success',
          `俘虏 +1：${cap.pirateName} 已被押回甲板，可安排到脚踏发电机或净水器劳作。`
        );
        this.persistRoom(room);
        this.broadcastRoomSnapshot(room);
      } else {
        this.sendNotice(
          cap.playerId,
          'warn',
          `捞上来的海盗又溜了：${added.reason ?? '俘虏工位不足'}`
        );
      }
    }

    for (const n of res.notices) {
      if (n.playerId) {
        this.sendNotice(n.playerId, n.level, n.text);
        if (n.text.includes('击沉') || n.text.includes('击退了一条深海鲨鱼')) {
          const sess = this.sessionsByPlayerId.get(n.playerId);
          const room = sess ? this.rooms.get(sess.roomCode) : undefined;
          if (room) {
            this.awardRoomXp(
              room,
              n.text.includes('鲨鱼') ? XP_REWARD.fishKill * 3 : XP_REWARD.pirateKillBase * 2
            );
          }
        }
      } else if (n.teamId) {
        const room = this.rooms.get(n.teamId);
        if (room) {
          for (const pid of room.memberIds) {
            this.sendNotice(pid, n.level, n.text);
          }
        }
      } else {
        for (const p of rt.snapshot.players) {
          if (!p.isBot) this.sendNotice(p.playerId, n.level, n.text);
        }
      }
    }

    for (const comp of res.completions) {
      const s = this.sessionsByPlayerId.get(comp.playerId);
      if (!s) continue;
      const room = this.rooms.get(s.roomCode);
      let summaryExtracted = comp.extractedItems;
      let summaryLost = comp.lostItems;
      let summaryValue = comp.totalValue;
      const bountyRewards: Array<{ title: string; itemId: ItemId; qty: number; xp: number }> = [];
      if (room) {
        if (comp.outcome === 'EXTRACTED') {
          let banked = [...comp.extractedItems, ...comp.securedItems];
          const captiveRisk = captiveExtractionFailureChance(room.save.shelter);
          const failed = captiveRisk > 0 && Math.random() < captiveRisk;
          if (failed) {
            // Safe Pod items are always preserved even when captive drag loses cargo!
            banked = [...comp.securedItems];
            summaryLost = [...comp.lostItems, ...comp.extractedItems];
            summaryExtracted = [];
            summaryValue = calcStacksValue(comp.securedItems);
            this.sendNotice(
              s.playerId,
              'danger',
              `⚠ 撤离失误：打捞俘虏拖累返航（${Math.round(captiveRisk * 100)}% 风险），普通货舱物资散落，仅安全箱物资保住！`
            );
          }
          for (const item of banked) {
            addItemToUnlimitedStacks(room.save.shelter.storage, item.itemId, item.qty);
          }
          // Bounties are shared by the raid and paid into the shared storage, so the first safe
          // extraction settles them for the room. An emergency evac is not a safe extraction.
          for (const b of comp.emergency ? [] : (rt.snapshot.bounties ?? [])) {
            const claim = `${room.roomCode}:${b.id}`;
            if (!b.completed || container.paidBounties.has(claim)) continue;
            container.paidBounties.add(claim);
            addItemToUnlimitedStacks(room.save.shelter.storage, b.rewardItemId, b.rewardQty);
            this.awardRoomXp(room, b.rewardXp);
            bountyRewards.push({
              title: b.title,
              itemId: b.rewardItemId,
              qty: b.rewardQty,
              xp: b.rewardXp
            });
          }
          if (bountyRewards.length > 0) {
            const txt = bountyRewards
              .map((br) => `${ITEMS[br.itemId].name}×${br.qty}`)
              .join('、');
            this.sendNotice(s.playerId, 'success', `📋 悬赏结算入库：${txt}！`);
          }
          if (!comp.emergency) room.save.shelter.totalRaidsCompleted += 1;
          room.save.shelter.totalExtractedValue += summaryValue;
          // An emergency evac is a stop-loss, not a finished run: it earns value XP only, so
          // starting a raid and bailing out immediately cannot farm the extraction bonus.
          this.awardRoomXp(
            room,
            (comp.emergency ? 0 : XP_REWARD.extractionBase) +
              Math.floor(summaryValue / XP_REWARD.extractionValueDivisor)
          );
          const extractedQty = banked.reduce((n, it) => n + it.qty, 0);
          for (const text of this.advanceTutorial(room, {
            type: 'EXTRACTION_COMPLETED',
            extractedQty
          })) {
            this.sendRoomNotice(room, 'success', text);
          }
          if (extractedQty > 0) {
            this.sendNotice(
              s.playerId,
              'success',
              `撤离成功，已真实入库 ${extractedQty} 份物资。`
            );
            const hasPolymer = banked.some((it) => it.itemId === 'polymer_scrap');
            if (hasPolymer && !room.save.shelter.tutorial.completed) {
              this.sendNotice(
                s.playerId,
                'info',
                '聚酯瓶捆已入库：打开「扩建/建造」，净水器只差最后一份关键材料！'
              );
            }
          } else if (!room.save.shelter.tutorial.completed) {
            this.sendNotice(s.playerId, 'warn', '本次未带回物资：还差一份打捞物。');
          }
          s.mode = 'SHELTER';
          s.activeRaidId = null;
          s.lastBackpackQty = 0;
        } else {
          // Return secured items to storage or keep in securePod on respawn
          s.mode = 'SHELTER';
          s.activeRaidId = null;
          s.lastBackpackQty = 0;
          s.profile.vitals.hp = SURVIVAL_CONFIG.respawnHp;
          s.profile.vitals.hunger = Math.max(SURVIVAL_CONFIG.respawnHunger, s.profile.vitals.hunger);
          s.profile.vitals.thirst = Math.max(SURVIVAL_CONFIG.respawnThirst, s.profile.vitals.thirst);
          s.profile.vitals.oxygen = s.profile.vitals.maxOxygen;
          if (!room.save.shelter.tutorial.completed) {
            this.sendNotice(
              s.playerId,
              'info',
              '教学保护：下次教学出航仍会重新生成保底物资（浮木板 / 聚酯瓶捆 / 锈蚀合金）。'
            );
          }
        }
        this.persistRoom(room);
      }

      const raidStats = rt.stats.get(comp.playerId) ?? {
        pirates: 0,
        sharks: 0,
        salvageQty: 0
      };
      const lostValue = calcStacksValue(summaryLost);
      const report = buildRaidReport({
        outcome: comp.outcome,
        emergency: comp.emergency,
        bankedValue: summaryValue,
        lostValue,
        piratesKilled: raidStats.pirates,
        sharksKilled: raidStats.sharks,
        salvageQty: raidStats.salvageQty,
        bountyCount: bountyRewards.length,
        durationSec: comp.durationSec
      });

      this.send(s.playerId, {
        type: 'RAID_RESULT',
        protocolVersion: PROTOCOL_VERSION,
        summary: {
          raidId,
          outcome: comp.outcome,
          reason: comp.reason,
          extractedItems: summaryExtracted,
          securedItems: comp.securedItems,
          lostItems: summaryLost,
          totalValue: summaryValue,
          durabilityLost: comp.durabilityLost,
          durationSec: comp.durationSec,
          bountyRewards: bountyRewards.length > 0 ? bountyRewards : undefined,
          emergency: comp.emergency,
          kills: { pirates: raidStats.pirates, sharks: raidStats.sharks },
          salvageQty: raidStats.salvageQty,
          lostValue,
          netValue: report.netValue,
          score: report.score,
          rating: report.rating,
          highlights: report.highlights
        }
      });
    }

    if (res.finished) {
      container.lagComp.clear();
      container.recentShotTimes.clear();
      this.raids.delete(raidId);
    }
  }

  /** Logs a tick failure without flooding the log at 20Hz: first three, then every 200th. */
  private logFault(label: string, err: unknown): void {
    const n = (this.faultLogCounts.get(label) ?? 0) + 1;
    this.faultLogCounts.set(label, n);
    if (n <= 3 || n % 200 === 0) console.error(`[sea-comeback] ${label} failed (x${n}):`, err);
  }

  /** A room that keeps throwing is frozen (not simulated) instead of taking the server down. */
  private onRoomFault(room: RoomRuntime, err: unknown): void {
    this.logFault(`room ${room.roomCode}`, err);
    room.faultStreak = (room.faultStreak ?? 0) + 1;
    if (room.faultStreak < FAULT_TICK_LIMIT) return;
    room.faulted = true;
    console.error(`[sea-comeback] room ${room.roomCode} keeps failing: its simulation is paused`);
    try {
      this.sendRoomNotice(room, 'danger', '⚠ 庇护所模拟出错，已暂停本房间的时间流动以保护存档，请截图联系开发者');
    } catch {
      // Notices are best effort here.
    }
  }

  /**
   * A raid that keeps throwing is dropped. Its players go back to the shelter keeping their
   * backpack (it is the profile inventory), since the failure is the server's, not theirs.
   */
  private onRaidFault(raidId: string, container: RaidContainer, err: unknown): void {
    this.logFault(`raid ${raidId}`, err);
    container.faultStreak = (container.faultStreak ?? 0) + 1;
    if (container.faultStreak < FAULT_TICK_LIMIT) return;
    console.error(`[sea-comeback] raid ${raidId} keeps failing: returning its players to the shelter`);
    this.raids.delete(raidId);
    for (const p of container.runtime.snapshot.players) {
      if (p.isBot) continue;
      const s = this.sessionsByPlayerId.get(p.playerId);
      if (!s || s.activeRaidId !== raidId) continue;
      s.mode = 'SHELTER';
      s.activeRaidId = null;
      s.lastBackpackQty = 0;
      s.profile.vitals.hp = Math.max(s.profile.vitals.hp, SURVIVAL_CONFIG.respawnHp);
      s.profile.vitals.oxygen = s.profile.vitals.maxOxygen;
      try {
        this.sendNotice(s.playerId, 'danger', '⚠ 海域模拟出错，已把你送回庇护所（背包物资保留）');
      } catch {
        // Notices are best effort here.
      }
    }
  }

  /** Manual save entry point for the local mode's “存档” button. */
  public saveRoomNow(roomCode: string): boolean {
    const code = roomCode.toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return false;
    return this.persistRoom(room);
  }

  /** Deletes the room save, used by the explicit “删档” flow. */
  public deleteRoomSave(roomCode: string): boolean {
    const code = roomCode.toUpperCase();
    this.rooms.delete(code);
    this.store.deleteRoom?.(code);
    return true;
  }

  /** Number of rooms currently held in memory (diagnostics & tests). */
  public get loadedRoomCount(): number {
    return this.rooms.size;
  }

  /** Writes every room still in memory to the save store (used when the transport shuts down). */
  public persistAllRooms(): void {
    for (const room of this.rooms.values()) {
      this.persistRoom(room);
    }
  }

  /** Returns false when the store reports that the write failed (queued writes count as accepted). */
  private persistRoom(room: RoomRuntime): boolean {
    room.dirty = false;
    room.save.version = CURRENT_SAVE_VERSION;
    room.save.savedAtMs = this.nowMsFn();
    if (this.store.queueSaveRoom) {
      // Non-blocking: the store serialises writes per room and collapses bursts.
      void this.store.queueSaveRoom(room.save).catch((err) => {
        console.error(`[sea-comeback] Room ${room.roomCode} save failed:`, err);
      });
      return true;
    }
    if (this.store.saveRoom(room.save) !== false) return true;
    // Still unsaved: the next autosave has to try again.
    room.dirty = true;
    return false;
  }

  /**
   * Writes every room that still has state to save and waits for the asynchronous save queue.
   * Used on shutdown so a rolling deploy never drops the last snapshots.
   */
  public async flushPersistence(): Promise<void> {
    for (const room of this.rooms.values()) {
      if (room.dirty || this.hasOnlineMember(room)) this.persistRoom(room);
    }
    await this.store.flush?.();
  }

  private hasOnlineMember(room: RoomRuntime): boolean {
    for (const pid of room.memberIds) {
      if (this.sessionsByPlayerId.get(pid)?.online) return true;
    }
    return false;
  }

  /**
   * Drops rooms that have had no online member for `idleRoomTtlMs`.
   *
   * Eviction is two-phase: the room first stops being simulated and queues its final snapshot,
   * and is only removed once that write has landed. Reloading a room whose write is still queued
   * would resurrect stale state, and keeping the simulation running would queue a fresh write on
   * every pass, so the room could never be unloaded.
   */
  private evictIdleRooms(): void {
    const now = this.nowMsFn();
    for (const [code, room] of [...this.rooms]) {
      if (this.hasOnlineMember(room)) {
        room.lastActiveAtMs = now;
        room.evicting = false;
        continue;
      }
      if (now - room.lastActiveAtMs < this.idleRoomTtlMs) continue;
      if (!room.evicting) {
        room.evicting = true;
        this.persistRoom(room);
        continue;
      }
      if (room.dirty) this.persistRoom(room);
      if (this.store.hasPendingWrite?.(code)) continue;
      for (const pid of [...room.memberIds]) {
        const s = this.sessionsByPlayerId.get(pid);
        if (s && !s.online && s.roomCode === code) {
          this.sessionsByPlayerId.delete(pid);
          if (this.tokenToPlayerId.get(s.authToken) === pid) this.tokenToPlayerId.delete(s.authToken);
        }
      }
      room.memberIds.clear();
      this.rooms.delete(code);
    }
  }

  private sendNotice(
    playerId: string,
    level: 'info' | 'warn' | 'danger' | 'success',
    text: string
  ): void {
    this.send(playerId, {
      type: 'EVENT_NOTICE',
      protocolVersion: PROTOCOL_VERSION,
      level,
      text
    });
  }

  private broadcastRoomSnapshot(room: RoomRuntime): void {
    // Called right after the room changed: the cached wire of this tick is stale.
    room.shelterJsonTick = undefined;
    for (const pid of room.memberIds) {
      const s = this.sessionsByPlayerId.get(pid);
      if (s?.online) this.sendSnapshotToPlayer(s);
    }
  }

  public buildSnapshotForPlayer(session: ConnectedPlayerSession): AuthoritativeWorldSnapshot | null {
    const room = this.rooms.get(session.roomCode);
    if (!room) return null;

    const members: RoomMemberInfo[] = [];
    const nowMs = this.nowMsFn();
    for (const pid of room.memberIds) {
      const m = this.sessionsByPlayerId.get(pid);
      if (m) {
        members.push({
          playerId: m.playerId,
          name: m.name,
          teamId: m.teamId,
          avatar: m.avatar,
          online: m.online,
          mode: m.mode,
          readyForRaid: true,
          shelterX: m.shelterPos.x,
          shelterZ: m.shelterPos.z,
          facingAngle: m.shelterPos.facingAngle,
          weaponLevel: m.profile.gear.weaponLevel,
          quickChat: quickChatView(m.quickChat, nowMs)
        });
      }
    }

    let selfPos = {
      x: session.shelterPos.x,
      y: 0,
      z: session.shelterPos.z,
      vx: session.shelterPos.vx,
      vz: session.shelterPos.vz,
      facingAngle: session.shelterPos.facingAngle
    };

    let filteredRaid: SeaRaidSnapshot | null = null;
    if (session.mode === 'SEA_RAID' && session.activeRaidId) {
      const c = this.raids.get(session.activeRaidId);
      if (c) {
        const rs = c.runtime.snapshot;
        const me = rs.players.find((p) => p.playerId === session.playerId);
        if (me) {
          selfPos = {
            x: me.x,
            y: me.y,
            z: me.z,
            vx: me.vx,
            vz: me.vz,
            facingAngle: me.facingAngle
          };
        }
        const aoiR = MULTIPLAYER_CONFIG.aoiRadiusMeters;
        // Area-of-interest filtering: hide distant rival players & their private inventories
        const visiblePlayers = rs.players
          .filter(
            (p) =>
              p.playerId === session.playerId ||
              p.teamId === session.teamId ||
              (me && Math.hypot(p.x - me.x, p.z - me.z) <= aoiR)
          )
          .map((p) =>
            p.playerId === session.playerId
              ? p
              : {
                  ...p,
                  inventory: { maxSlots: p.inventory.maxSlots, maxWeightKg: p.inventory.maxWeightKg, backpack: [], securePod: [] }
                }
          );

        const visibleNodes = rs.lootNodes.filter(
          (n) => !n.collected && (!me || Math.hypot(n.x - me.x, n.z - me.z) <= aoiR + 30)
        );
        const visibleBags = rs.lootBags.filter(
          (b) => !me || Math.hypot(b.x - me.x, b.z - me.z) <= aoiR + 20
        );
        const visiblePirates = rs.pirates.filter(
          (pir) => !me || Math.hypot(pir.x - me.x, pir.z - me.z) <= aoiR + 35
        );

        filteredRaid = {
          ...rs,
          players: visiblePlayers,
          lootNodes: visibleNodes,
          lootBags: visibleBags,
          pirates: visiblePirates,
          staticsSig: computeRaidStaticsSig(visibleNodes, rs.pois ?? [])
        };
      }
    }

    return {
      protocolVersion: PROTOCOL_VERSION,
      serverTimeMs: this.nowMsFn(),
      tick: this.globalTick,
      roomCode: room.roomCode,
      youPlayerId: session.playerId,
      youTeamId: session.teamId,
      mode: session.mode,
      lastAckInputSeq: session.lastAckSeq,
      members,
      shelter: room.save.shelter,
      shelterVersion: this.getShelterWire(room.roomCode)?.version,
      selfGear: session.profile.gear,
      unlockedHookLv2: Boolean(session.profile.unlockedHookLv2),
      selfVitals: session.profile.vitals,
      selfInventory: session.profile.inventory,
      selfPos,
      sleepingInCamp: session.sleepingInCamp,
      raid: filteredRaid
    };
  }

  private sendSnapshotToPlayer(session: ConnectedPlayerSession): void {
    const snap = this.buildSnapshotForPlayer(session);
    if (!snap) return;
    this.send(session.playerId, {
      type: 'WORLD_SNAPSHOT',
      protocolVersion: PROTOCOL_VERSION,
      snapshot: snap
    });
  }
}
