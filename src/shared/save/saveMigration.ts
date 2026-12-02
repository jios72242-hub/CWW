import { INITIAL_SHELTER_STORAGE, ITEMS } from '../config/items.ts';
import { BUILDINGS, RAFT_GRID_CONFIG } from '../config/buildings.ts';
import { getWallSpec, isWallKind } from '../config/walls.ts';
import { createInitialShelterDefenseState, normalizeShelterDefense } from '../sim/shelterDefense.ts';
import { createInitialPowerState, normalizePowerState } from '../sim/powerSystem.ts';
import { createInitialNpcState, normalizeNpcState } from '../sim/npcEvents.ts';
import { createEmptyFishCaught, FISH_SPECIES_ORDER } from '../config/fishCatalog.ts';
import {
  createInitialProgression,
  PROGRESSION_CONFIG,
  xpToNextLevel
} from '../config/progression.ts';
import { DIVING_CONFIG, GEAR_CONFIG, SURVIVAL_CONFIG } from '../config/timeAndSurvival.ts';
import type {
  AvatarStyleId,
  BuildingKind,
  CaptiveState,
  ItemId,
  ItemStack,
  PlacedBuilding,
  PlayerGear,
  PlayerInventory,
  PlayerVitals,
  RaftTile,
  RaftBarricadeState,
  RaftWallState,
  ShelterProgression,
  ShelterState,
  TutorialState,
  TutorialStep
} from '../types.ts';

export const CURRENT_SAVE_VERSION = 3;

export interface PlayerProfileSave {
  playerId: string;
  authToken: string;
  name: string;
  avatar: AvatarStyleId;
  gear: PlayerGear;
  vitals: PlayerVitals;
  inventory: PlayerInventory;
  /** Hook Lv.2 upgrade entry unlocks after the first purifier water is collected (P1-6). */
  unlockedHookLv2?: boolean;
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

export function createInitialShelterState(roomCode: string, includeStarterBuildings = true): ShelterState {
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
    buildings: includeStarterBuildings ? starterBuildings : [],
    storage: INITIAL_SHELTER_STORAGE.map((s) => ({ ...s })),
    nextUid: includeStarterBuildings ? 4 : 1,
    tutorial: createFreshTutorialState(),
    totalRaidsCompleted: 0,
    totalExtractedValue: 0,
    barricades: [],
    walls: [],
    links: [],
    power: createInitialPowerState(),
    captives: [],
    npcEvents: createInitialNpcState(),
    fishCaught: createEmptyFishCaught(),
    progression: createInitialProgression(),
    defense: createInitialShelterDefenseState()
  };
}

export function createFreshTutorialState(): TutorialState {
  return {
    step: 'AWAIT_LAUNCH',
    firstSalvageUid: null,
    completed: false,
    hidden: false,
    seenRadio: false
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
    },
    unlockedHookLv2: false
  };
}

export function createNewRoomSaveV2(roomCode: string, includeStarterBuildings = true): RoomSaveDataV2 {
  return {
    version: CURRENT_SAVE_VERSION,
    savedAtMs: Date.now(),
    roomCode,
    shelter: createInitialShelterState(roomCode, includeStarterBuildings),
    profiles: {}
  };
}

/**
 * A deliberately generous level-10 sandbox save for playtesting. It is only created from
 * the lobby's "Lv.10 测试号" button and never used by normal new games.
 */
