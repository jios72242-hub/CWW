import { evaluateDistanceLootBand, SEA_MAP_CONFIG } from '../config/lootTables.ts';
import {
  MULTIPLAYER_CONFIG,
  PIRATE_CAPTURE_CONFIG,
  PIRATE_SPAWN_CONFIG,
  SHARK_CONFIG,
  STORM_CONFIG
} from '../config/threatsAndWeather.ts';
import {
  BOAT_CONFIG,
  BOAT_LOAD_CONFIG,
  DIVING_CONFIG,
  FIRST_RUN_CONFIG,
  GEAR_CONFIG,
  SALVAGE_CONFIG,
  TIME_CONFIG,
  boatTierConfig,
  evaluateDaylight
} from '../config/timeAndSurvival.ts';
import { ITEMS } from '../config/items.ts';
import { SeededRng } from '../rng.ts';
import type {
  ClientInputState,
  ItemId,
  ItemStack,
  PirateTier,
  PlayerSimState,
  ProjectileState,
  RaidBountyKind,
  RaidBountyState,
  RaidPingKind,
  RaidPingState,
  ReturnBeaconState,
  SeaPoiKind,
  SeaPoiState,
  SeaRaidSnapshot,
  SeaSharkState,
  WorldLootNode
} from '../types.ts';
import {
  addItemToBackpack,
  calcBoatLoad,
  calcOverloadSpeedMultiplier,
  calcStacksValue,
  removeItemFromStacks,
  resolveDeathDrop
} from './inventory.ts';
import { createPirateLootBag, spawnPirateInSea, stepPiratesAi } from './pirateAi.ts';
import { stepPlayerVitals } from './survivalSim.ts';

export interface RaidNotice {
  teamId?: string;
  playerId?: string;
  level: 'info' | 'warn' | 'danger' | 'success';
  text: string;
}

/** Flotsam basics float on the surface; everything else needs a dive or a deep hook. */
const SURFACE_LOOT_IDS = new Set([
  'driftwood',
  'polymer_scrap',
  'raw_fish',
  'sea_greens',
  'water_pouch',
  'seed_pack',
  'salted_fish',
  'dried_fish'
]);

export interface RaidCompletionEvent {
  playerId: string;
  outcome: 'EXTRACTED' | 'DIED' | 'TIMEOUT';
  reason: string;
  extractedItems: ItemStack[];
  securedItems: ItemStack[];
  lostItems: ItemStack[];
  totalValue: number;
  durabilityLost: number;
  durationSec: number;
  /** True when the player bailed out through the emergency evac. */
  emergency?: boolean;
}

/** A stunned pirate successfully hooked out of the water; the server turns it into a captive. */
export interface RaidCaptureEvent {
  playerId: string;
  teamId: string;
  pirateName: string;
  tier: PirateTier;
}

export interface SeaRaidRuntime {
  snapshot: SeaRaidSnapshot;
  rng: SeededRng;
  uidCounter: number;
  lootRespawnTimerSec: number;
  pirateRespawnTimerSec: number;
  sharkRespawnTimerSec: number;
  elapsedSec: number;
  trashTideAnnounced: boolean;
  botTargetNodes: Map<string, string>;
  teamExtractionSpeedMult: Map<string, number>;
  stormWarned: boolean;
  stormStarted: boolean;
  /** Remaining first-run pirate protection (seconds); 0 for normal raids. */
  teachingProtectSec: number;
  /** Big-camp difficulty multiplier used for respawned pirates. */
  enemyPowerMult: number;
  /** Captures produced this tick, drained by the authoritative core into shelter captives. */
  capturedPirates: RaidCaptureEvent[];
  /** Per-player raid tallies (kills + salvage) that feed the post-raid battle report. */
  stats: Map<string, { pirates: number; sharks: number; salvageQty: number }>;
  /** Players who pressed the emergency evac button; resolved on the next tick. */
  pendingEvac: Set<string>;
}

/** Unit vector pointing from the map center towards a beacon (i.e. away from the beacon). */
export function outwardDirectionFromBeacon(beacon: { x: number; z: number }): { x: number; z: number } {
  const len = Math.hypot(beacon.x, beacon.z);
  if (len < 1e-6) return { x: 0, z: -1 };
  return { x: beacon.x / len, z: beacon.z / len };
}

const TEAM_COLORS = ['#22c55e', '#38bdf8', '#f59e0b', '#a855f7', '#fb7185', '#facc15'];

function allocUid(runtime: SeaRaidRuntime, prefix: string): string {
  return `${prefix}_${runtime.uidCounter++}`;
}

const POI_TEMPLATES: ReadonlyArray<{
  kind: SeaPoiKind;
  name: string;
  dist: number;
  rewardHint: string;
  drops: ItemId[];
}> = [
  {
    kind: 'sunken_store',
    name: '沉没便利店屋顶',
    dist: 145,
    rewardHint: '密封箱 / 净水滤芯',
    drops: ['sealed_crate', 'filter_core', 'water_pouch', 'copper_coil']
  },
  {
    kind: 'cargo_barge',
    name: '漂流集装箱驳船',
    dist: 185,
    rewardHint: '铜线圈 / 钛合构件',
    drops: ['copper_coil', 'titanium_frame', 'scrap_alloy', 'sealed_crate']
  },
  {
    kind: 'pirate_wreck',
    name: '海盗交火残骸堆',
    dist: 220,
    rewardHint: '沉船秘匣 / 蓝图芯片',
    drops: ['treasure_cask', 'blueprint_chip', 'titanium_frame', 'sealed_crate']
  }
];

const BOUNTY_TEMPLATES: ReadonlyArray<Omit<RaidBountyState, 'progress' | 'completed'>> = [
  {
    id: 'bounty_salvage',
    npcId: 'lao_sui',
    title: '老隋托运：打捞 6 件物资',
    kind: 'salvage_qty',
    target: 6,
    rewardItemId: 'scrap_alloy',
    rewardQty: 4,
    rewardXp: 24
  },
  {
    id: 'bounty_rare',
    npcId: 'tao_shen',
    title: '陶婶急单：捞取 2 件稀有/深海货',
    kind: 'rare_loot',
    target: 2,
    rewardItemId: 'med_gel',
    rewardQty: 2,
    rewardXp: 28
  },
  {
    id: 'bounty_threat',
    npcId: 'cen_jie',
    title: '岑姐清场：击沉 1 艘海盗或击杀鲨鱼',
    kind: 'kill_threat',
    target: 1,
    rewardItemId: 'copper_coil',
    rewardQty: 3,
    rewardXp: 32
  },
  {
    id: 'bounty_poi',
    npcId: 'a_wei',
    title: '阿蔚勘探：撬开 1 处海域地标',
    kind: 'open_poi',
    target: 1,
    rewardItemId: 'titanium_frame',
    rewardQty: 2,
    rewardXp: 35
  },
  {
    id: 'bounty_capture',
    npcId: 'lao_sui',
    title: '老隋抓丁：钩捕 1 名落水海盗',
    kind: 'capture_pirate',
    target: 1,
    rewardItemId: 'sealed_crate',
    rewardQty: 1,
    rewardXp: 40
  }
];

function advanceRaidBounty(
  runtime: SeaRaidRuntime,
  kind: RaidBountyKind,
  amount: number,
  notices: RaidNotice[]
): void {
  const bounties = runtime.snapshot.bounties;
  if (!bounties || amount <= 0) return;
  for (const b of bounties) {
    if (b.completed || b.kind !== kind) continue;
    b.progress = Math.min(b.target, b.progress + amount);
    if (b.progress >= b.target) {
      b.completed = true;
      notices.push({
        level: 'success',
        text: `📋 悬赏完成【${b.title}】！安全撤离后将发放 ${ITEMS[b.rewardItemId].name}×${b.rewardQty}！`
      });
    }
  }
}

/** Per-player raid tallies (kills + salvage) that feed the post-raid battle report. */
function raidStats(
  runtime: SeaRaidRuntime,
  playerId: string
): { pirates: number; sharks: number; salvageQty: number } {
  let st = runtime.stats.get(playerId);
  if (!st) {
    st = { pirates: 0, sharks: 0, salvageQty: 0 };
    runtime.stats.set(playerId, st);
  }
  return st;
}

function recordSalvageBounties(
  runtime: SeaRaidRuntime,
  playerId: string,
  itemId: ItemId,
  qty: number,
  notices: RaidNotice[]
): void {
  if (qty <= 0) return;
  raidStats(runtime, playerId).salvageQty += qty;
  advanceRaidBounty(runtime, 'salvage_qty', qty, notices);
  const rarity = ITEMS[itemId]?.rarity;
  if (rarity === 'rare' || rarity === 'epic') {
    advanceRaidBounty(runtime, 'rare_loot', qty, notices);
  }
}

function spawnSeaPois(runtime: SeaRaidRuntime): SeaPoiState[] {
  const pois: SeaPoiState[] = [];
  const beacons = runtime.snapshot.beacons;
  for (let i = 0; i < POI_TEMPLATES.length; i++) {
    const tpl = POI_TEMPLATES[i];
    let bestX = Math.cos(i * 2.1) * tpl.dist;
    let bestZ = Math.sin(i * 2.1) * tpl.dist;
    for (let attempt = 0; attempt < 16; attempt++) {
      const ang = runtime.rng.range(0, Math.PI * 2);
      const cx = Math.round(Math.cos(ang) * tpl.dist);
      const cz = Math.round(Math.sin(ang) * tpl.dist);
      const farEnough = beacons.every((b) => Math.hypot(cx - b.x, cz - b.z) >= 105);
      const clearOfOtherPoi = pois.every((p) => Math.hypot(cx - p.x, cz - p.z) >= 85);
      if (farEnough && clearOfOtherPoi) {
        bestX = cx;
        bestZ = cz;
        break;
      }
    }
    pois.push({
      uid: allocUid(runtime, 'poi'),
      kind: tpl.kind,
      name: tpl.name,
      x: bestX,
      z: bestZ,
      radius: 9.5,
      looted: false,
      progressSec: 0,
      channelRequiredSec: 5.5,
      rewardHint: tpl.rewardHint
    });
  }
  return pois;
}

