import type { LampVariety } from './config/lamps.ts';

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
  | 'oxygen_canister'
  | 'glow_fish'
  | 'sealed_crate'
  | 'filter_core'
  | 'industrial_core'
  | 'pearl';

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

export type GearKind = 'hook' | 'oxygen' | 'weapon' | 'securePod' | 'boat';

export interface PlayerGear {
  hookLevel: 1 | 2 | 3;
  oxygenLevel: 1 | 2 | 3;
  weaponLevel: 1 | 2 | 3;
  securePodSlots: 0 | 1 | 2 | 3;
  boatLevel?: 1 | 2 | 3 | 4;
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
  | 'camp_core'
  | 'dormitory'
  | 'water_purifier'
  | 'sea_purifier'
  | 'fishing_net'
  | 'crop_planter'
  | 'salt_rack'
  | 'storage_chest'
  | 'gear_bench'
  | 'respawn_beacon'
  | 'defense_turret'
  | 'golden_toilet'
  | 'puffer_oxygen'
  | 'fish_farm'
  | 'megaphone'
  | 'pedal_generator'
  | 'eel_generator'
  | 'lightning_rod'
  | 'wok_radar'
  | 'jellyfish_lamp'
  | 'sponge_filter'
  | 'crab_salvage'
  | 'oyster_farm'
  | 'otter_repair'
  | 'snap_cannon';

/** Four modular 1x1 defensive walls from the fence-design sheet, and the living coral breakwater. */
export type WallKind =
  | 'scrap_seawall'
  | 'barrel_wall'
  | 'spike_fortress'
  | 'water_boom'
  | 'coral_wall';

/**
 * `deck_full` blocks a whole deck cell, `deck_half` is a thin upright wall standing on the
 * outer half of a deck cell (the inner half stays walkable), `water_cell` floats on the open
 * ocean in front of the deck and never takes deck space.
 */
export type WallFootprint = 'deck_full' | 'deck_half' | 'water_cell';

export interface RaftTile {
  gx: number;
  gz: number;
  tier: 1 | 2 | 3;
  hp: number;
  maxHp: number;
}

/** Machine running state used by the first-run water purifier loop. */
export type MachineRunState = 'OFF' | 'STARTING' | 'RUNNING' | 'OUTPUT_FULL';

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
  /** Water purifier only: OFF -> STARTING -> RUNNING -> OUTPUT_FULL loop. */
  runState?: MachineRunState;
  /** Acid archer rust: turret cooldown penalty while >0. */
  rustedSec?: number;
  /** Pedal generator: at most three powered facilities wired to this generator. */
  linkedPowerUids?: string[];
  /** Frost whale freeze: production/server effects while >0. */
  frozenSec?: number;
  /** Remaining construction time; >0 means the facility is a construction site. */
  constructionSec?: number;
  constructionTotalSec?: number;
  builderCaptiveUid?: string | null;
  /** Jellyfish lamp only: which of the open varieties it is. */
  lampVariety?: LampVariety;
  /** Crab station only: pieces per bin (order of `CRAB_BINS`); together they are `readyQty`. */
  crabStock?: number[];
  /** Crab station only: trips that brought something home. The souvenirs on its shelf follow it. */
  crabTrips?: number;
  /**
   * Otter station only: what each worker is mending (`t:<gx>,<gz>`, `b:<uid>` or `w:<uid>`), null
   * while it has nothing to do. The otter's progress is `progressSec`, the pup's is `pupSec`.
   */
  repairTargets?: Array<string | null>;
  pupSec?: number;
}

/** Explicit first-run tutorial state machine (authoritative, persisted per room). */
export type TutorialStep =
  | 'AWAIT_LAUNCH'
  | 'AWAIT_FIRST_SALVAGE'
  | 'AWAIT_RETURN'
  | 'AWAIT_PURIFIER'
  | 'AWAIT_FIRST_WATER'
  | 'COMPLETE';

