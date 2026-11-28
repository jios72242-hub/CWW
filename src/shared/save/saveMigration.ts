import { INITIAL_SHELTER_STORAGE, ITEMS } from '../config/items.ts';
import { BUILDINGS, RAFT_GRID_CONFIG } from '../config/buildings.ts';
import { DIVING_CONFIG, GEAR_CONFIG, SURVIVAL_CONFIG } from '../config/timeAndSurvival.ts';
import type {
  AvatarStyleId,
  ItemId,
  ItemStack,
  PlacedBuilding,
  PlayerGear,
  PlayerInventory,
  PlayerVitals,
  RaftTile,
  ShelterState
} from '../types.ts';

export const CURRENT_SAVE_VERSION = 2;

export interface PlayerProfileSave {
  playerId: string;
  authToken: string;
  name: string;
  avatar: AvatarStyleId;
  gear: PlayerGear;
  vitals: PlayerVitals;
  inventory: PlayerInventory;
}

export interface RoomSaveDataV2 {
  version: number;
  savedAtMs: number;
  roomCode: string;
  shelter: ShelterState;
  profiles: Record<string, PlayerProfileSave>;
}

export function createInitialRaftTiles(): RaftTile[] {
  const tiles: RaftTile[] = [];
  for (let gx = RAFT_GRID_CONFIG.initialMin; gx <= RAFT_GRID_CONFIG.initialMax; gx++) {
    for (let gz = RAFT_GRID_CONFIG.initialMin; gz <= RAFT_GRID_CONFIG.initialMax; gz++) {
      tiles.push({
        gx,
        gz,
        tier: 1,
        hp: RAFT_GRID_CONFIG.tileMaxHpLv1,
        maxHp: RAFT_GRID_CONFIG.tileMaxHpLv1
      });
    }
  }
  return tiles;
}

export function createInitialShelterState(roomCode: string): ShelterState {
  const starterBuildings: PlacedBuilding[] = [
    {
      uid: 'b_1',
      kind: 'storage_chest',
      gx: 0,
      gz: 0,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: BUILDINGS.storage_chest.levels[1].maxHp,
      maxHp: BUILDINGS.storage_chest.levels[1].maxHp
    },
    {
      uid: 'b_2',
      kind: 'gear_bench',
      gx: -1,
      gz: 0,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: BUILDINGS.gear_bench.levels[1].maxHp,
      maxHp: BUILDINGS.gear_bench.levels[1].maxHp
    },
    {
      uid: 'b_3',
      kind: 'respawn_beacon',
      gx: 0,
      gz: -1,
      level: 1,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: BUILDINGS.respawn_beacon.levels[1].maxHp,
      maxHp: BUILDINGS.respawn_beacon.levels[1].maxHp
    }
  ];

  return {
    roomCode,
    worldTimeSec: 420,
    weatherPhase: 'CLEAR',
    weatherTimerSec: 150,
    tiles: createInitialRaftTiles(),
    buildings: starterBuildings,
    storage: INITIAL_SHELTER_STORAGE.map((s) => ({ ...s })),
    nextUid: 4,
    tutorialStep: 0,
    tutorialDone: false,
    totalRaidsCompleted: 0,
    totalExtractedValue: 0
  };
}

export function createDefaultPlayerProfile(
  playerId: string,
  authToken: string,
  name: string,
  avatar: AvatarStyleId
): PlayerProfileSave {
  return {
    playerId,
    authToken,
    name,
    avatar,
    gear: {
      hookLevel: 1,
      oxygenLevel: 1,
      weaponLevel: 1,
      securePodSlots: GEAR_CONFIG.defaultSecurePodSlots,
      durability: GEAR_CONFIG.maxDurability,
      maxDurability: GEAR_CONFIG.maxDurability
    },
    vitals: {
      hp: SURVIVAL_CONFIG.maxHp,
      maxHp: SURVIVAL_CONFIG.maxHp,
      hunger: SURVIVAL_CONFIG.maxHunger,
      maxHunger: SURVIVAL_CONFIG.maxHunger,
      thirst: SURVIVAL_CONFIG.maxThirst,
      maxThirst: SURVIVAL_CONFIG.maxThirst,
      stamina: SURVIVAL_CONFIG.maxStamina,
      maxStamina: SURVIVAL_CONFIG.maxStamina,
      oxygen: DIVING_CONFIG.oxygenMaxByLevel[1],
      maxOxygen: DIVING_CONFIG.oxygenMaxByLevel[1]
    },
    inventory: {
      maxSlots: GEAR_CONFIG.backpackSlots,
      maxWeightKg: GEAR_CONFIG.backpackMaxWeightKg,
      backpack: [],
      securePod: []
    }
  };
}

export function createNewRoomSaveV2(roomCode: string): RoomSaveDataV2 {
  return {
    version: CURRENT_SAVE_VERSION,
    savedAtMs: Date.now(),
    roomCode,
    shelter: createInitialShelterState(roomCode),
    profiles: {}
  };
}

function addToStorage(storage: ItemStack[], itemId: ItemId, qty: number): void {
  if (qty <= 0 || !ITEMS[itemId]) return;
  const existing = storage.find((s) => s.itemId === itemId);
  if (existing) {
    existing.qty += qty;
  } else {
    storage.push({ itemId, qty });
  }
}

/**
 * Migrates legacy v1 save data (from initial prototype) or validates v2 saves.
 */
export function migrateSaveData(raw: unknown, fallbackRoomCode = 'SOLO01'): RoomSaveDataV2 | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;

  if (obj.version === CURRENT_SAVE_VERSION && typeof obj.shelter === 'object' && obj.shelter !== null) {
    const data = obj as unknown as RoomSaveDataV2;
    return {
      ...data,
      version: CURRENT_SAVE_VERSION,
      roomCode: data.roomCode || fallbackRoomCode
    };
  }

  // Migrate legacy v1 solo save shape (`resources`, `upgrades`, etc.)
  if (obj.version === 1 && typeof obj.resources === 'object' && obj.resources !== null) {
    const res = obj.resources as Record<string, unknown>;
    const upgrades = (typeof obj.upgrades === 'object' && obj.upgrades !== null
      ? obj.upgrades
      : {}) as Record<string, unknown>;
    const room = createNewRoomSaveV2(fallbackRoomCode);
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);

    addToStorage(room.shelter.storage, 'scrap_alloy', num(res.scrap));
    addToStorage(room.shelter.storage, 'polymer_scrap', num(res.polymer));
    addToStorage(room.shelter.storage, 'copper_coil', num(res.copper));
    addToStorage(room.shelter.storage, 'raw_fish', num(res.fish));
    addToStorage(room.shelter.storage, 'water_pouch', num(res.freshWater));

    const migratedProfile = createDefaultPlayerProfile('local-p1', 'local-v1-migrated', '先驱海员', 'orange_diver');
    if (num(upgrades.winchLevel) >= 2) migratedProfile.gear.hookLevel = 2;
    if (num(upgrades.oxygenLevel) >= 2) {
      migratedProfile.gear.oxygenLevel = 2;
      migratedProfile.vitals.maxOxygen = DIVING_CONFIG.oxygenMaxByLevel[2];
      migratedProfile.vitals.oxygen = DIVING_CONFIG.oxygenMaxByLevel[2];
    }
    room.profiles[migratedProfile.authToken] = migratedProfile;
    return room;
  }

  return null;
}