function pickRaidBounties(rng: SeededRng): RaidBountyState[] {
  const pool = [...BOUNTY_TEMPLATES];
  const picked: RaidBountyState[] = [];
  while (picked.length < 2 && pool.length > 0) {
    const idx = Math.floor(rng.range(0, pool.length)) % pool.length;
    const [tpl] = pool.splice(idx, 1);
    picked.push({ ...tpl, progress: 0, completed: false });
  }
  return picked;
}

export function spawnLootNodesForSea(
  runtime: SeaRaidRuntime,
  desiredMaxNodes: number
): void {
  const { lootNodes, beacons, players } = runtime.snapshot;

  // Prune collected items and very distant uncollected nodes when streaming across unbounded sea
  const activeHumans = players.filter((p) => p.alive && !p.extracted && !p.isBot);
  if (activeHumans.length > 0 && lootNodes.length >= desiredMaxNodes * 0.85) {
    for (let i = lootNodes.length - 1; i >= 0; i--) {
      const n = lootNodes[i];
      if (n.collected) {
        lootNodes.splice(i, 1);
        continue;
      }
      const nearAny = activeHumans.some((p) => Math.hypot(n.x - p.x, n.z - p.z) <= 260);
      if (!nearAny) {
        lootNodes.splice(i, 1);
      }
    }
  }

  const liveNodes = lootNodes.filter((n) => !n.collected);
  if (liveNodes.length >= desiredMaxNodes) return;

  const step = SEA_MAP_CONFIG.lootSampleStepMeters;
  const limit = SEA_MAP_CONFIG.halfSize;

  // Build candidate coordinates: base sea grid + dynamic radial rings around active sailing players
  const candidates: Array<{ x: number; z: number }> = [];
  if (activeHumans.length > 0) {
    for (const p of activeHumans) {
      for (let i = 0; i < 42; i++) {
        const ang = runtime.rng.range(0, Math.PI * 2);
        const dist = runtime.rng.range(24, 140);
        candidates.push({
          x: p.x + Math.cos(ang) * dist,
          z: p.z + Math.sin(ang) * dist
        });
      }
    }
  }

  for (let gx = -limit; gx <= limit; gx += step) {
    for (let gz = -limit; gz <= limit; gz += step) {
      candidates.push({
        x: gx + runtime.rng.range(-step * 0.35, step * 0.35),
        z: gz + runtime.rng.range(-step * 0.35, step * 0.35)
      });
    }
  }

  // Shuffle deterministically
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = runtime.rng.int(0, i);
    const tmp = candidates[i];
    candidates[i] = candidates[j];
    candidates[j] = tmp;
  }

  let count = liveNodes.length;
  for (const c of candidates) {
    if (count >= desiredMaxNodes) break;
    const bandEval = evaluateDistanceLootBand(c.x, c.z, beacons);
    const density = Math.min(
      1,
      bandEval.config.densityProb * (runtime.snapshot.trashTide ? 1.8 : 1)
    );
    if (runtime.rng.next() > density) continue;

    // Keep spacing light so clusters feel bountiful without stacking on the exact same pixel
    const tooClose = liveNodes.some((n) => Math.hypot(n.x - c.x, n.z - c.z) < 6);
    if (tooClose) continue;

    let entry = runtime.rng.pickWeighted(bandEval.config.entries);
    // 垃圾潮 pushes sealed crates into the flotsam field.
    if (
      runtime.snapshot.trashTide &&
      bandEval.band >= 2 &&
      runtime.rng.next() < 0.18
    ) {
      entry = { itemId: 'sealed_crate', minQty: 1, maxQty: 1, weight: 1, minDepth: 12, maxDepth: 26 };
    }
    // Valuable salvage must be meaningfully below the surface; surface grabbing is for junk.
    const VALUABLE_MIN_DEPTH: Record<string, number> = {
      copper_coil: 8,
      filter_core: 10,
      oxygen_canister: 10,
      titanium_frame: 16,
      blueprint_chip: 16,
      sealed_crate: 12,
      treasure_cask: 18,
      abyssal_core: 26
    };
    // Flotsam basics bob on the surface; real salvage lies below and needs a dive/hook.
    const rolledDepth = runtime.rng.range(entry.minDepth, entry.maxDepth);
    const depth = SURFACE_LOOT_IDS.has(entry.itemId)
      ? 0
      : -Math.max(rolledDepth, VALUABLE_MIN_DEPTH[entry.itemId] ?? 2);
    const qty = runtime.rng.int(entry.minQty, entry.maxQty);
    const node: WorldLootNode = {
      uid: allocUid(runtime, 'loot'),
      itemId: entry.itemId,
      qty,
      x: Math.round(c.x * 10) / 10,
      y: Math.round(depth * 10) / 10,
      z: Math.round(c.z * 10) / 10,
      band: bandEval.band,
      rarity:
        entry.itemId === 'abyssal_core'
          ? 'epic'
          : entry.itemId === 'titanium_frame' ||
              entry.itemId === 'blueprint_chip' ||
              entry.itemId === 'treasure_cask'
            ? 'rare'
            : entry.itemId === 'copper_coil' ||
                entry.itemId === 'seed_pack' ||
                entry.itemId === 'salted_fish' ||
                entry.itemId === 'med_gel' ||
                entry.itemId === 'oxygen_canister'
              ? 'uncommon'
              : 'common',
      collected: false
    };
    lootNodes.push(node);
    liveNodes.push(node);
    count++;
  }
}

/** First-run teaching raids get three fixed, retryable starter nodes (P1-2). */
function teachingSpawnDirection(beacon: { x: number; z: number }): { x: number; z: number } {
  const outward = outwardDirectionFromBeacon(beacon);
  // Blend away-from-beacon with the portrait camera's forward direction so the first
  // salvage is visible immediately instead of spawning behind the initial camera.
  const x = outward.x * 0.35;
  const z = outward.z * 0.35 - 0.65;
  const len = Math.max(1e-6, Math.hypot(x, z));
  return { x: x / len, z: z / len };
}

export function spawnTeachingStarterLoot(runtime: SeaRaidRuntime): void {
  if (!runtime.snapshot.teaching) return;
  const beacon = runtime.snapshot.beacons[0];
  if (!beacon) return;
  const dir = teachingSpawnDirection(beacon);
  const spawnOffsetX = dir.x * FIRST_RUN_CONFIG.spawnDistanceMeters;
  for (const [idx, entry] of FIRST_RUN_CONFIG.starterLoot.entries()) {
    // Keep the configured radial distances, but place the teaching chain on the portrait
    // camera's centre line. Every node is visibly ahead of the player on first launch.
    const x = Math.round((beacon.x + spawnOffsetX) * 10) / 10;
    const forwardZ = Math.sqrt(Math.max(1, entry.distanceMeters ** 2 - spawnOffsetX ** 2));
    const z = Math.round((beacon.z - forwardZ) * 10) / 10;
    const alreadyThere = runtime.snapshot.lootNodes.some(
      (n) => !n.collected && n.itemId === entry.itemId && Math.hypot(n.x - x, n.z - z) < 4
    );
    if (alreadyThere) continue;
    runtime.snapshot.lootNodes.push({
      uid: `tutorial_loot_${idx}_${runtime.uidCounter++}`,
      itemId: entry.itemId,
      qty: entry.qty,
      x,
      y: -entry.depthMeters,
      z,
      band: 1,
      rarity: 'uncommon',
      collected: false
    });
  }
}

function spawnSharkInSea(
  rng: SeededRng,
  uid: string,
  beacons: readonly ReturnBeaconState[],
  powerMult = 1
): SeaSharkState | null {
  const half = SEA_MAP_CONFIG.halfSize - 30;
  for (let attempt = 0; attempt < 24; attempt++) {
    const x = rng.range(-half, half);
    const z = rng.range(-half, half);
    const band = evaluateDistanceLootBand(x, z, beacons);
    if (band.nearestBeaconDist < SHARK_CONFIG.minBeaconDist) continue;
    return {
      uid,
      x,
      z,
      angle: rng.range(0, Math.PI * 2),
      state: 'PATROL',
      targetPlayerId: null,
      feedX: x,
      feedZ: z,
      feedSec: 0,
      biteCooldownSec: rng.range(0.6, 2.4),
      hp: Math.round(SHARK_CONFIG.maxHp * powerMult),
      maxHp: Math.round(SHARK_CONFIG.maxHp * powerMult),
      vx: 0,
      vz: 0
    };
  }
  return null;
}