export type TutorialEvent =
  | { type: 'RAID_STARTED' }
  | { type: 'SALVAGE_STORED'; itemId: string; qty: number; source: 'HOOK' | 'PICKUP' | 'AUTO' }
  | { type: 'EXTRACTION_COMPLETED'; extractedQty: number }
  | { type: 'BUILDING_PLACED'; kind: string }
  | { type: 'ITEM_COLLECTED_FROM_BUILDING'; buildingKind: string; itemId: string; qty: number };

export interface TutorialState {
  step: TutorialStep;
  firstSalvageUid: string | null;
  completed: boolean;
  /** "Skip" only hides hints; it never grants items or unlocks. */
  hidden: boolean;
  /** First-water radio message is played once per room. */
  seenRadio: boolean;
}

export type FishSpeciesId =
  | 'striped_bream'
  | 'bottle_cap_puffer'
  | 'tin_can_tuna'
  | 'kelp_oil_belly'
  | 'volt_eel'
  | 'bulb_angler'
  | 'scrap_shark'
  | 'golden_koi_king';

export type FishRarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary' | 'threat';

export interface FishSpeciesConfig {
  id: FishSpeciesId;
  name: string;
  rarity: FishRarity;
  basePrice: number;
  meatYield: number;
  extraDrops: Array<{ itemId: ItemId; qty: number }>;
  /** Base farm draw weight (0 = not farmable). */
  weight: number;
  description: string;
  color: string;
}

export interface ShelterProgression {
  /** Account/shelter-wide captain level. */
  level: number;
  /** XP inside the current level. */
  xp: number;
  /** Lifetime XP, for the codex/stats. */
  totalXp: number;
  /** Big-camp tier: 1..5. Unlocks at captain levels 10/20/30/40. */
  campLevel: number;
}

export type UtilityLinkKind = 'power' | 'water';

export interface FacilityLink {
  id: string;
  kind: UtilityLinkKind;
  fromUid: string;
  toUid: string;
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
  tutorial: TutorialState;
  totalRaidsCompleted: number;
  totalExtractedValue: number;
  /** Edge barricades that do not occupy deck tiles. */
  barricades: RaftBarricadeState[];
  /** Modular defensive walls (deck blocks, half-cell upright walls, floating water obstacles). */
  walls: RaftWallState[];
  /** Point-to-point power/water utility connections between facilities. */
  links?: FacilityLink[];
  /** Island power grid: battery charge plus the risky 150% overload state. */
  power: ShelterPowerState;
  /** Captured pirates put to work on the raft. */
  captives: CaptiveState[];
  /** Idle captives dispatch themselves to salvage unless this is switched off. Defaults to on. */
  autoDispatch?: boolean;
  /** World time at which the next 喊话安抚 shout is allowed again. */
  sootheReadyAtSec?: number;
  /** Rotating NPC encounters: one active offer at a time. */
  npcEvents: ShelterNpcState;
  /** Lifetime fish-farm harvest counts for the fish codex. */
  fishCaught: Record<FishSpeciesId, number>;
  /** Captain level, XP and big-camp tier. */
  progression: ShelterProgression;
  /** Post-apocalyptic tower-defense wave state (fish raids + rogue waves). */
  defense: ShelterDefenseState;
}

export type NpcId = 'lao_sui' | 'tao_shen' | 'cen_jie' | 'a_wei';

export interface ShelterNpcState {
  /** Countdown until the next NPC walks up with an offer. */
  nextEventSec: number;
  activeEventId: string | null;
  activeRemainingSec: number;
  completed: number;
  lastEventId: string | null;
  /** Per-NPC questline progress: how many steps of that NPC have already been claimed. */
  questStep?: Partial<Record<NpcId, number>>;
}

export type ShelterDefensePhase = 'LOCKED' | 'PREP' | 'WAVE' | 'CLEAR';
export type ShelterFishKind =
  | 'darter'
  | 'mutant'
  | 'puffer'
  | 'armor'
  | 'shark'
  | 'storm_eel'
  | 'fog_angler'
  | HostileFishId;

export type HostileFishId =
  | 'chainsaw_sawfish'
  | 'mine_puffer'
  | 'acid_archerfish'
  | 'storm_manta'
  | 'vortex_swordfish'
  | 'frost_hail_whale';