export function createLevel10TestSave(roomCode: string, authToken: string): RoomSaveDataV2 {
  const room = createNewRoomSaveV2(roomCode, false);
  const sh = room.shelter;
  const p = sh.progression;
  p.level = 10;
  p.xp = 0;
  p.totalXp = xpToNextLevel(10);
  p.campLevel = 2;
  sh.tutorial = {
    step: 'COMPLETE',
    firstSalvageUid: null,
    completed: true,
    hidden: true,
    seenRadio: true
  };
  sh.defense.phase = 'PREP';
  sh.defense.prepSec = 60;
  sh.storage = [
    { itemId: 'driftwood', qty: 180 },
    { itemId: 'polymer_scrap', qty: 120 },
    { itemId: 'scrap_alloy', qty: 120 },
    { itemId: 'copper_coil', qty: 60 },
    { itemId: 'titanium_frame', qty: 30 },
    { itemId: 'blueprint_chip', qty: 12 },
    { itemId: 'water_pouch', qty: 24 },
    { itemId: 'sea_greens', qty: 18 },
    { itemId: 'raw_fish', qty: 24 },
    { itemId: 'sea_salt', qty: 12 },
    { itemId: 'oxygen_canister', qty: 10 }
  ];
  const plan: Array<[BuildingKind, number, number, 1 | 2 | 3]> = [
    ['camp_core', -2, -2, 2],
    ['water_purifier', -1, 0, 2],
    ['storage_chest', 1, 0, 2],
    ['gear_bench', -2, 0, 2],
    ['fishing_net', 0, -1, 2],
    ['crop_planter', 1, -1, 2],
    ['defense_turret', 0, 1, 2],
    ['salt_rack', -1, 1, 2],
    ['respawn_beacon', 1, 1, 2],
    ['fish_farm', -2, 1, 1],
    ['dormitory', 0, 0, 2]
  ];
  sh.buildings = plan.map(([kind, gx, gz, level], i) => {
    const spec = BUILDINGS[kind].levels[level];
    return {
      uid: `test_b_${i + 1}`,
      kind,
      gx,
      gz,
      level,
      rotation: 0,
      progressSec: 0,
      readyQty: 0,
      hp: spec.maxHp,
      maxHp: spec.maxHp
    };
  });
  sh.nextUid = 100;
  sh.captives = [
    {
      uid: 'test_cap_1',
      name: '阿岚',
      gender: 'female',
      tier: 1,
      morale: 64,
      hunger: 38,
      stamina: 72,
      intelligence: 76,
      specialty: 'technology',
      health: 96,
      disease: null,
      diseaseSec: 0,
      assignmentUid: null,
      workKind: null,
      salvageProgressSec: 0,
      capturedAtSec: 0
    },
    {
      uid: 'test_cap_2',
      name: '铁头',
      gender: 'male',
      tier: 2,
      morale: 52,
      hunger: 62,
      stamina: 81,
      intelligence: 44,
      specialty: 'construction',
      health: 100,
      disease: null,
      diseaseSec: 0,
      assignmentUid: null,
      workKind: null,
      salvageProgressSec: 0,
      capturedAtSec: 0
    },
    {
      uid: 'test_cap_3',
      name: '小满',
      gender: 'female',
      tier: 1,
      morale: 47,
      hunger: 74,
      stamina: 28,
      intelligence: 88,
      specialty: 'exploration',
      health: 82,
      disease: 'flu',
      diseaseSec: 90,
      assignmentUid: null,
      workKind: null,
      salvageProgressSec: 0,
      capturedAtSec: 0
    }
  ];
  sh.fishCaught = createEmptyFishCaught();
  sh.fishCaught.striped_bream = 12;
  sh.fishCaught.bottle_cap_puffer = 7;
  sh.fishCaught.volt_eel = 4;
  sh.fishCaught.scrap_shark = 1;
  const profile = createDefaultPlayerProfile('local-p1', authToken, 'Lv.10测试船长', 'cyan_ranger');
  profile.gear.hookLevel = 2;
  profile.gear.oxygenLevel = 2;
  profile.gear.weaponLevel = 2;
  profile.gear.securePodSlots = 2;
  profile.gear.maxDurability = 122;
  profile.gear.durability = 122;
  profile.unlockedHookLv2 = true;
  profile.vitals.maxOxygen = DIVING_CONFIG.oxygenMaxByLevel[2];
  profile.vitals.oxygen = profile.vitals.maxOxygen;
  room.profiles[authToken] = profile;
  room.savedAtMs = Date.now();
  return room;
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

const VALID_TUTORIAL_STEPS: TutorialStep[] = [
  'AWAIT_LAUNCH',
  'AWAIT_FIRST_SALVAGE',
  'AWAIT_RETURN',
  'AWAIT_PURIFIER',
  'AWAIT_FIRST_WATER',
  'COMPLETE'
];

function normalizeTutorial(raw: unknown): TutorialState {
  const t = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<TutorialState>;
  const step: TutorialStep =
    typeof t.step === 'string' && (VALID_TUTORIAL_STEPS as string[]).includes(t.step)
      ? (t.step as TutorialStep)
      : 'AWAIT_LAUNCH';
  return {
    step,
    firstSalvageUid: typeof t.firstSalvageUid === 'string' ? t.firstSalvageUid : null,
    completed: Boolean(t.completed) || step === 'COMPLETE',
    hidden: Boolean(t.hidden),
    seenRadio: Boolean(t.seenRadio)
  };
}

/** Rebuilds the explicit tutorial machine for saves that still used numeric tutorialStep. */
function deriveTutorialFromLegacy(shelter: Record<string, unknown>): TutorialState {
  const buildings = normalizeBuildings(shelter.buildings);
  const hasPurifier = buildings.some((b) => b.kind === 'water_purifier');
  const done = Boolean(shelter.tutorialDone);
  const legacyStep = typeof shelter.tutorialStep === 'number' ? shelter.tutorialStep : 0;
  const raids =
    typeof shelter.totalRaidsCompleted === 'number' ? shelter.totalRaidsCompleted : 0;
  let step: TutorialStep = 'AWAIT_LAUNCH';
  if (done) step = 'COMPLETE';
  else if (hasPurifier) step = 'AWAIT_FIRST_WATER';
  else if (legacyStep >= 3 || raids > 0) step = 'AWAIT_PURIFIER';
  else if (legacyStep >= 2) step = 'AWAIT_RETURN';
  else if (legacyStep >= 1) step = 'AWAIT_FIRST_SALVAGE';
  return {
    step,
    firstSalvageUid: null,
    completed: step === 'COMPLETE',
    hidden: done,
    seenRadio: false
  };
}

function normalizeBuildings(raw: unknown): PlacedBuilding[] {
  if (!Array.isArray(raw)) return [];
  const out: PlacedBuilding[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const b = item as Partial<PlacedBuilding>;
    if (
      typeof b.uid !== 'string' ||
      typeof b.kind !== 'string' ||
      typeof b.gx !== 'number' ||
      typeof b.gz !== 'number'
    ) {
      continue;
    }
    const kind = b.kind as PlacedBuilding['kind'];
    const runState =
      kind === 'water_purifier'
        ? b.runState === 'OFF' || b.runState === 'STARTING' || b.runState === 'OUTPUT_FULL'
          ? b.runState
          : 'RUNNING'
        : b.runState;
    out.push({
      uid: b.uid,
      kind,
      gx: Math.round(b.gx),
      gz: Math.round(b.gz),
      level: b.level === 2 || b.level === 3 ? b.level : 1,
      rotation: b.rotation === 90 || b.rotation === 180 || b.rotation === 270 ? b.rotation : 0,
      progressSec: typeof b.progressSec === 'number' && Number.isFinite(b.progressSec) ? b.progressSec : 0,
      readyQty: typeof b.readyQty === 'number' && Number.isFinite(b.readyQty) ? b.readyQty : 0,
      hp: typeof b.hp === 'number' ? b.hp : 1,
      maxHp: typeof b.maxHp === 'number' ? b.maxHp : 1,
      runState
    });
  }
  return out;
}

function normalizeProfile(raw: unknown): PlayerProfileSave | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const p = raw as Partial<PlayerProfileSave>;
  if (typeof p.playerId !== 'string' || typeof p.authToken !== 'string') return null;
  const base = createDefaultPlayerProfile(
    p.playerId,
    p.authToken,
    typeof p.name === 'string' ? p.name : '海员',
    p.avatar === 'cyan_ranger' || p.avatar === 'lime_tinker' ? p.avatar : 'orange_diver'
  );
  const gear = { ...base.gear, ...(p.gear ?? {}) };
  const vitals = { ...base.vitals, ...(p.vitals ?? {}) };
  const inventory = {
    ...base.inventory,
    ...(p.inventory ?? {}),
    backpack: Array.isArray(p.inventory?.backpack) ? p.inventory!.backpack : [],
    securePod: Array.isArray(p.inventory?.securePod) ? p.inventory!.securePod : []
  };
  return {
    ...base,
    playerId: p.playerId,
    authToken: p.authToken,
    name: typeof p.name === 'string' ? p.name : base.name,
    avatar: p.avatar === 'cyan_ranger' || p.avatar === 'lime_tinker' ? p.avatar : 'orange_diver',
    gear,
    vitals,
    inventory,
    unlockedHookLv2: Boolean(p.unlockedHookLv2) || gear.hookLevel >= 2
  };
}