export function createSeaRaidRuntime(params: {  raidId: string;
  seed: number;
  teamIds: string[];
  teamNames: Record<string, string>;
  teamExtractionSpeedMult?: Record<string, number>;
  /** First-run teaching raid: fixed starter loot and early pirate protection. */
  teaching?: boolean;
  /** Big-camp / captain-level enemy scaling. */
  enemyPowerMult?: number;
}): SeaRaidRuntime {
  const rng = new SeededRng(params.seed);
  const teaching = Boolean(params.teaching);
  const enemyPowerMult = Math.max(1, params.enemyPowerMult ?? 1);
  const beacons: ReturnBeaconState[] = params.teamIds.map((teamId, idx) => {
    const angle = (idx / Math.max(1, params.teamIds.length)) * Math.PI * 2 + 0.35;
    const r = SEA_MAP_CONFIG.beaconRingRadius;
    return {
      teamId,
      name: params.teamNames[teamId] ? `${params.teamNames[teamId]}回归点` : `回归信标 #${idx + 1}`,
      x: Math.round(Math.cos(angle) * r),
      z: Math.round(Math.sin(angle) * r),
      safeRadius: SEA_MAP_CONFIG.beaconSafeNoLootRadius,
      interactRadius: SEA_MAP_CONFIG.beaconInteractRadius,
      color: TEAM_COLORS[idx % TEAM_COLORS.length]
    };
  });

  const snapshot: SeaRaidSnapshot = {
    raidId: params.raidId,
    seed: params.seed,
    teaching,
    tick: 0,
    timeRemainingSec: TIME_CONFIG.raidDurationSec,
    worldTimeSec: 1490,
    daylight: evaluateDaylight(1490),
    weatherPhase: 'CLEAR',
    weatherTimerSec: TIME_CONFIG.raidDurationSec - STORM_CONFIG.raidWarningTriggerRemainingSec,
    stormIntensity: 0,
    mapHalfSize: SEA_MAP_CONFIG.halfSize,
    beacons,
    players: [],
    lootNodes: [],
    lootBags: [],
    pirates: [],
    sharks: [],
    projectiles: [],
    trashTide: false,
    trashTideSec: 0,
    fogIntensity: 0,
    radarOwned: false,
    pois: [],
    bounties: [],
    pings: []
  };

  const runtime: SeaRaidRuntime = {
    snapshot,
    rng,
    uidCounter: 1,
    lootRespawnTimerSec: SEA_MAP_CONFIG.lootRespawnIntervalSec,
    pirateRespawnTimerSec: PIRATE_SPAWN_CONFIG.respawnIntervalSec,
    sharkRespawnTimerSec: SHARK_CONFIG.respawnIntervalSec,
    elapsedSec: 0,
    trashTideAnnounced: false,
    botTargetNodes: new Map(),
    teamExtractionSpeedMult: new Map(Object.entries(params.teamExtractionSpeedMult ?? {})),
    stormWarned: false,
    stormStarted: false,
    teachingProtectSec: teaching ? FIRST_RUN_CONFIG.teachingPirateSafeSec : 0,
    enemyPowerMult,
    capturedPirates: [],
    stats: new Map(),
    pendingEvac: new Set()
  };

  spawnLootNodesForSea(runtime, SEA_MAP_CONFIG.maxWorldLootNodes);
  spawnTeachingStarterLoot(runtime);
  // Teaching raids start with an empty sea: pirates only start showing up after the
  // protection window so the first salvage is not interrupted.
  if (!teaching) {
    snapshot.pois = spawnSeaPois(runtime);
    snapshot.bounties = pickRaidBounties(rng);
    for (let i = 0; i < PIRATE_SPAWN_CONFIG.targetMaxPirates; i++) {
      const pirate = spawnPirateInSea(
        rng,
        allocUid(runtime, 'pirate'),
        beacons,
        i % 2 === 0 ? 'salt_crew' : 'rust_fleet',
        enemyPowerMult
      );
      if (pirate) snapshot.pirates.push(pirate);
    }
    for (let i = 0; i < SHARK_CONFIG.maxSharks; i++) {
      const shark = spawnSharkInSea(rng, allocUid(runtime, 'shark'), beacons, enemyPowerMult);
      if (shark) snapshot.sharks.push(shark);
    }
  }
  return runtime;
}

/**
 * Puts a player on the water at their beacon. A raid holds one avatar per player: somebody who
 * died or extracted and sets sail again while teammates are still out replaces the old one.
 */
export function spawnPlayerInRaid(runtime: SeaRaidRuntime, player: PlayerSimState): void {
  const avatars = runtime.snapshot.players;
  for (let i = avatars.length - 1; i >= 0; i--) {
    if (avatars[i].playerId === player.playerId) avatars.splice(i, 1);
  }
  runtime.pendingEvac.delete(player.playerId);
  // The raid report counts one trip, not everything this player did in the raid before.
  runtime.stats.delete(player.playerId);
  const beacon =
    runtime.snapshot.beacons.find((b) => b.teamId === player.teamId) ??
    runtime.snapshot.beacons[0];
  const bx = beacon ? beacon.x : 0;
  const bz = beacon ? beacon.z : 0;
  const dir = runtime.snapshot.teaching ? teachingSpawnDirection({ x: bx, z: bz }) : outwardDirectionFromBeacon({ x: bx, z: bz });
  const dist = FIRST_RUN_CONFIG.spawnDistanceMeters;
  player.x = bx + dir.x * dist;
  player.z = bz + dir.z * dist;
  player.y = 0;
  player.vx = 0;
  player.vy = 0;
  player.vz = 0;
  const boatCfg = boatTierConfig(player.gear.boatLevel);
  player.inWater = false;
  player.aboardBoat = true;
  player.boatX = player.x;
  player.boatZ = player.z;
  player.boatHp = boatCfg.maxHullHp;
  player.boatMaxHp = boatCfg.maxHullHp;
  player.inventory.maxWeightKg = GEAR_CONFIG.backpackMaxWeightKg + boatCfg.loadBonusKg;
  player.boatBoostSec = 0;
  player.boatBoostCooldownSec = 0;
  player.sonarPulseSec = 0;
  player.sonarCooldownSec = 0;
  // Boat faces away from the beacon so the first salvage is straight ahead.
  player.facingAngle = runtime.snapshot.teaching ? Math.PI : Math.atan2(dir.x, dir.z);
  player.boatFacing = player.facingAngle;
  player.alive = true;
  player.extracted = false;
  player.extractionProgressSec = 0;
  player.extractionResolved = false;
  player.spawnProtectionSec = TIME_CONFIG.spawnProtectionSec;
  player.lastDamagerId = null;
  player.lastDeathReason = null;
  player.hook = {
    active: false,
    returning: false,
    x: player.x,
    y: 0,
    z: player.z,
    targetX: player.x,
    targetY: player.y,
    targetZ: player.z,
    speed: 0,
    dirX: 0,
    dirY: 0,
    dirZ: -1,
    dist: 0,
    latchedNodeUid: null,
    targetUid: null
  };
  player.grabFlashSec = 0;
  runtime.snapshot.players.push(player);
}

export interface SalvageGrabResult {
  ok: boolean;
  reason?: string;
  collected: ItemStack[];
  notices: RaidNotice[];
  captured?: RaidCaptureEvent;
}

/**
 * Point-targeted salvage hook (product-owner revision): the player selects the hook, then
 * left-clicks a sea point; every loot node inside a small circle centred on that click is
 * collected. Cast distance is still limited by the hook level's range, and the depth filter
 * (relative to the player's current depth) keeps deep-sea loot dive-gated.
 */
function collectHookLoot(
  runtime: SeaRaidRuntime,
  player: PlayerSimState,
  cx: number,
  cy: number,
  cz: number,
  notices: RaidNotice[]
): {
  collected: ItemStack[];
  latchedUid: string | null;
  capacityHit: boolean;
  captured?: RaidCaptureEvent;
} {
  const radius = SALVAGE_CONFIG.castRadiusMeters;
  const collected: ItemStack[] = [];
  let capacityHit = false;

  // Capture takes priority: a splashing stunned pirate in the claw's catch circle is hoisted
  // aboard instead of loot.
  const stunned = runtime.snapshot.pirates
    .filter(
      (p) =>
        p.aiState === 'STUNNED' &&
        Math.hypot(p.x - cx, p.z - cz) <= PIRATE_CAPTURE_CONFIG.hookCatchRadius
    )
    .sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
  if (stunned.length > 0) {
    const target = stunned[0];
    const idx = runtime.snapshot.pirates.indexOf(target);
    if (idx >= 0) runtime.snapshot.pirates.splice(idx, 1);
    const captured: RaidCaptureEvent = {
      playerId: player.playerId,
      teamId: player.teamId,
      pirateName: target.name,
      tier: target.tier
    };
    runtime.capturedPirates.push(captured);
    advanceRaidBounty(runtime, 'capture_pirate', 1, notices);
    notices.push({
      playerId: player.playerId,
      level: 'success',
      text: `钩爪捞起落水海盗 ${target.name}！已押回庇护所成为免费劳动力。`
    });
    return { collected, latchedUid: null, capacityHit, captured };
  }

  const candidates = runtime.snapshot.lootNodes
    .filter((node) => {
      if (node.collected) return false;
      if (Math.hypot(node.x - cx, node.z - cz) > radius) return false;
      return Math.abs(node.y - cy) <= SALVAGE_CONFIG.verticalToleranceMeters;
    })
    .sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
  if (candidates.length === 0) {
    notices.push({
      playerId: player.playerId,
      level: 'info',
      text: `钩爪落空：点击点附近 ${radius.toFixed(1)}m 圆形范围内没有物资；按住 C 下潜贴近深海物资，或点得更准。`
    });
    return { collected, latchedUid: null, capacityHit };
  }
  for (const node of candidates) {
    const added = addItemToBackpack(player.inventory, node.itemId, node.qty);
    if (added <= 0) {
      capacityHit = true;
      continue;
    }
    const existing = collected.find((stack) => stack.itemId === node.itemId);
    if (existing) existing.qty += added;
    else collected.push({ itemId: node.itemId, qty: added });
    node.qty -= added;
    if (node.qty <= 0) node.collected = true;
    recordSalvageBounties(runtime, player.playerId, node.itemId, added, notices);
  }
  const summary = collected.map((stack) => `${ITEMS[stack.itemId].name}×${stack.qty}`).join('、');
  if (collected.length > 0) {
    notices.push({
      playerId: player.playerId,
      level: 'success',
      text: `钩爪命中！打捞成功：${summary}`
    });
  }
  if (capacityHit) {
    notices.push({
      playerId: player.playerId,
      level: 'warn',
      text: '背包容量或负重已满，部分物资留在海里。'
    });
  }
  return { collected, latchedUid: candidates.find((n) => n.collected)?.uid ?? null, capacityHit };
}

/**
 * Casts the point-targeted salvage hook. The authoritative hook then travels to the clicked
 * point and only collects when it physically arrives (see stepPlayerHook). `defer` is used by
 * the live authoritative core; direct callers (tests/tools) can keep the immediate behavior.
 */