export type FishAIState =
  | 'PATROL'
  | 'APPROACH'
  | 'CHASE'
  | 'TELEGRAPH'
  | 'ATTACK'
  | 'STUNNED'
  | 'DEAD';

export type MicroWeatherType = 'local_thundercloud' | 'waterspout' | 'frost_fog_hail';

export interface MicroWeatherZone {
  id: string;
  type: MicroWeatherType;
  x: number;
  z: number;
  radius: number;
  remainingSec: number;
  tickTimerSec: number;
  vx: number;
  vz: number;
}

export interface ShelterFishState {
  uid: string;
  kind: ShelterFishKind;
  x: number;
  y: number;
  z: number;
  angle: number;
  hp: number;
  maxHp: number;
  speed: number;
  targetGx: number;
  targetGz: number;
  biteCooldownSec: number;
  /** >0 right after a bite (renderer splash cue), counts down. */
  biteFlashSec: number;
  /** Physical body radius used to keep the fish outside the deck volume. */
  collisionRadius: number;
  attackKind:
    | 'bite'
    | 'ranged'
    | 'lunge'
    | 'ram'
    | 'saw'
    | 'explode'
    | 'acid'
    | 'lightning'
    | 'waterspout'
    | 'frost';
  /** >0 while the attack animation plays. */
  attackAnimSec: number;
  /** Hostile fish AI state machine. */
  aiState?: FishAIState;
  stateTimerSec?: number;
  /** Mine fuse / swordfish telegraph timer. */
  chargeSec?: number;
  /** Target building for acid/lightning, when applicable. */
  targetUid?: string | null;
  /**
   * Lv2 turret gust: `sec` > 0 while the fish is being blown back at (vx, vz) m/s. It ignores
   * further gusts until `immuneSec` has run out.
   */
  shove?: { vx: number; vz: number; sec: number; immuneSec: number };
  scale: number;
}

export interface ShelterDefenseShot {
  id: number;
  /** Turret that threw the stone, so the renderer can play its release animation. */
  fromUid?: string;
  /** Turret level that fired it: Lv1 lobbed junk stone, Lv2 wind gust, Lv3 tesla bolt. */
  level?: 1 | 2 | 3;
  fromX: number;
  fromY: number;
  fromZ: number;
  toX: number;
  toY: number;
  toZ: number;
  ageSec: number;
  /** Enemy beam (storm eel) rendered red instead of the turret's gold tracer. */
  hostile?: boolean;
  /** Optional per-attack tracer tint (acid green, frost blue, storm violet...). */
  color?: number;
  /** Enemy attack that fired a hostile shot, so the renderer can show the matching 3D model. */
  attackKind?: ShelterFishState['attackKind'];
  /** Lobbed-stone flight time; longer throws stay in the air longer. Defaults to 0.4s. */
  flightSec?: number;
  /** Apex height of the throw, scaled with distance. Defaults to a flat 0.35m. */
  arcHeight?: number;
  /** Turret stone still in the air: its damage settles when it lands, not when it is thrown. */
  targetUid?: string;
  /** Damage this stone deals to `targetUid` on landing. Absent for instant (manual/hostile) shots. */
  pendingDamage?: number;
  /** True once the stone has touched down and its payload was resolved. */
  landed?: boolean;
  /**
   * A snapping shrimp's jet (`fromUid` is the shrimp): `fish` pushes and hurts where it lands,
   * `swell` is the one it fires into a rogue wave and does nothing by itself.
   */
  snap?: 'fish' | 'swell';
  /** Lv3 bolt: the fish it jumped to after its mark, in order. Set when it lands. */
  chain?: Array<{ x: number; y: number; z: number }>;
}

export interface ShelterDefenseEvent {
  id: number;
  level: 'info' | 'warn' | 'danger' | 'success';
  text: string;
  ageSec: number;
}

export type BarricadeSide = 'N' | 'E' | 'S' | 'W';

export interface RaftBarricadeState {
  uid: string;
  gx: number;
  gz: number;
  side: BarricadeSide;
  hp: number;
  maxHp: number;
}

/**
 * One placed modular wall. `side` is the direction the wall faces: for deck walls it points at
 * the open ocean it guards, for floating water obstacles it points back at the deck it is moored
 * to. `gx/gz` is the deck cell (deck walls) or the water cell (water obstacles).
 */