function normalizeProfiles(raw: unknown): Record<string, PlayerProfileSave> {
  const profiles: Record<string, PlayerProfileSave> = {};
  if (typeof raw !== 'object' || raw === null) return profiles;
  for (const [token, prof] of Object.entries(raw as Record<string, unknown>)) {
    const normalized = normalizeProfile(prof);
    if (normalized) profiles[token] = normalized;
  }
  return profiles;
}

function normalizeBarricades(raw: unknown): RaftBarricadeState[] {
  if (!Array.isArray(raw)) return [];
  const validSides = new Set(['N', 'E', 'S', 'W']);
  return raw
    .filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null)
    .map((b) => ({
      uid: typeof b.uid === 'string' ? b.uid : `wall_${Math.random().toString(36).slice(2, 8)}`,
      gx: Number.isFinite(Number(b.gx)) ? Math.round(Number(b.gx)) : 0,
      gz: Number.isFinite(Number(b.gz)) ? Math.round(Number(b.gz)) : 0,
      side: (typeof b.side === 'string' && validSides.has(b.side) ? b.side : 'N') as RaftBarricadeState['side'],
      hp: Number.isFinite(Number(b.hp)) ? Math.max(0, Number(b.hp)) : 180,
      maxHp: Number.isFinite(Number(b.maxHp)) ? Math.max(1, Number(b.maxHp)) : 180
    }));
}