export function firePlayerHook(
  runtime: SeaRaidRuntime,
  player: PlayerSimState,
  aimX: number,
  aimZ: number,
  aimY: number = player.y,
  opts?: { defer?: boolean }
): SalvageGrabResult {
  const notices: RaidNotice[] = [];
  const collected: ItemStack[] = [];
  if (!player.alive || player.extracted) return { ok: false, collected, notices };
  if (player.fireCooldownSec > 0) {
    return { ok: false, collected, notices, reason: '打捞冷却中' };
  }
  const spec = GEAR_CONFIG.hookByLevel[player.gear.hookLevel];
  const cx = Number.isFinite(aimX) ? aimX : player.x;
  const cz = Number.isFinite(aimZ) ? aimZ : player.z;
  const cy = Number.isFinite(aimY) ? aimY : player.y;
  const castDist = Math.hypot(cx - player.x, cz - player.z);
  if (castDist > spec.range) {
    notices.push({
      playerId: player.playerId,
      level: 'warn',
      text: `抛钩距离不足：落点 ${castDist.toFixed(1)}m，超出当前钩爪射程 ${Math.round(spec.range)}m。`
    });
    return { ok: false, collected, notices, reason: '超出抛钩距离' };
  }
  player.fireCooldownSec = spec.cooldownSec;

  if (!opts?.defer) {
    const result = collectHookLoot(runtime, player, cx, cy, cz, notices);
    if (result.collected.length > 0) player.grabFlashSec = SALVAGE_CONFIG.flashSec;
    return {
      ok: true,
      collected: result.collected,
      notices,
      captured: result.captured,
      reason: result.capacityHit ? '背包已满' : undefined
    };
  }

  const startX = player.x;
  const startY = player.y + 0.72;
  const startZ = player.z;
  const dx = cx - startX;
  const dy = cy - startY;
  const dz = cz - startZ;
  const len = Math.hypot(dx, dy, dz) || 1;
  // Always give the claw a readable flight (at least ~0.36s) even for very close loot.
  const flightSpeed = Math.max(9, Math.min(32, len / 0.36));
  player.hook = {
    active: true,
    returning: false,
    x: startX,
    y: startY,
    z: startZ,
    targetX: cx,
    targetY: cy,
    targetZ: cz,
    speed: flightSpeed,
    dirX: dx / len,
    dirY: dy / len,
    dirZ: dz / len,
    dist: 0,
    latchedNodeUid: null,
    targetUid: null
  };
  notices.push({
    playerId: player.playerId,
    level: 'info',
    text: `钩爪飞出（点击点 ${SALVAGE_CONFIG.castRadiusMeters.toFixed(1)}m 小圆判定）…`
  });
  return { ok: true, collected, notices };
}

/** Advances the authoritative hook flight / latching / return phase. */
export function stepPlayerHook(
  runtime: SeaRaidRuntime,
  player: PlayerSimState,
  dt: number,
  notices: RaidNotice[]
): void {
  const hook = player.hook;
  if (!hook.active) return;
  if (!player.alive || player.extracted) {
    hook.active = false;
    return;
  }
  const originX = player.x;
  const originY = player.y + 0.72;
  const originZ = player.z;
  if (!hook.returning) {
    const dx = hook.targetX - hook.x;
    const dy = hook.targetY - hook.y;
    const dz = hook.targetZ - hook.z;
    const dist = Math.hypot(dx, dy, dz);
    const step = Math.max(0.35, hook.speed * dt);
    if (dist <= step + 0.06) {
      hook.x = hook.targetX;
      hook.y = hook.targetY;
      hook.z = hook.targetZ;
      const res = collectHookLoot(runtime, player, hook.targetX, hook.targetY, hook.targetZ, notices);
      hook.latchedNodeUid = res.latchedUid;
      player.grabFlashSec = res.collected.length > 0 ? SALVAGE_CONFIG.flashSec : 0;
      hook.returning = true;
      hook.dist = 0;
      const bx = originX - hook.x;
      const by = originY - hook.y;
      const bz = originZ - hook.z;
      const bl = Math.hypot(bx, by, bz) || 1;
      hook.dirX = bx / bl;
      hook.dirY = by / bl;
      hook.dirZ = bz / bl;
    } else {
      hook.x += (dx / dist) * step;
      hook.y += (dy / dist) * step;
      hook.z += (dz / dist) * step;
      hook.dist += step;
      hook.dirX = dx / dist;
      hook.dirY = dy / dist;
      hook.dirZ = dz / dist;
    }
    return;
  }
  const dx = originX - hook.x;
  const dy = originY - hook.y;
  const dz = originZ - hook.z;
  const dist = Math.hypot(dx, dy, dz);
  const step = Math.max(0.35, hook.speed * 1.2 * dt);
  if (dist <= step) {
    hook.x = originX;
    hook.y = originY;
    hook.z = originZ;
    hook.active = false;
    hook.latchedNodeUid = null;
    hook.returning = false;
  } else {
    hook.x += (dx / dist) * step;
    hook.y += (dy / dist) * step;
    hook.z += (dz / dist) * step;
    hook.dirX = dx / dist;
    hook.dirY = dy / dist;
    hook.dirZ = dz / dist;
  }
}

export function firePlayerWeapon(
  runtime: SeaRaidRuntime,
  player: PlayerSimState,
  aimX: number,
  aimY: number,
  aimZ: number
): boolean {
  if (!player.alive || player.extracted) return false;
  if (player.attackCooldownSec > 0) return false;

  const spec = GEAR_CONFIG.weaponByLevel[player.gear.weaponLevel];
  const durabilityFactor = player.gear.durability <= 0 ? 0.7 : 1;
  // Fire from the boat's geometric centre (the diver's local origin is the boat centre).
  const muzzleY = player.y + 0.9;
  const dx = aimX - player.x;
  const dy = aimY - muzzleY;
  const dz = aimZ - player.z;
  const len = Math.hypot(dx, dy, dz) || 1;

  runtime.snapshot.projectiles.push({
    uid: allocUid(runtime, 'proj'),
    ownerId: player.playerId,
    teamId: player.teamId,
    isPirate: false,
    x: player.x,
    y: muzzleY,
    z: player.z,
    vx: (dx / len) * spec.speed,
    vy: (dy / len) * spec.speed,
    vz: (dz / len) * spec.speed,
    damage: Math.round(spec.damage * durabilityFactor),
    ttlSec: spec.range / spec.speed,
    level: player.gear.weaponLevel
  });
  player.facingAngle = Math.atan2(dx, dz);
  player.attackCooldownSec = spec.cooldownSec;
  return true;
}

export function pickupNearbyInRaid(
  runtime: SeaRaidRuntime,
  player: PlayerSimState,
  targetUid?: string
): { ok: boolean; reason?: string; itemsAdded: number } {
  if (!player.alive || player.extracted) {
    return { ok: false, reason: '当前状态无法拾取', itemsAdded: 0 };
  }
  const maxR = MULTIPLAYER_CONFIG.pickupMaxDistanceMeters;

  // Priority 1: WorldLootBag (player death / pirate wreckage)
  const sortedBags = [...runtime.snapshot.lootBags].sort(
    (a, b) => Math.hypot(a.x - player.x, a.y - player.y, a.z - player.z) - Math.hypot(b.x - player.x, b.y - player.y, b.z - player.z)
  );
  for (const bag of sortedBags) {
    if (targetUid && bag.uid !== targetUid) continue;
    const d = Math.hypot(bag.x - player.x, bag.y - player.y, bag.z - player.z);
    if (d > maxR) continue;
    let totalAdded = 0;
    for (let i = bag.items.length - 1; i >= 0; i--) {
      const st = bag.items[i];
      const added = addItemToBackpack(player.inventory, st.itemId, st.qty);
      if (added > 0) {
        st.qty -= added;
        totalAdded += added;
        recordSalvageBounties(runtime, player.playerId, st.itemId, added, []);
        if (st.qty <= 0) bag.items.splice(i, 1);
      }
    }
    if (bag.items.length === 0) {
      const idx = runtime.snapshot.lootBags.findIndex((b) => b.uid === bag.uid);
      if (idx >= 0) runtime.snapshot.lootBags.splice(idx, 1);
    }
    return totalAdded > 0
      ? { ok: true, itemsAdded: totalAdded }
      : { ok: false, reason: '背包容量或负重已满', itemsAdded: 0 };
  }

  // Priority 2: Direct salvage node close by
  const sortedNodes = [...runtime.snapshot.lootNodes]
    .filter((n) => !n.collected)
    .sort(
      (a, b) =>
        Math.hypot(a.x - player.x, a.y - player.y, a.z - player.z) -
        Math.hypot(b.x - player.x, b.y - player.y, b.z - player.z)
    );
  for (const node of sortedNodes) {
    if (targetUid && node.uid !== targetUid) continue;
    const d = Math.hypot(node.x - player.x, node.y - player.y, node.z - player.z);
    if (d > maxR) continue;
    const added = addItemToBackpack(player.inventory, node.itemId, node.qty);
    if (added <= 0) {
      return { ok: false, reason: '背包容量或负重已满', itemsAdded: 0 };
    }
    node.qty -= added;
    if (node.qty <= 0) node.collected = true;
    recordSalvageBounties(runtime, player.playerId, node.itemId, added, []);
    return { ok: true, itemsAdded: added };
  }

  return { ok: false, reason: '附近没有可拾取的物资', itemsAdded: 0 };
}

function applyPirateDamage(
  runtime: SeaRaidRuntime,
  pirIndex: number,
  damage: number,
  attackerId: string,
  notices: RaidNotice[]
): void {
  const s = runtime.snapshot;
  const pir = s.pirates[pirIndex];
  if (!pir) return;
  pir.hp -= damage;
  if (pir.hp <= 0) {
    const bag = createPirateLootBag(runtime.rng, allocUid(runtime, 'pbag'), pir);
    s.lootBags.push(bag);
    s.pirates.splice(pirIndex, 1);
    raidStats(runtime, attackerId).pirates += 1;
    advanceRaidBounty(runtime, 'kill_threat', 1, notices);
    notices.push({
      playerId: attackerId,
      level: 'success',
      text: `击沉 ${pir.name}！残骸物资已漂浮在海面`
    });
  } else if (
    pir.hp <= pir.maxHp * PIRATE_CAPTURE_CONFIG.stunHpPct &&
    pir.aiState !== 'STUNNED'
  ) {
    pir.aiState = 'STUNNED';
    pir.stunSec = PIRATE_CAPTURE_CONFIG.stunSec;
    pir.vx = 0;
    pir.vz = 0;
    pir.targetPlayerId = null;
    notices.push({
      playerId: attackerId,
      level: 'success',
      text: `${pir.name} 被打到落水昏迷 ${PIRATE_CAPTURE_CONFIG.stunSec} 秒！用打捞钩点击它，即可捞回甲板当俘虏。`
    });
  }
}