export interface RaftWallState {
  uid: string;
  kind: WallKind;
  gx: number;
  gz: number;
  side: BarricadeSide;
  level: 1 | 2 | 3;
  hp: number;
  maxHp: number;
  /** Coral only: eaten down to its frame. It stops nothing until enough has grown back. */
  broken?: boolean;
  /** Coral only: seconds until it starts to grow again. Absent while it is growing or whole. */
  restSec?: number;
}

export interface ShelterWallHit {
  uid: string;
  ageSec: number;
}

/** A facility that caught fire while the grid runs in 150% overload. */
export interface ShelterBuildingFire {
  uid: string;
  ageSec: number;
}

/**
 * Island power grid. Generators charge the battery; the overload switch trades durability for
 * +50% generator output and +50% turret fire rate / damage, setting a random powered facility
 * on fire every few seconds.
 */
export interface ShelterPowerState {
  charge: number;
  overload: boolean;
  overloadSec: number;
  nextFireSec: number;
  fires: ShelterBuildingFire[];
  /** Lifetime kWh-ish counter for stats/debug. */
  totalGenerated: number;
  /** Countdown to the next storm lightning strike (Module 4). */
  nextLightningSec: number;
  /** Monotonic counter so clients can trigger one bolt FX per strike. */
  lightningSeq: number;
  /** Strike target world position (metres). */
  lightningX: number;
  lightningZ: number;
  lightningTargetUid: string | null;
}

export type CaptiveWorkKind =
  | 'pedal_generator'
  | 'water_purifier'
  | 'salvage'
  | 'construction'
  | 'auto_harvest'
  | 'maintenance'
  | 'turret_gunner';

export type CaptiveGender = 'male' | 'female';
export type CaptiveSpecialty = 'defense' | 'construction' | 'exploration' | 'technology';
export type CaptiveDisease = 'flu' | 'gastro' | 'scurvy';

/** A captured pirate forced to work the raft (the "black-hearted boss" loop). */
export interface CaptiveState {
  uid: string;
  name: string;
  gender?: CaptiveGender;
  tier: PirateTier;
  morale: number;
  hunger: number;
  stamina?: number;
  intelligence?: number;
  specialty?: CaptiveSpecialty;
  health?: number;
  disease?: CaptiveDisease | null;
  diseaseSec?: number;
  assignmentUid: string | null;
  workKind: CaptiveWorkKind | null;
  /** Salvage job accumulator. */
  salvageProgressSec?: number;
  /** True when the current salvage job was self-dispatched by an idle captive, not ordered. */
  autoSalvage?: boolean;
  /** True when the player explicitly put the captive on standby; auto-dispatch skips it. */
  standby?: boolean;
  capturedAtSec: number;
}

export interface ShelterTileHit {
  gx: number;
  gz: number;
  ageSec: number;
}

export interface ShelterDefenseState {
  phase: ShelterDefensePhase;
  /** Current/next wave number: 0 during the first prep. */
  wave: number;
  prepSec: number;
  clearHoldSec: number;
  fish: ShelterFishState[];
  shots: ShelterDefenseShot[];
  /** Fish the player marked for focus fire: turrets lock it first and hit it harder. */
  focusUid: string | null;
  events: ShelterDefenseEvent[];
  surgeTimerSec: number;
  surgeWarnSec: number;
  surgeSeq: number;
  kills: number;
  wavesCleared: number;
  /** 0-100 average raft deck integrity shown on the HUD. */
  integrity: number;
  /** Recently attacked deck tiles (for the floating durability bars). */
  tileHits: ShelterTileHit[];
  /** Recently damaged defensive walls (for their floating durability bars). */
  wallHits: ShelterWallHit[];
  nextEventId: number;
  nextShotId: number;
  nextFishId: number;
  /** Recent zero-durability shatter bursts (world position + age). */
  shatters: ShelterShatterFx[];
  nextShatterId: number;
  /** Boss-local weather zones: thundercloud, waterspout, frost fog. */
  microWeather: MicroWeatherZone[];
  nextMicroWeatherId: number;
}