function normalizeWalls(raw: unknown): RaftWallState[] {
  if (!Array.isArray(raw)) return [];
  const validSides = new Set(['N', 'E', 'S', 'W']);
  const out: RaftWallState[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const w = item as Record<string, unknown>;
    const kind = typeof w.kind === 'string' && isWallKind(w.kind) ? w.kind : null;
    if (!kind) continue;
    const level: 1 | 2 | 3 =
      w.level === 3 ? 3 : w.level === 2 ? 2 : 1;
    const spec = getWallSpec(kind, level);
    const maxHp = Number.isFinite(Number(w.maxHp)) ? Math.max(1, Number(w.maxHp)) : spec.maxHp;
    out.push({
      uid: typeof w.uid === 'string' ? w.uid : `w_${Math.random().toString(36).slice(2, 8)}`,
      kind,
      gx: Number.isFinite(Number(w.gx)) ? Math.round(Number(w.gx)) : 0,
      gz: Number.isFinite(Number(w.gz)) ? Math.round(Number(w.gz)) : 0,
      side: (typeof w.side === 'string' && validSides.has(w.side) ? w.side : 'S') as RaftWallState['side'],
      level,
      maxHp,
      hp: Number.isFinite(Number(w.hp)) ? Math.max(0, Number(w.hp)) : maxHp
    });
  }
  // Drop duplicated anchors left by any old bug: one wall per grid cell.
  const seen = new Set<string>();
  return out.filter((w) => {
    const key = `${w.gx},${w.gz}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeCaptives(raw: unknown): CaptiveState[] {
  if (!Array.isArray(raw)) return [];
  const out: CaptiveState[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const c = item as Partial<CaptiveState>;
    if (typeof c.uid !== 'string') continue;
    const workKind =
      c.workKind === 'pedal_generator' ||
      c.workKind === 'water_purifier' ||
      c.workKind === 'salvage' ||
      c.workKind === 'construction'
        ? c.workKind
        : null;
    let seed = 0;
    for (const ch of c.uid) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
    const norm = (v: number) => ((seed = (seed * 1664525 + 1013904223) >>> 0) % 1000) / 1000 * v;
    const specialties = ['defense', 'construction', 'exploration', 'technology'] as const;
    out.push({
      uid: c.uid,
      name: typeof c.name === 'string' && c.name.length > 0 ? c.name : '海盗俘虏',
      gender: c.gender === 'female' ? 'female' : c.gender === 'male' ? 'male' : norm(1) > 0.5 ? 'female' : 'male',
      tier: c.tier === 3 ? 3 : c.tier === 2 ? 2 : 1,
      morale:
        typeof c.morale === 'number' && Number.isFinite(c.morale)
          ? Math.max(0, Math.min(100, c.morale))
          : 55,
      hunger:
        typeof c.hunger === 'number' && Number.isFinite(c.hunger)
          ? Math.max(0, Math.min(100, c.hunger))
          : 35,
      stamina:
        typeof c.stamina === 'number' && Number.isFinite(c.stamina)
          ? Math.max(0, Math.min(100, c.stamina))
          : Math.round(45 + norm(55)),
      intelligence:
        typeof c.intelligence === 'number' && Number.isFinite(c.intelligence)
          ? Math.max(1, Math.min(100, c.intelligence))
          : Math.round(20 + norm(75)),
      specialty:
        c.specialty && specialties.includes(c.specialty)
          ? c.specialty
          : specialties[Math.floor(norm(3.99))],
      health:
        typeof c.health === 'number' && Number.isFinite(c.health)
          ? Math.max(0, Math.min(100, c.health))
          : 100,
      disease:
        c.disease === 'flu' || c.disease === 'gastro' || c.disease === 'scurvy'
          ? c.disease
          : null,
      diseaseSec:
        typeof c.diseaseSec === 'number' && Number.isFinite(c.diseaseSec)
          ? Math.max(0, c.diseaseSec)
          : 0,
      assignmentUid:
        typeof c.assignmentUid === 'string' && workKind && workKind !== 'salvage'
          ? c.assignmentUid
          : null,
      workKind,
      salvageProgressSec:
        typeof c.salvageProgressSec === 'number' && Number.isFinite(c.salvageProgressSec)
          ? Math.max(0, c.salvageProgressSec)
          : 0,
      capturedAtSec:
        typeof c.capturedAtSec === 'number' && Number.isFinite(c.capturedAtSec)
          ? Math.max(0, c.capturedAtSec)
          : 0
    });
  }
  return out;
}

function normalizeFishCaught(raw: unknown): Record<string, number> {
  const out = createEmptyFishCaught();
  if (typeof raw !== 'object' || raw === null) return out;
  for (const id of FISH_SPECIES_ORDER) {
    const value = (raw as Record<string, unknown>)[id];
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[id] = Math.max(0, Math.floor(value));
    }
  }
  return out;
}

function normalizeProgression(raw: unknown): ShelterProgression {
  const base = createInitialProgression();
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Record<string, unknown>;
  const level = typeof r.level === 'number' && Number.isFinite(r.level)
    ? Math.max(1, Math.min(PROGRESSION_CONFIG.maxLevel, Math.floor(r.level)))
    : 1;
  const campLevel = typeof r.campLevel === 'number' && Number.isFinite(r.campLevel)
    ? Math.max(1, Math.min(PROGRESSION_CONFIG.maxCampLevel, Math.floor(r.campLevel)))
    : 1;
  const totalXp = typeof r.totalXp === 'number' && Number.isFinite(r.totalXp)
    ? Math.max(0, Math.floor(r.totalXp))
    : 0;
  const next = xpToNextLevel(level);
  const xp = typeof r.xp === 'number' && Number.isFinite(r.xp)
    ? Math.max(0, Math.min(next > 0 ? next - 1 : 0, Math.floor(r.xp)))
    : 0;
  return { level, xp, totalXp, campLevel };
}

function normalizeShelter(
  roomCode: string,
  raw: Record<string, unknown>,
  tutorial: TutorialState
): ShelterState {
  const base = createInitialShelterState(roomCode);
  const merged = {
    ...base,
    ...(raw as unknown as ShelterState),
    roomCode: typeof raw.roomCode === 'string' ? raw.roomCode : roomCode,
    tutorial,
    buildings: normalizeBuildings(raw.buildings),
    storage: Array.isArray(raw.storage) ? (raw.storage as ItemStack[]) : [],
    tiles: Array.isArray(raw.tiles) ? (raw.tiles as RaftTile[]) : createInitialRaftTiles(),
    barricades: normalizeBarricades(raw.barricades),
    walls: normalizeWalls(raw.walls),
    links: Array.isArray(raw.links)
      ? raw.links.filter(
          (l): l is NonNullable<ShelterState['links']>[number] =>
            typeof l === 'object' &&
            l !== null &&
            typeof (l as { id?: unknown }).id === 'string' &&
            ((l as { kind?: unknown }).kind === 'power' || (l as { kind?: unknown }).kind === 'water') &&
            typeof (l as { fromUid?: unknown }).fromUid === 'string' &&
            typeof (l as { toUid?: unknown }).toUid === 'string'
        )
      : [],
    power: normalizePowerState(raw.power),
    captives: normalizeCaptives(raw.captives),
    npcEvents: normalizeNpcState(raw.npcEvents),
    fishCaught: normalizeFishCaught(raw.fishCaught),
    progression: normalizeProgression(raw.progression),
    defense: normalizeShelterDefense(raw.defense)
  } as ShelterState & Record<string, unknown>;
  // Drop the legacy numeric tutorial fields so saves only carry the explicit machine.
  delete merged.tutorialStep;
  delete merged.tutorialDone;
  return merged;
}

/**
 * Migrates legacy v1/v2 save data into the current v3 room save, or validates a current save.
 * Old resources, buildings and gear upgrades are never deducted or reset.
 */
export function migrateSaveData(raw: unknown, fallbackRoomCode = 'SOLO01'): RoomSaveDataV2 | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const roomCode =
    typeof obj.roomCode === 'string' && obj.roomCode.length > 0 ? obj.roomCode : fallbackRoomCode;
  const savedAtMs = typeof obj.savedAtMs === 'number' ? obj.savedAtMs : Date.now();

  // Current version: validate and fill defaults so future fields never crash older saves.
  if (Number(obj.version) === CURRENT_SAVE_VERSION && typeof obj.shelter === 'object' && obj.shelter !== null) {
    const shelterRaw = obj.shelter as Record<string, unknown>;
    return {
      version: CURRENT_SAVE_VERSION,
      savedAtMs,
      roomCode,
      shelter: normalizeShelter(roomCode, shelterRaw, normalizeTutorial(shelterRaw.tutorial)),
      profiles: normalizeProfiles(obj.profiles)
    };
  }

  // v2 -> v3: derive the explicit tutorial machine, keep every resource and building.
  if (Number(obj.version) === 2 && typeof obj.shelter === 'object' && obj.shelter !== null) {
    const shelterRaw = obj.shelter as Record<string, unknown>;
    return {
      version: CURRENT_SAVE_VERSION,
      savedAtMs,
      roomCode,
      shelter: normalizeShelter(roomCode, shelterRaw, deriveTutorialFromLegacy(shelterRaw)),
      profiles: normalizeProfiles(obj.profiles)
    };
  }

  // Migrate legacy v1 solo save shape (`resources`, `upgrades`, etc.)
  if (Number(obj.version) === 1 && typeof obj.resources === 'object' && obj.resources !== null) {
    const res = obj.resources as Record<string, unknown>;
    const upgrades = (typeof obj.upgrades === 'object' && obj.upgrades !== null
      ? obj.upgrades
      : {}) as Record<string, unknown>;
    const room = createNewRoomSaveV2(roomCode);
    room.savedAtMs = savedAtMs;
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
    migratedProfile.unlockedHookLv2 = migratedProfile.gear.hookLevel >= 2;
    room.profiles[migratedProfile.authToken] = migratedProfile;
    return room;
  }

  return null;
}