function applySharkDamage(
  runtime: SeaRaidRuntime,
  sharkIndex: number,
  damage: number,
  attackerId: string,
  notices: RaidNotice[]
): void {
  const s = runtime.snapshot;
  const shark = s.sharks[sharkIndex];
  if (!shark) return;
  shark.hp -= damage;
  if (shark.hp <= 0) {
    s.lootBags.push({
      uid: allocUid(runtime, 'sharkbag'),
      ownerName: '鲨鱼残骸',
      x: shark.x,
      y: 0,
      z: shark.z,
      items: [
        { itemId: 'raw_fish', qty: 6 },
        { itemId: 'scrap_alloy', qty: 3 }
      ],
      ttlSec: SEA_MAP_CONFIG.lootBagTtlSec
    });
    s.sharks.splice(sharkIndex, 1);
    raidStats(runtime, attackerId).sharks += 1;
    advanceRaidBounty(runtime, 'kill_threat', 1, notices);
    notices.push({
      playerId: attackerId,
      level: 'success',
      text: '🦈 你击退了一条深海鲨鱼！残骸里有鱼肉和废铁'
    });
  }
}

export function applyDamageToPlayer(
  runtime: SeaRaidRuntime,
  target: PlayerSimState,
  amount: number,
  attackerId: string,
  reason: string,
  notices: RaidNotice[],
  completions: RaidCompletionEvent[]
): void {
  if (!target.alive || target.extracted || target.spawnProtectionSec > 0) return;
  // Hull durability soaks part of the hit while the boat is still afloat. The bar over
  // every boat mirrors this value in real time.
  const hullMax = target.boatMaxHp ?? BOAT_CONFIG.maxHullHp;
  let hullHp = target.boatHp ?? hullMax;
  if (target.aboardBoat !== false && hullHp > 0) {
    const hullShare = boatTierConfig(target.gear.boatLevel).hullDamageShare;
    const absorbed = Math.min(hullHp, amount * hullShare);
    hullHp = Math.max(0, hullHp - absorbed);
    target.boatHp = hullHp;
    target.boatMaxHp = hullMax;
    amount = Math.max(0.5, amount - absorbed);
    if (hullHp <= 0) {
      notices.push({
        playerId: target.playerId,
        level: 'danger',
        text: '船体耐久告急！船身已经严重受损。'
      });
    }
  }
  target.vitals.hp = Math.max(0, target.vitals.hp - amount);
  target.lastDamagerId = attackerId;

  // Taking damage immediately interrupts extraction channel (M6 rule)
  if (target.extractionProgressSec > 0) {
    target.extractionProgressSec = 0;
    notices.push({
      playerId: target.playerId,
      level: 'danger',
      text: '受到攻击，撤离读条被打断！'
    });
  }

  if (target.vitals.hp <= 0) {
    killPlayerInRaid(runtime, target, reason, notices, completions);
  }
}

export interface JettisonResult {
  ok: boolean;
  reason?: string;
  itemId?: ItemId;
  sharksFed?: number;
}

/**
 * 甩货引鲨: throws the cheapest low-value cargo overboard as chum, boosts the boat briefly and
 * pulls nearby sharks to the drop point for a few seconds.
 */
export function activateBoatTurboBoost(
  _runtime: SeaRaidRuntime,
  player: PlayerSimState
): { ok: boolean; reason?: string } {
  if (!player.alive || player.extracted) return { ok: false, reason: '当前状态无法启动涡轮' };
  if (player.aboardBoat === false || player.inWater) {
    return { ok: false, reason: '需要回到船上才能启动涡轮加速' };
  }
  if ((player.boatBoostCooldownSec ?? 0) > 0) {
    return { ok: false, reason: `涡轮冷却中（${Math.ceil(player.boatBoostCooldownSec ?? 0)}s）` };
  }
  const boatCfg = boatTierConfig(player.gear.boatLevel);
  if (player.vitals.stamina < boatCfg.boostStaminaCost) {
    return { ok: false, reason: '体力不足，无法触发船尾涡轮' };
  }
  player.vitals.stamina = Math.max(0, player.vitals.stamina - boatCfg.boostStaminaCost);
  player.boatBoostSec = boatCfg.boostDurationSec;
  player.boatBoostCooldownSec = boatCfg.boostCooldownSec;
  return { ok: true };
}

export function activateBoatSonar(
  runtime: SeaRaidRuntime,
  player: PlayerSimState
): { ok: boolean; reason?: string; detectedCount: number } {
  if (!player.alive || player.extracted) {
    return { ok: false, reason: '当前状态无法使用声呐', detectedCount: 0 };
  }
  if ((player.sonarCooldownSec ?? 0) > 0) {
    return {
      ok: false,
      reason: `声呐充能中（${Math.ceil(player.sonarCooldownSec ?? 0)}s）`,
      detectedCount: 0
    };
  }
  const boatCfg = boatTierConfig(player.gear.boatLevel);
  player.sonarPulseSec = boatCfg.sonarDurationSec;
  player.sonarCooldownSec = boatCfg.sonarCooldownSec;
  let detectedCount = 0;
  for (const node of runtime.snapshot.lootNodes) {
    if (node.collected) continue;
    if (node.y < -0.5 || node.rarity === 'rare' || node.rarity === 'epic') {
      if (Math.hypot(node.x - player.x, node.z - player.z) <= boatCfg.sonarRadius) {
        detectedCount += 1;
      }
    }
  }
  for (const poi of runtime.snapshot.pois ?? []) {
    if (!poi.looted && Math.hypot(poi.x - player.x, poi.z - player.z) <= boatCfg.sonarRadius) {
      detectedCount += 1;
    }
  }
  for (const pir of runtime.snapshot.pirates) {
    if (Math.hypot(pir.x - player.x, pir.z - player.z) <= boatCfg.sonarRadius) {
      detectedCount += 1;
    }
  }
  for (const sh of runtime.snapshot.sharks) {
    if (Math.hypot(sh.x - player.x, sh.z - player.z) <= boatCfg.sonarRadius) {
      detectedCount += 1;
    }
  }
  return { ok: true, detectedCount };
}

const PING_LABELS: Record<RaidPingKind, string> = {
  loot: '💎 发现大货',
  danger: '🦈 危险预警',
  extract: '🟢 集合撤离',
  help: '🆘 请求支援'
};

export function addRaidPing(
  runtime: SeaRaidRuntime,
  player: PlayerSimState,
  kind: RaidPingKind,
  x?: number,
  z?: number
): RaidPingState {
  if (!runtime.snapshot.pings) runtime.snapshot.pings = [];
  const ping: RaidPingState = {
    uid: allocUid(runtime, 'ping'),
    playerId: player.playerId,
    playerName: player.name,
    teamId: player.teamId,
    kind,
    label: PING_LABELS[kind] ?? '📍 标点',
    x: Number.isFinite(x) ? Number(x) : player.x,
    z: Number.isFinite(z) ? Number(z) : player.z,
    ttlSec: 10
  };
  runtime.snapshot.pings.push(ping);
  if (runtime.snapshot.pings.length > 12) {
    runtime.snapshot.pings.splice(0, runtime.snapshot.pings.length - 12);
  }
  return ping;
}

export function jettisonCargo(runtime: SeaRaidRuntime, player: PlayerSimState): JettisonResult {
  if (!player.alive || player.extracted) return { ok: false, reason: '已经无法甩货了' };
  if (player.aboardBoat === false) return { ok: false, reason: '必须先回到打捞船上才能甩货' };
  const candidates = player.inventory.backpack
    .filter((s) => BOAT_LOAD_CONFIG.dropCandidates.includes(s.itemId) && s.qty > 0)
    .sort((a, b) => ITEMS[a.itemId].value - ITEMS[b.itemId].value);
  if (candidates.length === 0) {
    return { ok: false, reason: '背包里没有可甩的低价值货物（浮木板/塑料捆/鲜鱼）' };
  }
  const stack = candidates[0];
  removeItemFromStacks(player.inventory.backpack, stack.itemId, 1);
  const dropX = player.x + Math.sin(player.facingAngle) * 2.6;
  const dropZ = player.z + Math.cos(player.facingAngle) * 2.6;
  runtime.snapshot.lootBags.push({
    uid: allocUid(runtime, 'chum'),
    ownerName: '甩货诱饵',
    x: dropX,
    y: 0,
    z: dropZ,
    items: [{ itemId: stack.itemId, qty: 1 }],
    ttlSec: BOAT_LOAD_CONFIG.chumBagTtlSec
  });
  player.jettisonBoostSec = BOAT_LOAD_CONFIG.jettisonBoostSec;
  let sharksFed = 0;
  for (const shark of runtime.snapshot.sharks) {
    if (Math.hypot(shark.x - dropX, shark.z - dropZ) > 95) continue;
    shark.state = 'FEED';
    shark.feedX = dropX;
    shark.feedZ = dropZ;
    shark.feedSec = SHARK_CONFIG.feedSec;
    shark.targetPlayerId = null;
    sharksFed++;
  }
  return { ok: true, itemId: stack.itemId, sharksFed };
}

function stepSharksAi(
  runtime: SeaRaidRuntime,
  dt: number,
  notices: RaidNotice[],
  completions: RaidCompletionEvent[]
): void {
  const s = runtime.snapshot;
  for (const shark of s.sharks) {
    shark.biteCooldownSec = Math.max(0, shark.biteCooldownSec - dt);
    if (shark.state === 'FEED') {
      shark.feedSec = Math.max(0, shark.feedSec - dt);
      const orbit = runtime.elapsedSec * 2.4;
      shark.x = shark.feedX + Math.cos(orbit) * 2.4;
      shark.z = shark.feedZ + Math.sin(orbit) * 2.4;
      shark.angle = orbit + Math.PI / 2;
      shark.vx = 0;
      shark.vz = 0;
      if (shark.feedSec <= 0) {
        shark.state = 'PATROL';
        shark.targetPlayerId = null;
      }
      continue;
    }

    let best: PlayerSimState | null = null;
    let bestD: number = SHARK_CONFIG.detectRadius;
    for (const p of s.players) {
      if (!p.alive || p.extracted || p.aboardBoat === false || p.y < -2) continue;
      if (p.spawnProtectionSec > 0) continue;
      let safe = false;
      for (const b of s.beacons) {
        if (Math.hypot(p.x - b.x, p.z - b.z) < b.interactRadius + 10) {
          safe = true;
          break;
        }
      }
      if (safe) continue;
      const d = Math.hypot(p.x - shark.x, p.z - shark.z);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }

    if (!best) {
      shark.state = 'PATROL';
      shark.targetPlayerId = null;
      shark.angle += Math.sin(runtime.elapsedSec * 0.7 + shark.x * 0.01) * dt * 0.6;
      shark.x += Math.sin(shark.angle) * 1.2 * dt;
      shark.z += Math.cos(shark.angle) * 1.2 * dt;
      shark.vx = 0;
      shark.vz = 0;
      continue;
    }

    shark.state = 'CHASE';
    shark.targetPlayerId = best.playerId;
    const dx = best.x - shark.x;
    const dz = best.z - shark.z;
    const d = Math.hypot(dx, dz) || 1;
    shark.angle = Math.atan2(dx, dz);
    if (d > SHARK_CONFIG.biteRange) {
      shark.vx = (dx / d) * SHARK_CONFIG.speed;
      shark.vz = (dz / d) * SHARK_CONFIG.speed;
      shark.x += shark.vx * dt;
      shark.z += shark.vz * dt;
    } else {
      shark.vx = 0;
      shark.vz = 0;
      if (shark.biteCooldownSec <= 0) {
        shark.biteCooldownSec = SHARK_CONFIG.biteCooldownSec;
        applyDamageToPlayer(
          runtime,
          best,
          SHARK_CONFIG.biteDamage,
          shark.uid,
          '深海鲨鱼撕咬',
          notices,
          completions
        );
        notices.push({
          teamId: best.teamId,
          level: 'danger',
          text: '🦈 鲨鱼咬住船底！立刻甩货引开它，或加速驶离。'
        });
      }
    }
  }
}

