export type ItemId =
  | 'driftwood'
  | 'polymer_scrap'
  | 'scrap_alloy'
  | 'copper_coil'
  | 'sea_salt'
  | 'seed_pack'
  | 'titanium_frame'
  | 'abyssal_core'
  | 'blueprint_chip'
  | 'treasure_cask'
  | 'water_pouch'
  | 'raw_fish'
  | 'dried_fish'
  | 'salted_fish'
  | 'sea_greens'
  | 'med_gel'
  | 'oxygen_canister';

export type ItemCategory = 'material' | 'food' | 'drink' | 'medical' | 'oxygen' | 'relic';
export type ItemRarity = 'common' | 'uncommon' | 'rare' | 'epic';

export interface ItemDef {
  id: ItemId;
  name: string;
  category: ItemCategory;
  rarity: ItemRarity;
  weightKg: number;
  maxStack: number;
  value: number;
  color: string;
  securePodAllowed: boolean;
  description: string;
  restoreHunger?: number;
  restoreThirst?: number;
  restoreHp?: number;
  restoreOxygen?: number;
  restoreStamina?: number;
}

export interface ItemStack {
  itemId: ItemId;
  qty: number;
}

export type GearKind = 'hook' | 'oxygen' | 'weapon' | 'securePod';

export interface PlayerGear {
  hookLevel: 1 | 2 | 3;
  oxygenLevel: 1 | 2 | 3;
  weaponLevel: 1 | 2 | 3;
  securePodSlots: 0 | 1 | 2 | 3;
  durability: number;
  maxDurability: number;
}

export interface PlayerVitals {
  hp: number;
  maxHp: number;
  hunger: number;
  maxHunger: number;
  thirst: number;
  maxThirst: number;
  stamina: number;
  maxStamina: number;
  oxygen: number;
  maxOxygen: number;
}

export interface PlayerInventory {
  maxSlots: number;
  maxWeightKg: number;
  backpack: ItemStack[];
  securePod: ItemStack[];
}

export type BuildingKind =
  | 'water_purifier'
  | 'fishing_net'
  | 'crop_planter'
  | 'salt_rack'
  | 'storage_chest'
  | 'gear_bench'
  | 'respawn_beacon'
  | 'defense_turret';

export interface RaftTile {
  gx: number;
  gz: number;
  tier: 1 | 2;
  hp: number;
  maxHp: number;
}

export interface PlacedBuilding {
  uid: string;
  kind: BuildingKind;
  gx: number;
  gz: number;
  level: 1 | 2 | 3;
  rotation: 0 | 90 | 180 | 270;
  progressSec: number;
  readyQty: number;
  hp: number;
  maxHp: number;
}

export interface ShelterState {
  roomCode: string;
  worldTimeSec: number;
  weatherPhase: WeatherPhase;
  weatherTimerSec: number;
  tiles: RaftTile[];
  buildings: PlacedBuilding[];
  storage: ItemStack[];
  nextUid: number;
  tutorialStep: number;
  tutorialDone: boolean;
  totalRaidsCompleted: number;
  totalExtractedValue: number;
}

export type WeatherPhase = 'CLEAR' | 'STORM_WARNING' | 'STORM_ACTIVE';
export type PirateTier = 1 | 2 | 3;
export type PirateAiState = 'PATROL' | 'DETECT' | 'CHASE' | 'ATTACK' | 'RETURN';

export interface ReturnBeaconState {
  teamId: string;
  name: string;
  x: number;
  z: number;
  safeRadius: number;
  interactRadius: number;
  color: string;
}

export type LootBandId = 0 | 1 | 2 | 3;

export interface WorldLootNode {
  uid: string;
  itemId: ItemId;
  qty: number;
  x: number;
  y: number;
  z: number;
  band: LootBandId;
  rarity: ItemRarity;
  collected: boolean;
}

export interface WorldLootBag {
  uid: string;
  ownerName: string;
  x: number;
  y: number;
  z: number;
  items: ItemStack[];
  ttlSec: number;
}

export interface HookSimState {
  active: boolean;
  returning: boolean;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  dist: number;
  latchedNodeUid: string | null;
}

export interface ProjectileState {
  uid: string;
  ownerId: string;
  teamId: string;
  isPirate: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  damage: number;
  ttlSec: number;
}

export interface PirateState {
  uid: string;
  tier: PirateTier;
  name: string;
  aiState: PirateAiState;
  x: number;
  z: number;
  homeX: number;
  homeZ: number;
  vx: number;
  vz: number;
  facingAngle: number;
  hp: number;
  maxHp: number;
  targetPlayerId: string | null;
  attackCooldownSec: number;
  stateTimerSec: number;
}

export type AvatarStyleId = 'orange_diver' | 'cyan_ranger' | 'lime_tinker';

export interface PlayerSimState {
  playerId: string;
  teamId: string;
  name: string;
  avatar: AvatarStyleId;
  isBot?: boolean;
  alive: boolean;
  extracted: boolean;
  inWater: boolean;
  aboardBoat?: boolean;
  boatX?: number;
  boatZ?: number;
  boatFacing?: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  facingAngle: number;
  vitals: PlayerVitals;
  gear: PlayerGear;
  inventory: PlayerInventory;
  hook: HookSimState;
  fireCooldownSec: number;
  attackCooldownSec: number;
  extractionProgressSec: number;
  spawnProtectionSec: number;
  lastDamagerId: string | null;
  lastDeathReason: string | null;
}

export type GameMode = 'LOBBY' | 'SHELTER' | 'SEA_RAID';

export interface RoomMemberInfo {
  playerId: string;
  name: string;
  teamId: string;
  avatar: AvatarStyleId;
  online: boolean;
  mode: GameMode;
  readyForRaid: boolean;
  shelterX: number;
  shelterZ: number;
  facingAngle: number;
  weaponLevel: 1 | 2 | 3;
}

export interface RaidResultSummary {
  raidId: string;
  outcome: 'EXTRACTED' | 'DIED' | 'TIMEOUT';
  reason: string;
  extractedItems: ItemStack[];
  securedItems: ItemStack[];
  lostItems: ItemStack[];
  totalValue: number;
  durabilityLost: number;
  durationSec: number;
}

export interface SeaRaidSnapshot {
  raidId: string;
  tick: number;
  timeRemainingSec: number;
  worldTimeSec: number;
  daylight: number;
  weatherPhase: WeatherPhase;
  weatherTimerSec: number;
  stormIntensity: number;
  mapHalfSize: number;
  beacons: ReturnBeaconState[];
  players: PlayerSimState[];
  lootNodes: WorldLootNode[];
  lootBags: WorldLootBag[];
  pirates: PirateState[];
  projectiles: ProjectileState[];
}

export interface AuthoritativeWorldSnapshot {
  protocolVersion: number;
  serverTimeMs: number;
  tick: number;
  roomCode: string;
  youPlayerId: string;
  youTeamId: string;
  mode: GameMode;
  lastAckInputSeq: number;
  members: RoomMemberInfo[];
  shelter: ShelterState;
  selfGear: PlayerGear;
  selfVitals: PlayerVitals;
  selfInventory: PlayerInventory;
  selfPos: { x: number; y: number; z: number; vx: number; vz: number; facingAngle: number };
  raid: SeaRaidSnapshot | null;
}

export interface ClientInputState {
  seq: number;
  moveX: number;
  moveZ: number;
  diveDelta: number;
  sprint: boolean;
  extractHold: boolean;
}