export interface ShelterShatterFx {
  id: number;
  x: number;
  z: number;
  kind: 'tile' | 'wall' | 'building' | 'barricade';
  color: string;
  ageSec: number;
}

export type WeatherPhase = 'CLEAR' | 'STORM_WARNING' | 'STORM_ACTIVE';
export type PirateTier = 1 | 2 | 3;
export type PirateFaction = 'salt_crew' | 'rust_fleet';
export type PirateAiState = 'PATROL' | 'DETECT' | 'CHASE' | 'ATTACK' | 'RETURN' | 'STUNNED';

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
  targetX: number;
  targetY: number;
  targetZ: number;
  speed: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  dist: number;
  latchedNodeUid: string | null;
  /** Debug/snapshot helper for the playtest inspector. */
  targetUid?: string | null;
}

export interface ProjectileState {
  uid: string;
  ownerId: string;
  teamId: string;
  isPirate: boolean;
  /** Pirate projectile faction; pirate boats never damage their own faction. */
  faction?: PirateFaction;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  damage: number;
  ttlSec: number;
  /** Weapon level of a player shot (render only: picks the Lv1–3 projectile model). */
  level?: 1 | 2 | 3;
}

export interface PirateState {
  uid: string;
  tier: PirateTier;
  name: string;
  faction: PirateFaction;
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
  /** Rival pirate boat id when the two sea factions skirmish. */
  targetPirateUid?: string | null;
  /** Big-camp difficulty multiplier baked in at spawn. */
  powerMult?: number;
  attackCooldownSec: number;
  stateTimerSec: number;
  /** >0 while the pirate splashes in the water, stunned and hook-capturable. */
  stunSec?: number;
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
  /** Salvage boat hull durability (float bar over every boat). */
  boatHp?: number;
  boatMaxHp?: number;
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
  /** Brief visual pulse after a circular salvage grab (seconds remaining). */
  grabFlashSec?: number;
  /** Temporary speed boost after tossing cargo to a shark (seconds remaining). */
  jettisonBoostSec?: number;
  /** Active boat turbo boost duration remaining (seconds). */
  boatBoostSec?: number;
  /** Remaining cooldown before boat turbo boost can fire again (seconds). */
  boatBoostCooldownSec?: number;
  /** Active sonar pulse highlight duration remaining (seconds). */
  sonarPulseSec?: number;
  /** Remaining cooldown before boat sonar pulse can fire again (seconds). */
  sonarCooldownSec?: number;
  /** Internal cooldown between hull-ramming impacts while turbo boosting. */
  boatRamCooldownSec?: number;
  fireCooldownSec: number;
  attackCooldownSec: number;
  extractionProgressSec: number;
  /** Set once when the extraction channel resolves, so it can only settle once. */
  extractionResolved?: boolean;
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
  /** Latest quick tactical phrase / emote while its bubble is still up. */
  quickChat?: { phraseId: string; seq: number; ageSec: number };
}

export type SeaPoiKind = 'sunken_store' | 'cargo_barge' | 'pirate_wreck';

export interface SeaPoiState {
  uid: string;
  kind: SeaPoiKind;
  name: string;
  x: number;
  z: number;
  radius: number;
  looted: boolean;
  progressSec: number;
  channelRequiredSec: number;
  rewardHint: string;
}

export type RaidBountyKind =
  | 'salvage_qty'
  | 'rare_loot'
  | 'kill_threat'
  | 'open_poi'
  | 'capture_pirate';

export interface RaidBountyState {
  id: string;
  npcId: NpcId;
  title: string;
  kind: RaidBountyKind;
  target: number;
  progress: number;
  completed: boolean;
  rewardItemId: ItemId;
  rewardQty: number;
  rewardXp: number;
}

export type RaidPingKind = 'loot' | 'danger' | 'extract' | 'help';

export interface RaidPingState {
  uid: string;
  playerId: string;
  playerName: string;
  teamId: string;
  kind: RaidPingKind;
  label: string;
  x: number;
  z: number;
  ttlSec: number;
}