export function killPlayerInRaid(  runtime: SeaRaidRuntime,
  player: PlayerSimState,
  reason: string,
  notices: RaidNotice[],
  completions: RaidCompletionEvent[]
): void {
  if (!player.alive || player.extracted) return;
  player.alive = false;
  player.extractionProgressSec = 0;
  player.lastDeathReason = reason;
  player.hook.active = false;

  const dropRes = resolveDeathDrop(
    player.inventory,
    player.gear,
    runtime.snapshot.teaching
      ? FIRST_RUN_CONFIG.teachingDeathDurabilityLoss
      : GEAR_CONFIG.deathDurabilityLoss
  );
  if (dropRes.dropped.length > 0) {
    runtime.snapshot.lootBags.push({
      uid: allocUid(runtime, 'bag'),
      ownerName: `${player.name}的遗落物资`,
      x: player.x,
      y: player.y,
      z: player.z,
      items: dropRes.dropped.map((d) => ({ ...d })),
      ttlSec: SEA_MAP_CONFIG.lootBagTtlSec
    });
  }

  notices.push({
    teamId: player.teamId,
    level: 'danger',
    text: `${player.name} 在海上阵亡（${reason}），背包物资已原地掉落`
  });

  completions.push({
    playerId: player.playerId,
    outcome: 'DIED',
    reason,
    extractedItems: [],
    securedItems: dropRes.secured,
    lostItems: dropRes.dropped,
    totalValue: calcStacksValue(dropRes.secured),
    durabilityLost: dropRes.durabilityLost,
    durationSec: runtime.elapsedSec
  });
}

function generateBotInput(runtime: SeaRaidRuntime, bot: PlayerSimState): ClientInputState {
  let targetNode = runtime.snapshot.lootNodes.find(
    (n) => !n.collected && n.uid === runtime.botTargetNodes.get(bot.playerId)
  );
  if (!targetNode) {
    const candidates = runtime.snapshot.lootNodes.filter((n) => !n.collected && n.y >= -10);
    if (candidates.length > 0) {
      targetNode = candidates[runtime.rng.int(0, candidates.length - 1)];
      runtime.botTargetNodes.set(bot.playerId, targetNode.uid);
    }
  }

  const beacon = runtime.snapshot.beacons.find((b) => b.teamId === bot.teamId);
  const goExtract =
    (runtime.snapshot.weatherPhase === 'STORM_ACTIVE' || bot.inventory.backpack.length >= 4) &&
    beacon;

  const tx = goExtract ? beacon.x : targetNode ? targetNode.x : 0;
  const tz = goExtract ? beacon.z : targetNode ? targetNode.z : 0;
  const dx = tx - bot.x;
  const dz = tz - bot.z;
  const d = Math.hypot(dx, dz) || 1;
  const insideBeacon = goExtract && d <= (beacon?.interactRadius ?? 10) * 0.7;

  if (!goExtract && targetNode && d < 6) {
    pickupNearbyInRaid(runtime, bot, targetNode.uid);
  }
  return {
    seq: 0,
    moveX: insideBeacon ? 0 : dx / d,
    moveZ: insideBeacon ? 0 : dz / d,
    diveDelta: 0,
    sprint: false,
    extractHold: Boolean(insideBeacon)
  };
}

/**
 * Marks a player for an emergency evac; the next tick settles it through the normal
 * completion path so the server banks the secure pod and drops the backpack.
 */
export function requestEmergencyEvac(
  runtime: SeaRaidRuntime,
  player: PlayerSimState
): { ok: boolean; reason?: string } {
  if (!player.alive || player.extracted) return { ok: false, reason: '当前状态无法撤离' };
  runtime.pendingEvac.add(player.playerId);
  return { ok: true };
}

/**
 * Emergency evac: the stop-loss exit. The player returns to the shelter immediately, the
 * whole backpack is dumped into the sea and only the secure pod comes home.
 */
export function emergencyEvacuate(
  runtime: SeaRaidRuntime,
  player: PlayerSimState,
  notices: RaidNotice[],
  completions: RaidCompletionEvent[]
): void {
  const lost = player.inventory.backpack.map((st) => ({ ...st }));
  const secured = player.inventory.securePod.map((st) => ({ ...st }));
  player.inventory.backpack = [];
  player.inventory.securePod = [];
  player.hook.active = false;
  player.hook.latchedNodeUid = null;
  player.extracted = true;
  player.extractionResolved = true;
  player.extractionProgressSec = 0;
  notices.push({
    teamId: player.teamId,
    level: 'warn',
    text: `${player.name} 拉响紧急撤离：背包物资全部抛入海中，立刻返航！`
  });
  completions.push({
    playerId: player.playerId,
    outcome: 'EXTRACTED',
    reason: '紧急撤离：背包物资全部丢弃，仅安全箱物资带回',
    extractedItems: [],
    securedItems: secured,
    lostItems: lost,
    totalValue: calcStacksValue(secured),
    durabilityLost: 0,
    durationSec: runtime.elapsedSec,
    emergency: true
  });
}

/**
 * Advances the entire sea raid simulation by fixed dt (typically 0.05s / 20Hz).
 */