/** Battle-report letter grade for one finished raid. */
export type RaidRating = 'S' | 'A' | 'B' | 'C' | 'D';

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
  bountyRewards?: Array<{ title: string; itemId: ItemId; qty: number; xp: number }>;
  /** True when the player bailed out with the emergency evac (backpack dumped on purpose). */
  emergency?: boolean;
  /** Kills during the raid, shown on the battle report. */
  kills?: { pirates: number; sharks: number };
  /** Items salvaged into the backpack during the raid. */
  salvageQty?: number;
  /** Value of the cargo that stayed on the sea. */
  lostValue?: number;
  /** Banked value minus lost value. */
  netValue?: number;
  /** Battle-report score and letter grade. */
  score?: number;
  rating?: RaidRating;
  /** One-line highlights shown on the battle report. */
  highlights?: string[];
}

export interface SeaRaidSnapshot {
  raidId: string;
  seed: number;
  /** First-run teaching raid: fixed starter loot + first-90s pirate protection. */
  teaching: boolean;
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
  /** Large sharks that chase overloaded salvage boats. */
  sharks: SeaSharkState[];
  projectiles: ProjectileState[];
  /** 垃圾潮 window: doubled flotsam + sealed-crate bias. */
  trashTide: boolean;
  trashTideSec: number;
  /** 0..1 fog bank strength; captain radar reveals hidden pirates. */
  fogIntensity: number;
  /** The team's raft has a 旧锅盖雷达, so fog no longer hides pirate boats. */
  radarOwned: boolean;
  /** High-value sea landmarks to pry/channel during non-teaching raids. */
  pois?: SeaPoiState[];
  /** Per-raid NPC bounty contracts settled upon extraction. */
  bounties?: RaidBountyState[];
  /** Team tactical pings visible in 3D and HUD. */
  pings?: RaidPingState[];
  /**
   * Content signature of `lootNodes` + `pois`. A transport may omit both lists while the
   * signature is unchanged and refill them from the last full payload.
   */
  staticsSig?: number;
}

/** A large shark circling/chasing salvage boats; jettisoned cargo makes it feed. */
export interface SeaSharkState {
  uid: string;
  x: number;
  z: number;
  angle: number;
  state: 'PATROL' | 'CHASE' | 'FEED';
  targetPlayerId: string | null;
  feedX: number;
  feedZ: number;
  feedSec: number;
  biteCooldownSec: number;
  hp: number;
  maxHp: number;
  vx: number;
  vz: number;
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
  /**
   * Monotonic per-room counter of structural shelter changes; the per-tick fields travel in the
   * hot payload and never bump it (see protocol/snapshotWire.ts).
   */
  shelterVersion?: number;
  selfGear: PlayerGear;
  /** Hook Lv.2 upgrade entry unlocked after the first purifier water is collected (P1-6). */
  unlockedHookLv2: boolean;
  selfVitals: PlayerVitals;
  selfInventory: PlayerInventory;
  selfPos: { x: number; y: number; z: number; vx: number; vz: number; facingAngle: number };
  /** True while the local survivor is resting inside the base camp. */
  sleepingInCamp?: boolean;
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

/** Read-only diagnostic snapshot exposed on the browser global __GAME__ for playtest automation. */
export interface PlaytestSnapshot {
  mode: string;
  tick: number;
  seed: number | null;
  paused: boolean;
  player: {
    x: number;
    y: number;
    z: number;
    aboardBoat: boolean;
    inWater: boolean;
    hp: number;
    thirst: number;
    hunger: number;
    oxygen: number;
  } | null;
  input: { moveX: number; moveZ: number; diveDelta: number; extractHold: boolean };
  extraction: { inRange: boolean; progressSec: number; resolved: boolean };
  tutorial: { step: string; firstSalvageUid: string | null; completed: boolean; hidden: boolean };
  hook: { active: boolean; returning: boolean; targetUid: string | null; latchedNodeUid: string | null };
  inventory: ItemStack[];
  storage: ItemStack[];
  buildings: Array<{ uid: string; kind: string; state: string; progressSec: number; readyQty: number }>;
  diagnostics: {
    webglActive: boolean;
    drawCalls: number;
    lastRenderError: string | null;
    camera?: { x: number; y: number; z: number };
  };
}