export function stepSeaRaidTick(
  runtime: SeaRaidRuntime,
  dt: number,
  getInput: (playerId: string) => ClientInputState | undefined,
  options?: {
    /** Optional projectile hit tester for lag-compensated PvP shots */
    hitTestPlayerAt?: (proj: ProjectileState, player: PlayerSimState) => boolean;
  }
): {
  notices: RaidNotice[];
  completions: RaidCompletionEvent[];
  captures: RaidCaptureEvent[];
  finished: boolean;
} {
  const notices: RaidNotice[] = [];
  const completions: RaidCompletionEvent[] = [];
  const captures: RaidCaptureEvent[] = [];
  const s = runtime.snapshot;

  s.tick += 1;
  runtime.elapsedSec += dt;
  runtime.teachingProtectSec = Math.max(0, runtime.teachingProtectSec - dt);
  s.timeRemainingSec = Math.max(0, s.timeRemainingSec - dt);
  s.worldTimeSec += dt * TIME_CONFIG.gameSecondsPerRealSecond;
  s.daylight = evaluateDaylight(s.worldTimeSec);

  // Weather progression: CLEAR -> STORM_WARNING -> STORM_ACTIVE
  if (s.timeRemainingSec <= STORM_CONFIG.raidWarningTriggerRemainingSec - STORM_CONFIG.warningDurationSec) {
    s.weatherPhase = 'STORM_ACTIVE';
    s.stormIntensity = Math.min(1, s.stormIntensity + dt * 0.25);
    s.weatherTimerSec = s.timeRemainingSec;
    if (!runtime.stormStarted) {
      runtime.stormStarted = true;
      notices.push({
        level: 'danger',
        text: '黑潮暴风雨全面来袭！航速与打捞率下降，请立即前往回归点撤离！'
      });
    }
  } else if (s.timeRemainingSec <= STORM_CONFIG.raidWarningTriggerRemainingSec) {
    s.weatherPhase = 'STORM_WARNING';
    s.stormIntensity = Math.max(0.2, Math.min(0.45, s.stormIntensity + dt * 0.1));
    s.weatherTimerSec =
      s.timeRemainingSec - (STORM_CONFIG.raidWarningTriggerRemainingSec - STORM_CONFIG.warningDurationSec);
    if (!runtime.stormWarned) {
      runtime.stormWarned = true;
      notices.push({
        level: 'warn',
        text: '暴风雨预警：45 秒后巨浪将冲击海域，请规划返航路线！'
      });
    }
  } else {
    s.weatherPhase = 'CLEAR';
    s.weatherTimerSec = s.timeRemainingSec - STORM_CONFIG.raidWarningTriggerRemainingSec;
    s.stormIntensity = Math.max(0, s.stormIntensity - dt * 0.2);
  }

  s.trashTide = s.weatherPhase !== 'CLEAR';
  s.trashTideSec = s.trashTide ? s.weatherTimerSec : 0;
  s.fogIntensity =
    s.weatherPhase === 'STORM_ACTIVE' ? 0.85 : s.weatherPhase === 'STORM_WARNING' ? 0.55 : 0.06;
  if (s.trashTide && !runtime.trashTideAnnounced) {
    runtime.trashTideAnnounced = true;
    notices.push({
      level: 'warn',
      text: '🌊 垃圾潮狂热：海面漂浮物密度翻倍，未鉴定密封箱出现率大幅提升！'
    });
  } else if (!s.trashTide) {
    runtime.trashTideAnnounced = false;
  }

  // Periodic loot replenishment
  runtime.lootRespawnTimerSec -= dt;
  if (runtime.lootRespawnTimerSec <= 0) {
    runtime.lootRespawnTimerSec = SEA_MAP_CONFIG.lootRespawnIntervalSec;
    spawnLootNodesForSea(runtime, SEA_MAP_CONFIG.maxWorldLootNodes);
  }

  // Periodic pirate replenishment (suppressed during the first-run protection window)
  runtime.pirateRespawnTimerSec -= dt;
  if (runtime.pirateRespawnTimerSec <= 0) {
    runtime.pirateRespawnTimerSec = PIRATE_SPAWN_CONFIG.respawnIntervalSec;
    if (runtime.teachingProtectSec <= 0 && s.pirates.length < PIRATE_SPAWN_CONFIG.targetMaxPirates) {
      const p = spawnPirateInSea(
        runtime.rng,
        allocUid(runtime, 'pirate'),
        s.beacons,
        runtime.rng.range(0, 1) < 0.5 ? 'salt_crew' : 'rust_fleet',
        runtime.enemyPowerMult
      );
      if (p) s.pirates.push(p);
    }
  }

  // Sharks are persistent deep-water threats; jettisoned cargo pulls them away.
  runtime.sharkRespawnTimerSec -= dt;
  if (runtime.sharkRespawnTimerSec <= 0) {
    runtime.sharkRespawnTimerSec = SHARK_CONFIG.respawnIntervalSec;
    if (!s.teaching && s.sharks.length < SHARK_CONFIG.maxSharks) {
      const shark = spawnSharkInSea(runtime.rng, allocUid(runtime, 'shark'), s.beacons, runtime.enemyPowerMult);
      if (shark) s.sharks.push(shark);
    }
  }

  // Step players (movement, diving, survival, hooks, storm damage, extraction)
  for (const player of s.players) {
    if (!player.alive || player.extracted) continue;
    if (runtime.pendingEvac.delete(player.playerId)) {
      emergencyEvacuate(runtime, player, notices, completions);
      continue;
    }

    player.spawnProtectionSec = Math.max(0, player.spawnProtectionSec - dt);
    player.fireCooldownSec = Math.max(0, player.fireCooldownSec - dt);
    player.attackCooldownSec = Math.max(0, player.attackCooldownSec - dt);
    stepPlayerHook(runtime, player, dt, notices);

    const input = player.isBot
      ? generateBotInput(runtime, player)
      : (getInput(player.playerId) ?? {
          seq: 0,
          moveX: 0,
          moveZ: 0,
          diveDelta: 0,
          sprint: false,
          extractHold: false
        });

    const moveMag = Math.hypot(input.moveX, input.moveZ);
    const nx = moveMag > 1 ? input.moveX / moveMag : input.moveX;
    const nz = moveMag > 1 ? input.moveZ / moveMag : input.moveZ;

    if (player.aboardBoat === undefined) {
      player.aboardBoat = !player.inWater && player.y >= -0.35;
    }
    if (player.boatX === undefined) player.boatX = player.x;
    if (player.boatZ === undefined) player.boatZ = player.z;
    if (player.boatFacing === undefined) player.boatFacing = player.facingAngle;

    // Boat parking on dive + swim-back re-boarding
    if (player.aboardBoat) {
      if (input.diveDelta < -0.05) {
        player.aboardBoat = false;
        player.boatBoostSec = 0;
        player.y = Math.max(-DIVING_CONFIG.maxDepthMeters, -0.85);
        if (!player.isBot) {
          notices.push({
            playerId: player.playerId,
            level: 'info',
            text: '已下潜离船！小船停在原地，返回小船旁即可重新登船'
          });
        }
      } else {
        player.y = 0;
      }
    } else {
      if (input.diveDelta !== 0) {
        player.y = Math.max(
          -DIVING_CONFIG.maxDepthMeters,
          Math.min(0, player.y + input.diveDelta * 7.2 * dt)
        );
      } else if (player.y > -0.35 && player.y < 0) {
        player.y = Math.min(0, player.y + 3 * dt);
      }

      const distToBoat = Math.hypot(player.x - player.boatX, player.z - player.boatZ);
      // Only re-board when the player actively surfaces. The old "auto board whenever
      // shallow near the boat" rule silently cancelled horizontal swimming right after a
      // dive (the view had already switched underwater), which read as "can't move sideways".
      if (distToBoat <= 4.2 && player.y >= -2.0 && input.diveDelta > 0.05) {
        player.aboardBoat = true;
        player.y = 0;
        player.x = player.boatX;
        player.z = player.boatZ;
        if (!player.isBot) {
          notices.push({
            playerId: player.playerId,
            level: 'success',
            text: '已回到打捞船上！'
          });
        }
      }
    }
    player.inWater = player.y <= DIVING_CONFIG.submergedThresholdY;

    const vitalsRes = stepPlayerVitals(player.vitals, player.gear, dt, {
      inRaid: true,
      submergedDepthMeters: Math.max(0, -player.y),
      wantsSprint: input.sprint,
      isMoving: moveMag > 0.05 || Math.abs(input.diveDelta) > 0.05,
      drainMult:
        runtime.snapshot.teaching && runtime.elapsedSec <= FIRST_RUN_CONFIG.teachingDrainDurationSec
          ? FIRST_RUN_CONFIG.teachingDrainMult
          : 1
    });

    if (vitalsRes.diedFromSurvival) {
      killPlayerInRaid(
        runtime,
        player,
        vitalsRes.deathCause ?? '生存消耗衰竭',
        notices,
        completions
      );
      continue;
    }

    player.jettisonBoostSec = Math.max(0, (player.jettisonBoostSec ?? 0) - dt);
    player.boatBoostSec = Math.max(0, (player.boatBoostSec ?? 0) - dt);
    player.boatBoostCooldownSec = Math.max(0, (player.boatBoostCooldownSec ?? 0) - dt);
    player.sonarPulseSec = Math.max(0, (player.sonarPulseSec ?? 0) - dt);
    player.sonarCooldownSec = Math.max(0, (player.sonarCooldownSec ?? 0) - dt);
    player.boatRamCooldownSec = Math.max(0, (player.boatRamCooldownSec ?? 0) - dt);
    const boatCfg = boatTierConfig(player.gear.boatLevel);
    if (player.aboardBoat && (player.sonarPulseSec ?? 0) > 0 && boatCfg.sonarRepairPerSec > 0) {
      const hullMax = player.boatMaxHp ?? boatCfg.maxHullHp;
      player.boatHp = Math.min(hullMax, (player.boatHp ?? hullMax) + boatCfg.sonarRepairPerSec * dt);
    }
    const rawLoad = calcBoatLoad(player.inventory).speedMult;
    const loadMult = player.aboardBoat
      ? 1 - (1 - rawLoad) * (1 - boatCfg.loadPenaltyReduction)
      : calcOverloadSpeedMultiplier(player.inventory);
    const boostMult =
      ((player.jettisonBoostSec ?? 0) > 0 ? BOAT_LOAD_CONFIG.jettisonBoostMult : 1) *
      (player.aboardBoat && (player.boatBoostSec ?? 0) > 0 ? boatCfg.boostSpeedMult : 1);
    const stormMoveMult = s.weatherPhase === 'STORM_ACTIVE' ? STORM_CONFIG.moveSpeedMultiplier : 1;
    const baseSpeed = player.aboardBoat
      ? GEAR_CONFIG.baseBoatSpeed * boatCfg.speedMult
      : GEAR_CONFIG.baseSwimSpeed;
    const effSpeed = baseSpeed * vitalsRes.speedMultiplier * loadMult * stormMoveMult * boostMult;

    player.vx = nx * effSpeed;
    player.vz = nz * effSpeed;
    player.x += player.vx * dt;
    player.z += player.vz * dt;
    if (moveMag > 0.05) {
      player.facingAngle = Math.atan2(nx, nz);
    }
    if (player.aboardBoat) {
      player.boatX = player.x;
      player.boatZ = player.z;
      player.boatFacing = player.facingAngle;
      if ((player.boatBoostSec ?? 0) > 0 && boatCfg.ramDamage > 0 && (player.boatRamCooldownSec ?? 0) <= 0) {
        let rammed = false;
        for (let si = s.sharks.length - 1; si >= 0; si--) {
          const sh = s.sharks[si];
          const dx = sh.x - player.x;
          const dz = sh.z - player.z;
          const dist = Math.hypot(dx, dz);
          if (dist <= 3.8) {
            const inv = dist > 0.01 ? 1 / dist : 1;
            sh.x += (dist > 0.01 ? dx * inv : Math.sin(player.facingAngle)) * 2.4;
            sh.z += (dist > 0.01 ? dz * inv : Math.cos(player.facingAngle)) * 2.4;
            applySharkDamage(runtime, si, boatCfg.ramDamage, player.playerId, notices);
            rammed = true;
          }
        }
        for (let pi = s.pirates.length - 1; pi >= 0; pi--) {
          const pir = s.pirates[pi];
          if (pir.aiState === 'STUNNED') continue;
          const dx = pir.x - player.x;
          const dz = pir.z - player.z;
          const dist = Math.hypot(dx, dz);
          if (dist <= 3.8) {
            const inv = dist > 0.01 ? 1 / dist : 1;
            pir.x += (dist > 0.01 ? dx * inv : Math.sin(player.facingAngle)) * 2.4;
            pir.z += (dist > 0.01 ? dz * inv : Math.cos(player.facingAngle)) * 2.4;
            applyPirateDamage(runtime, pi, boatCfg.ramDamage, player.playerId, notices);
            rammed = true;
          }
        }
        if (rammed) {
          player.boatRamCooldownSec = 0.6;
          notices.push({
            playerId: player.playerId,
            level: 'info',
            text: `💥 船首撞角重创目标 -${boatCfg.ramDamage}HP`
          });
        }
      }
    }

    // Auto-scoop nearby loot nodes within 2.6m for effortless sailing & diving pickup.
    // Never while the hook is in flight: otherwise auto-scoop could steal the very node the
    // player just hooked, making the claw arrive at an empty spot (the moving-salvage bug).
    if (!player.isBot && !player.hook.active) {
      for (const node of s.lootNodes) {
        if (node.collected) continue;
        if (Math.hypot(node.x - player.x, node.y - player.y, node.z - player.z) <= 2.6) {
          const added = addItemToBackpack(player.inventory, node.itemId, node.qty);
          if (added > 0) {
            node.qty -= added;
            if (node.qty <= 0) node.collected = true;
            recordSalvageBounties(runtime, player.playerId, node.itemId, added, notices);
          }
        }
      }
    }

    // Active storm slowly wears hulls near surface unless inside safe beacon circle
    const teamBeacon = s.beacons.find((b) => b.teamId === player.teamId);
    const distToOwnBeacon = teamBeacon
      ? Math.hypot(player.x - teamBeacon.x, player.z - teamBeacon.z)
      : Number.POSITIVE_INFINITY;

    if (
      s.weatherPhase === 'STORM_ACTIVE' &&
      !player.inWater &&
      distToOwnBeacon > (teamBeacon?.interactRadius ?? 10)
    ) {
      player.vitals.hp = Math.max(0, player.vitals.hp - STORM_CONFIG.seaHullDamagePerSec * dt);
      if (player.vitals.hp <= 0) {
        killPlayerInRaid(runtime, player, '暴风雨巨浪倾覆', notices, completions);
        continue;
      }
    }

    // Salvage is now an instant circular grab (see firePlayerHook); only the short
    // grab-flash timer and the regular cooldown tick down here.
    player.grabFlashSec = Math.max(0, (player.grabFlashSec ?? 0) - dt);

    // Extraction beacon trigger: the player must actively tap/press "return" (extractHold)
    // while inside the beacon ring and aboard the boat (never auto-extracts passively).
    const inExtractRange =
      Boolean(teamBeacon) &&
      distToOwnBeacon <= (teamBeacon?.interactRadius ?? 10) &&
      player.aboardBoat !== false &&
      !player.inWater;
    if (inExtractRange && input.extractHold && !player.extractionResolved) {
      const speedMult = runtime.teamExtractionSpeedMult.get(player.teamId) ?? 1;
      player.extractionProgressSec += dt * speedMult;
      if (player.extractionProgressSec >= TIME_CONFIG.extractionChannelSec) {
        player.extracted = true;
        player.extractionResolved = true;
        player.extractionProgressSec = TIME_CONFIG.extractionChannelSec;
        const extracted = player.inventory.backpack.map((sItem) => ({ ...sItem }));
        const secured = player.inventory.securePod.map((sItem) => ({ ...sItem }));
        const combined: ItemStack[] = [];
        for (const st of [...extracted, ...secured]) {
          const ex = combined.find((c) => c.itemId === st.itemId);
          if (ex) ex.qty += st.qty;
          else combined.push({ ...st });
        }
        player.inventory.backpack = [];
        player.inventory.securePod = [];

        notices.push({
          teamId: player.teamId,
          level: 'success',
          text: `${player.name} 成功携带物资撤离回庇护所！`
        });
        completions.push({
          playerId: player.playerId,
          outcome: 'EXTRACTED',
          reason: '已从回归点安全撤离',
          extractedItems: extracted,
          securedItems: secured,
          lostItems: [],
          totalValue: calcStacksValue(combined),
          durabilityLost: 0,
          durationSec: runtime.elapsedSec
        });
      }
    } else {
      // No hold / out of range / diving: cancel immediately rather than decaying slowly.
      player.extractionProgressSec = 0;
    }
  }

  // Step sea POIs (channel/pry open when an alive human player holds position inside radius)
  for (const poi of s.pois ?? []) {
    if (poi.looted) continue;
    const nearbyPlayer = s.players.find(
      (p) => !p.isBot && p.alive && !p.extracted && Math.hypot(p.x - poi.x, p.z - poi.z) <= poi.radius
    );
    if (!nearbyPlayer) {
      poi.progressSec = Math.max(0, poi.progressSec - dt * 0.4);
      continue;
    }
    poi.progressSec = Math.min(poi.channelRequiredSec, poi.progressSec + dt);
    if (poi.progressSec >= poi.channelRequiredSec) {
      poi.looted = true;
      const tpl = POI_TEMPLATES.find((t) => t.kind === poi.kind) ?? POI_TEMPLATES[0];
      for (let k = 0; k < tpl.drops.length; k++) {
        const itemId = tpl.drops[k];
        const ang = (k / tpl.drops.length) * Math.PI * 2 + 0.4;
        const dist = 2.8 + (k % 2) * 1.4;
        const depth = SURFACE_LOOT_IDS.has(itemId) ? 0 : -1.5;
        s.lootNodes.push({
          uid: allocUid(runtime, 'poiloot'),
          itemId,
          qty: 1,
          x: poi.x + Math.cos(ang) * dist,
          y: depth,
          z: poi.z + Math.sin(ang) * dist,
          band: 3,
          rarity: ITEMS[itemId].rarity,
          collected: false
        });
      }
      advanceRaidBounty(runtime, 'open_poi', 1, notices);
      notices.push({
        playerId: nearbyPlayer.playerId,
        level: 'success',
        text: `📦 成功撬开【${poi.name}】！周边浮出大批高价值物资，快用钩爪捞取！`
      });
    }
  }

  // Age out tactical team pings
  if (s.pings && s.pings.length > 0) {
    for (let i = s.pings.length - 1; i >= 0; i--) {
      s.pings[i].ttlSec -= dt;
      if (s.pings[i].ttlSec <= 0) s.pings.splice(i, 1);
    }
  }

  // Step pirate AI (first-run teaching raids keep pirates from aggroing during protection)
  stepPiratesAi({
    pirates: s.pirates,
    players: runtime.teachingProtectSec > 0 ? [] : s.players,
    beacons: s.beacons,
    projectiles: s.projectiles,
    dt,
    rng: runtime.rng,
    allocUid: (prefix) => allocUid(runtime, prefix)
  });

  stepSharksAi(runtime, dt, notices, completions);

  // Step projectiles (pirates vs players & PvP across distinct teams)
  for (let i = s.projectiles.length - 1; i >= 0; i--) {
    const proj = s.projectiles[i];
    proj.ttlSec -= dt;
    proj.x += proj.vx * dt;
    proj.y += proj.vy * dt;
    proj.z += proj.vz * dt;
    if (proj.ttlSec <= 0) {
      s.projectiles.splice(i, 1);
      continue;
    }

    let consumed = false;
    if (!proj.isPirate) {
      // Check pirate hits
      for (let pi = s.pirates.length - 1; pi >= 0; pi--) {
        const pir = s.pirates[pi];
        if (Math.hypot(pir.x - proj.x, 0.5 - proj.y, pir.z - proj.z) <= 2.3) {
          consumed = true;
          applyPirateDamage(runtime, pi, proj.damage, proj.ownerId, notices);
          break;
        }
      }
    }

    if (!consumed && proj.isPirate) {
      // Rival sea factions exchange fire too. Same-faction boats are ignored.
      for (let pi = s.pirates.length - 1; pi >= 0; pi--) {
        const pir = s.pirates[pi];
        if (pir.uid === proj.ownerId) continue;
        if (proj.faction && pir.faction === proj.faction) continue;
        if (pir.aiState === 'STUNNED') continue;
        if (Math.hypot(pir.x - proj.x, 0.5 - proj.y, pir.z - proj.z) > 2.3) continue;
        pir.hp -= proj.damage;
        consumed = true;
        if (pir.hp <= 0) {
          const bag = createPirateLootBag(runtime.rng, allocUid(runtime, 'pbag'), pir);
          s.lootBags.push(bag);
          s.pirates.splice(pi, 1);
          const attacker = s.pirates.find((p) => p.uid === proj.ownerId);
          notices.push({
            level: 'success',
            text: `${attacker?.name ?? '敌对船队'} 击沉了 ${pir.name}，残骸物资漂在海面`
          });
        }
        break;
      }
    }

    if (!consumed && !proj.isPirate) {
      for (let si = s.sharks.length - 1; si >= 0; si--) {
        const shark = s.sharks[si];
        if (Math.hypot(shark.x - proj.x, 0.15 - proj.y, shark.z - proj.z) > 2.8) continue;
        consumed = true;
        applySharkDamage(runtime, si, proj.damage, proj.ownerId, notices);
        break;
      }
    }

    if (!consumed) {
      for (const pl of s.players) {
        if (!pl.alive || pl.extracted) continue;
        if (pl.playerId === proj.ownerId) continue;
        // No friendly fire among teammates
        if (pl.teamId === proj.teamId) continue;
        const hit = options?.hitTestPlayerAt
          ? options.hitTestPlayerAt(proj, pl)
          : Math.hypot(pl.x - proj.x, pl.y + 0.5 - proj.y, pl.z - proj.z) <= 1.9;
        if (hit) {
          consumed = true;
          const cause = proj.isPirate ? '海盗火力击沉' : '遭敌对海员击倒抢夺';
          applyDamageToPlayer(runtime, pl, proj.damage, proj.ownerId, cause, notices, completions);
          break;
        }
      }
    }

    if (consumed) {
      s.projectiles.splice(i, 1);
    }
  }

  // Age out abandoned loot bags
  for (let i = s.lootBags.length - 1; i >= 0; i--) {
    s.lootBags[i].ttlSec -= dt;
    if (s.lootBags[i].ttlSec <= 0) s.lootBags.splice(i, 1);
  }

  // Timeout check: remaining living unextracted players perish in the mega-storm
  if (s.timeRemainingSec <= 0) {
    for (const pl of s.players) {
      if (pl.alive && !pl.extracted) {
        pl.alive = false;
        const dropRes = resolveDeathDrop(
          pl.inventory,
          pl.gear,
          runtime.snapshot.teaching
            ? FIRST_RUN_CONFIG.teachingDeathDurabilityLoss
            : GEAR_CONFIG.deathDurabilityLoss
        );
        completions.push({
          playerId: pl.playerId,
          outcome: 'TIMEOUT',
          reason: '海潮封锁超时未能赶回回归点，主背包遗失在深海',
          extractedItems: [],
          securedItems: dropRes.secured,
          lostItems: dropRes.dropped,
          totalValue: calcStacksValue(dropRes.secured),
          durabilityLost: dropRes.durabilityLost,
          durationSec: runtime.elapsedSec
        });
      }
    }
    captures.push(...runtime.capturedPirates.splice(0));
    return { notices, completions, captures, finished: true };
  }

  const anyHumanActive = s.players.some((p) => !p.isBot && p.alive && !p.extracted);
  captures.push(...runtime.capturedPirates.splice(0));
  return { notices, completions, captures, finished: !anyHumanActive };
}
