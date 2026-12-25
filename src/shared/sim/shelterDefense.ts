import { BUILDINGS, RAFT_GRID_CONFIG, buildingCells, buildingCenter, isDecorBuilding } from '../config/buildings.ts';
import { BARRICADE_CONFIG, BARRICADE_SIDES, BARRICADE_SIDE_VECTORS } from '../config/barricades.ts';
import {
  OPPOSITE_WALL_SIDE,
  WALL_DEFS,
  WALL_SIDE_VECTORS,
  WATER_BOOM_FIELD_RADIUS,
  getWallSpec,
  isLivingWall,
  wallCollisionCenter,
  wallStands
} from '../config/walls.ts';
import { CORAL_REST_SEC, SHRIMP, SHRIMP_FLIGHT_SEC, SHRIMP_PUSH_REF_RADIUS } from '../config/guard.ts';
import { SHELTER_DEFENSE_CONFIG, shelterFishStats } from '../config/shelterDefense.ts';
import { HOSTILE_FISH, isHostileFishKind } from '../config/hostileFish.ts';
import { enemyPowerMultiplier } from '../config/progression.ts';
import { POWER_CONFIG } from '../config/power.ts';
import { GEAR_CONFIG } from '../config/timeAndSurvival.ts';
import type {
  BarricadeSide,
  MicroWeatherZone,
  PlacedBuilding,
  RaftTile,
  RaftWallState,
  ShelterDefenseEvent,
  ShelterDefenseShot,
  ShelterDefenseState,
  ShelterFishKind,
  ShelterFishState,
  ShelterState
} from '../types.ts';
import { shrimpMark, shrimpSide, shrimpWaveCuts } from './guardOps.ts';
import { addItemToUnlimitedStacks } from './inventory.ts';

const EDGE_DIRS: Array<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
];

const FISH_KINDS: ShelterFishKind[] = [
  'darter',
  'mutant',
  'puffer',
  'armor',
  'shark',
  'storm_eel',
  'fog_angler',
  'chainsaw_sawfish',
  'mine_puffer',
  'acid_archerfish',
  'storm_manta',
  'vortex_swordfish',
  'frost_hail_whale'
];

function normalizeFishKind(kind: ShelterFishKind): ShelterFishKind {
  return FISH_KINDS.includes(kind) ? kind : 'mutant';
}

function hash01(...nums: number[]): number {
  let h = 2166136261;
  for (const n of nums) {
    h ^= Math.imul(n | 0, 374761393);
    h = Math.imul(h, 16777619);
    h ^= h >>> 13;
  }
  return ((h >>> 0) % 10000) / 10000;
}

function uidSeed(uid: string): number {
  let h = 0;
  for (let i = 0; i < uid.length; i++) h = (Math.imul(h, 31) + uid.charCodeAt(i)) | 0;
  return ((h >>> 0) % 10000) / 10000;
}

function key(gx: number, gz: number): string {
  return `${gx},${gz}`;
}

/** Fresh wave state for a new or migrated save. */
export function createInitialShelterDefenseState(): ShelterDefenseState {
  return {
    phase: 'LOCKED',
    wave: 0,
    prepSec: 0,
    clearHoldSec: 0,
    fish: [],
    shots: [],
    focusUid: null,
    events: [],
    surgeTimerSec: SHELTER_DEFENSE_CONFIG.surgeIntervalSec,
    surgeWarnSec: 0,
    surgeSeq: 0,
    kills: 0,
    wavesCleared: 0,
    integrity: 100,
    tileHits: [],
    wallHits: [],
    nextEventId: 1,
    nextShotId: 1,
    nextFishId: 1,
    shatters: [],
    nextShatterId: 1,
    microWeather: [],
    nextMicroWeatherId: 1
  };
}

/** Defensive normalization so saves created before the wave system keep loading. */
export function normalizeShelterDefense(raw: unknown): ShelterDefenseState {
  const base = createInitialShelterDefenseState();
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Partial<ShelterDefenseState>;
  const phase: ShelterDefenseState['phase'] =
    r.phase === 'PREP' || r.phase === 'WAVE' || r.phase === 'CLEAR' || r.phase === 'LOCKED'
      ? r.phase
      : 'LOCKED';
  return {
    ...base,
    phase,
    wave: typeof r.wave === 'number' ? Math.max(0, Math.floor(r.wave)) : 0,
    prepSec: typeof r.prepSec === 'number' ? r.prepSec : 0,
    clearHoldSec: typeof r.clearHoldSec === 'number' ? r.clearHoldSec : 0,
    fish: Array.isArray(r.fish)
      ? r.fish
          .filter((f) => typeof f === 'object' && f !== null)
          .map((f) => {
            const kind = normalizeFishKind((f as ShelterFishState).kind);
            const stats = shelterFishStats(kind, 1);
            return {
              ...(f as ShelterFishState),
              kind,
              collisionRadius:
                typeof (f as ShelterFishState).collisionRadius === 'number'
                  ? (f as ShelterFishState).collisionRadius
                  : stats.collisionRadius,
              attackKind: (f as ShelterFishState).attackKind ?? stats.attackKind,
              attackAnimSec: 0,
              aiState: 'APPROACH',
              stateTimerSec: 0,
              chargeSec: 0,
              targetUid: null
            };
          })
      : [],
    shots: [],
    focusUid: typeof r.focusUid === 'string' && r.focusUid.length > 0 ? r.focusUid : null,
    events: [],
    surgeTimerSec:
      typeof r.surgeTimerSec === 'number' ? r.surgeTimerSec : SHELTER_DEFENSE_CONFIG.surgeIntervalSec,
    surgeWarnSec: 0,
    kills: typeof r.kills === 'number' ? r.kills : 0,
    wavesCleared: typeof r.wavesCleared === 'number' ? r.wavesCleared : 0,
    tileHits: [],
    wallHits: [],
    nextEventId: typeof r.nextEventId === 'number' ? r.nextEventId : 1,
    nextShotId: typeof r.nextShotId === 'number' ? r.nextShotId : 1,
    nextFishId: typeof r.nextFishId === 'number' ? r.nextFishId : 1,
    shatters: [],
    nextShatterId:
      typeof r.nextShatterId === 'number' && Number.isFinite(r.nextShatterId)
        ? Math.max(1, Math.floor(r.nextShatterId))
        : 1,
    microWeather: [],
    nextMicroWeatherId:
      typeof r.nextMicroWeatherId === 'number' && Number.isFinite(r.nextMicroWeatherId)
        ? Math.max(1, Math.floor(r.nextMicroWeatherId))
        : 1
  };
}

/** Adds a HUD event that is also replicated through the authoritative snapshot. */
export function pushDefenseEvent(
  def: ShelterDefenseState,
  level: ShelterDefenseEvent['level'],
  text: string
): void {
  def.events.push({ id: def.nextEventId++, level, text, ageSec: 0 });
  if (def.events.length > 10) def.events.splice(0, def.events.length - 10);
}

/** Queues a one-shot world-space shatter burst for the renderer (walls, deck, facilities). */
export function pushShatter(
  shelter: ShelterState,
  x: number,
  z: number,
  kind: 'tile' | 'wall' | 'building' | 'barricade',
  color: string
): void {
  const def = shelter.defense;
  if (!def) return;
  if (!Array.isArray(def.shatters)) def.shatters = [];
  def.shatters.push({ id: def.nextShatterId++, x, z, kind, color, ageSec: 0 });
  if (def.shatters.length > 24) def.shatters.splice(0, def.shatters.length - 24);
}

/** True when at least one of the four neighbouring cells is water. Runs per fish per tick. */
function isEdgeTile(tiles: readonly RaftTile[], tile: RaftTile): boolean {
  let neighbours = 0;
  for (const t of tiles) {
    if (Math.abs(t.gx - tile.gx) + Math.abs(t.gz - tile.gz) === 1) neighbours += 1;
  }
  return neighbours < EDGE_DIRS.length;
}

/** Slack that keeps a fish resting exactly against the hull from counting as inside it. */
const HULL_CONTACT_EPS = 0.001;

/** True when a body of this clearance at (x, z) would overlap a deck tile. */
function deckBlocks(shelter: ShelterState, x: number, z: number, clearance: number): boolean {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const reach = step * 0.5 + clearance - HULL_CONTACT_EPS;
  for (const t of shelter.tiles) {
    if (Math.abs(x - t.gx * step) < reach && Math.abs(z - t.gz * step) < reach) return true;
  }
  return false;
}

/**
 * Hard collision with the deck itself (the union of its tiles, so bays and missing plates are
 * open water). A fish that just moved from (fromX, fromZ) into the deck slides along the hull
 * instead; one that is already inside (a plate was laid over it, old saves) is put back into the
 * open sea on the nearest side. Returns true when the deck was in the way.
 */
function keepFishOffDeck(
  fish: ShelterFishState,
  shelter: ShelterState,
  clearance: number,
  fromX: number,
  fromZ: number
): boolean {
  if (!deckBlocks(shelter, fish.x, fish.z, clearance)) return false;
  if (!deckBlocks(shelter, fromX, fromZ, clearance)) {
    if (!deckBlocks(shelter, fish.x, fromZ, clearance)) fish.z = fromZ;
    else if (!deckBlocks(shelter, fromX, fish.z, clearance)) fish.x = fromX;
    else {
      fish.x = fromX;
      fish.z = fromZ;
    }
    return true;
  }
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const reach = step * 0.5 + clearance;
  let west = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.POSITIVE_INFINITY;
  let south = Number.NEGATIVE_INFINITY;
  for (const t of shelter.tiles) {
    const tx = t.gx * step;
    const tz = t.gz * step;
    if (Math.abs(fish.z - tz) < reach) {
      west = Math.min(west, tx - reach);
      east = Math.max(east, tx + reach);
    }
    if (Math.abs(fish.x - tx) < reach) {
      north = Math.min(north, tz - reach);
      south = Math.max(south, tz + reach);
    }
  }
  const nearest = Math.min(fish.x - west, east - fish.x, fish.z - north, south - fish.z);
  if (nearest === fish.x - west) fish.x = west;
  else if (nearest === east - fish.x) fish.x = east;
  else if (nearest === fish.z - north) fish.z = north;
  else fish.z = south;
  return true;
}

/** Sends a fish after the exposed plate closest to it. */
function retargetNearestPlate(fish: ShelterFishState, shelter: ShelterState): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const tile of edgeTiles(shelter)) {
    const d = Math.hypot(tile.gx * step - fish.x, tile.gz * step - fish.z);
    if (d >= bestDist) continue;
    bestDist = d;
    fish.targetGx = tile.gx;
    fish.targetGz = tile.gz;
  }
}

function raftCenter(shelter: ShelterState): { x: number; z: number; radius: number } {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  if (shelter.tiles.length === 0) return { x: 0, z: 0, radius: 8 };
  let sx = 0;
  let sz = 0;
  for (const t of shelter.tiles) {
    sx += t.gx * step;
    sz += t.gz * step;
  }
  const cx = sx / shelter.tiles.length;
  const cz = sz / shelter.tiles.length;
  let radius = 0;
  for (const t of shelter.tiles) radius = Math.max(radius, Math.hypot(t.gx * step - cx, t.gz * step - cz));
  return { x: cx, z: cz, radius };
}

function edgeTiles(shelter: ShelterState): RaftTile[] {
  const cells = new Set(shelter.tiles.map((t) => key(t.gx, t.gz)));
  const edges = shelter.tiles.filter((t) =>
    EDGE_DIRS.some(([dx, dz]) => !cells.has(key(t.gx + dx, t.gz + dz)))
  );
  return edges.length > 0 ? edges : shelter.tiles;
}

function buildingAt(shelter: ShelterState, gx: number, gz: number): PlacedBuilding | undefined {
  return shelter.buildings.find(
    (b) =>
      (b.gx === gx && b.gz === gz) ||
      buildingCells(b.gx, b.gz, b.kind).some((cell) => cell.gx === gx && cell.gz === gz)
  );
}

function tierDamageMult(tile: RaftTile): number {
  return tile.tier >= 3 ? 0.3 : tile.tier === 2 ? 0.55 : 1.0;
}

function turretCount(shelter: ShelterState): number {
  return shelter.buildings.filter((b) => b.kind === 'defense_turret' && b.hp > 0).length;
}

function recalcIntegrity(shelter: ShelterState): void {
  if (!shelter.defense) return;
  let cur = 0;
  let max = 0;
  for (const tile of shelter.tiles) {
    cur += Math.max(0, tile.hp);
    max += Math.max(1, tile.maxHp);
  }
  shelter.defense.integrity = max > 0 ? Math.max(0, Math.min(100, Math.round((cur / max) * 100))) : 0;
}

/** Applies bite/surge damage to a raft tile and the facility standing on it. */
function pushTileHit(shelter: ShelterState, tile: RaftTile): void {
  const def = shelter.defense;
  if (!def) return;
  const existing = def.tileHits.find((h) => h.gx === tile.gx && h.gz === tile.gz);
  if (existing) {
    existing.ageSec = 0;
  } else {
    def.tileHits.push({ gx: tile.gx, gz: tile.gz, ageSec: 0 });
    if (def.tileHits.length > 20) def.tileHits.shift();
  }
}

/** Raises / refreshes the floating durability bar of a freshly damaged wall. */
function pushWallHit(shelter: ShelterState, wall: RaftWallState): void {
  const def = shelter.defense;
  if (!def) return;
  if (!Array.isArray(def.wallHits)) def.wallHits = [];
  const existing = def.wallHits.find((h) => h.uid === wall.uid);
  if (existing) existing.ageSec = 0;
  else {
    def.wallHits.push({ uid: wall.uid, ageSec: 0 });
    if (def.wallHits.length > 24) def.wallHits.shift();
  }
}

/**
 * Ordered barriers between an incoming hit and the deck:
 * floating water obstacles first (they sit in the water in front of the deck), then the modular
 * walls standing on that deck cell (full-cell blocks always, half-cell walls only on the struck
 * side). The old edge barricades are the last line.
 */
function wallsInPath(
  shelter: ShelterState,
  tile: RaftTile,
  side: BarricadeSide | null
): RaftWallState[] {
  const walls = shelter.walls ?? [];
  const out: RaftWallState[] = [];
  if (side) {
    const v = BARRICADE_SIDE_VECTORS[side];
    for (const w of walls) {
      if (WALL_DEFS[w.kind]?.footprint !== 'water_cell') continue;
      if (w.gx !== tile.gx + v.dx || w.gz !== tile.gz + v.dz) continue;
      if (w.side !== OPPOSITE_WALL_SIDE[side]) continue;
      out.push(w);
    }
  }
  for (const w of walls) {
    const blueprint = WALL_DEFS[w.kind];
    if (!blueprint || blueprint.footprint === 'water_cell') continue;
    if (w.gx !== tile.gx || w.gz !== tile.gz) continue;
    if (side && blueprint.footprint === 'deck_half' && w.side !== side) continue;
    out.push(w);
  }
  return out;
}

/** Removes a destroyed wall and broadcasts the loss to the HUD. Coral leaves its frame to grow on. */
function destroyWall(shelter: ShelterState, wall: RaftWallState): void {
  const def = shelter.defense;
  if (isLivingWall(wall.kind)) {
    wall.hp = 0;
    wall.broken = true;
    const at = wallCollisionCenter(wall.kind, wall.side, wall.gx, wall.gz, RAFT_GRID_CONFIG.tileSizeMeters);
    pushShatter(shelter, at.x, at.z, 'wall', WALL_DEFS[wall.kind].color);
    pushDefenseEvent(def, 'warn', `🪸 一段${WALL_DEFS[wall.kind].name}被打光，只剩钢架，长回三成前挡不住东西。`);
    return;
  }
  const idx = (shelter.walls ?? []).indexOf(wall);
  if (idx >= 0) shelter.walls.splice(idx, 1);
  if (def?.wallHits) def.wallHits = def.wallHits.filter((h) => h.uid !== wall.uid);
  const name = WALL_DEFS[wall.kind]?.name ?? '围墙';
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const center = wallCollisionCenter(wall.kind, wall.side, wall.gx, wall.gz, step);
  pushShatter(shelter, center.x, center.z, 'wall', WALL_DEFS[wall.kind]?.color ?? '#f97316');
  pushDefenseEvent(def, 'danger', `${name} 被摧毁了！`);
}

/**
 * Damage flows: floating obstacle -> modular wall -> legacy barricade -> deck tile.
 * Spiked walls reflect a share of everything they absorb back onto the attacker.
 * `hits` is how many bites this call stands for: an attack that grinds on every tick passes a
 * fraction, so the flat part of the reflection stays per bite and not per tick.
 */
function damageTileAndBuilding(
  shelter: ShelterState,
  tile: RaftTile,
  damage: number,
  source: 'fish' | 'surge',
  attacker?: { x: number; z: number },
  attackerFish?: ShelterFishState,
  hits = 1
): void {
  const def = shelter.defense;
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  let remaining = damage;

  let side: (typeof BARRICADE_SIDES)[number] | null = null;
  if (attacker) {
    const dx = attacker.x - tile.gx * step;
    const dz = attacker.z - tile.gz * step;
    side = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'E' : 'W') : (dz > 0 ? 'S' : 'N');
  }

  // Modular walls absorb first and bite back through their spikes / barbed wire.
  let reflected = 0;
  for (const wall of wallsInPath(shelter, tile, side)) {
    if (!wallStands(wall)) continue;
    const spec = getWallSpec(wall.kind, wall.level);
    const absorbed = Math.min(wall.hp, remaining);
    wall.hp = Math.max(0, wall.hp - absorbed);
    if (isLivingWall(wall.kind)) wall.restSec = CORAL_REST_SEC;
    remaining -= absorbed;
    reflected += absorbed * spec.reflectRatio + spec.reflectFlat * hits;
    // Lv3 reinforced barrel walls weld the barbed wire to the base grid: a nasty shock.
    if (spec.contactDps && attackerFish) reflected += spec.contactDps * 1.2 * hits;
    pushWallHit(shelter, wall);
    pushTileHit(shelter, tile);
    if (wall.hp <= 0) destroyWall(shelter, wall);
    if (remaining <= 0.01) break;
  }
  if (reflected > 0 && attackerFish) {
    attackerFish.hp -= reflected;
    attackerFish.biteFlashSec = Math.max(attackerFish.biteFlashSec, 0.22);
  }
  if (remaining <= 0.01) return;

  const walls = shelter.barricades.filter((w) => w.gx === tile.gx && w.gz === tile.gz && (!side || w.side === side));
  const wall = walls.find((w) => w.hp > 0) ?? (source === 'surge' ? shelter.barricades.find((w) => w.gx === tile.gx && w.gz === tile.gz && w.hp > 0) : undefined);
  if (wall && wall.hp > 0) {
    const absorbed = Math.min(wall.hp, remaining * BARRICADE_CONFIG.absorbMultiplier);
    wall.hp = Math.max(0, wall.hp - absorbed);
    remaining -= absorbed;
    pushTileHit(shelter, tile);
    if (wall.hp <= 0) {
      const idx = shelter.barricades.indexOf(wall);
      if (idx >= 0) shelter.barricades.splice(idx, 1);
      pushShatter(
        shelter,
        wall.gx * step + (wall.side === 'E' ? step * 0.5 : wall.side === 'W' ? -step * 0.5 : 0),
        wall.gz * step + (wall.side === 'N' ? -step * 0.5 : wall.side === 'S' ? step * 0.5 : 0),
        'barricade',
        '#9ca3af'
      );
      pushDefenseEvent(def, 'danger', `一排 ${BARRICADE_CONFIG.name} 被摧毁了！`);
    }
    if (remaining <= 0.01) return;
  }

  const b = buildingAt(shelter, tile.gx, tile.gz);
  // A facility anchors the deck plate: incoming attacks deal only 60% to the tile.
  const buildingProtection = b && !isDecorBuilding(b.kind) ? 0.6 : 1;
  const dealt = remaining * tierDamageMult(tile) * buildingProtection;
  const hadHp = tile.hp > 0;
  tile.hp = Math.max(0, tile.hp - dealt);
  if (hadHp && tile.hp <= 0) {
    pushShatter(shelter, tile.gx * step, tile.gz * step, 'tile', '#b45309');
    // Decks are structural, not repairable HP sponges: a broken plate is removed and must
    // be re-laid before anything can be built in that cell again.
    if (shelter.tiles.length > 1) {
      const tileIdx = shelter.tiles.findIndex((t) => t.gx === tile.gx && t.gz === tile.gz);
      if (tileIdx >= 0) shelter.tiles.splice(tileIdx, 1);
      const brokenBuilding = buildingAt(shelter, tile.gx, tile.gz);
      if (brokenBuilding) {
        const bi = shelter.buildings.indexOf(brokenBuilding);
        if (bi >= 0) shelter.buildings.splice(bi, 1);
        pushShatter(shelter, tile.gx * step, tile.gz * step, 'building', BUILDINGS[brokenBuilding.kind]?.color ?? '#f59e0b');
      }
      // Anything standing on the plate falls with it, so its collision disappears with the deck.
      if (Array.isArray(shelter.walls)) {
        shelter.walls = shelter.walls.filter((w) => w.gx !== tile.gx || w.gz !== tile.gz);
      }
      if (Array.isArray(shelter.barricades)) {
        shelter.barricades = shelter.barricades.filter((w) => w.gx !== tile.gx || w.gz !== tile.gz);
      }
      pushDefenseEvent(def, 'danger', '💥 一块甲板碎裂落海！需要在原位置重新铺设甲板才能再建造。');
    } else {
      tile.hp = 1;
      pushDefenseEvent(def, 'danger', '💥 最后一块甲板濒临碎裂，先补铺甲板！');
    }
    recalcIntegrity(shelter);
    return;
  }
  pushTileHit(shelter, tile);
  if (!b || b.hp <= 0) return;
  b.hp = Math.max(0, b.hp - dealt * 1.15);
  if (b.hp <= 0) {
    const name = BUILDINGS[b.kind]?.name ?? '设施';
    const idx = shelter.buildings.indexOf(b);
    if (idx >= 0) shelter.buildings.splice(idx, 1);
    const bPos = buildingCenter(b.gx, b.gz, b.kind, step);
    pushShatter(shelter, bPos.x, bPos.z, 'building', BUILDINGS[b.kind]?.color ?? '#f59e0b');
    pushDefenseEvent(
      def,
      'danger',
      source === 'surge' ? `巨浪摧毁了 ${name}！` : `鱼群咬毁了 ${name}！`
    );
  }
}

/** Shared damage entry point (defense sim + deterministic tests/tools). */
export function damageShelterTile(
  shelter: ShelterState,
  gx: number,
  gz: number,
  damage: number,
  source: 'fish' | 'surge',
  attacker?: { x: number; z: number },
  attackerFish?: ShelterFishState
): void {
  const tile = shelter.tiles.find((t) => t.gx === gx && t.gz === gz);
  if (!tile) return;
  damageTileAndBuilding(shelter, tile, damage, source, attacker, attackerFish);
}

function spawnFish(shelter: ShelterState, wave: number): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const def = shelter.defense;
  const { x: cx, z: cz, radius } = raftCenter(shelter);
  const edges = edgeTiles(shelter);
  const count = Math.min(
    cfg.maxFishAlive,
    Math.round(cfg.fishBaseCount + (wave - 1) * cfg.fishCountPerWave)
  );
  const normalKinds: ShelterFishKind[] = ['chainsaw_sawfish', 'chainsaw_sawfish', 'mine_puffer'];
  const storm = shelter.weatherPhase === 'STORM_ACTIVE';
  const warning = shelter.weatherPhase === 'STORM_WARNING';
  for (let i = 0; i < count; i++) {
    let kind: ShelterFishKind = normalKinds[i % normalKinds.length];
    if (
      wave >= HOSTILE_FISH.storm_manta.minWave &&
      storm &&
      i === 3
    ) {
      kind = 'storm_manta';
    } else if (
      wave >= HOSTILE_FISH.vortex_swordfish.minWave &&
      (warning || storm) &&
      i === 4
    ) {
      kind = 'vortex_swordfish';
    } else if (
      wave >= HOSTILE_FISH.frost_hail_whale.minWave &&
      storm &&
      i === 5
    ) {
      kind = 'frost_hail_whale';
    } else if (wave >= HOSTILE_FISH.acid_archerfish.minWave && i % 4 === 2) {
      kind = 'acid_archerfish';
    } else if (wave >= HOSTILE_FISH.mine_puffer.minWave && i % 5 === 1) {
      kind = 'mine_puffer';
    }
    const stats = shelterFishStats(kind, wave, shelter.weatherPhase, enemyPowerMultiplier(shelter));
    const angle = (i / count) * Math.PI * 2 + hash01(wave, i) * 0.55;
    const r = radius + cfg.spawnRadiusPadding + hash01(wave, i, 2) * 4;
    const target = edges[Math.floor(hash01(wave, i, 3) * edges.length)];
    def.fish.push({
      uid: `fish_${def.nextFishId++}`,
      kind,
      x: cx + Math.cos(angle) * r,
      y: 0.2,
      z: cz + Math.sin(angle) * r,
      angle: Math.atan2(cx - (cx + Math.cos(angle) * r), cz - (cz + Math.sin(angle) * r)),
      hp: stats.hp,
      maxHp: stats.hp,
      speed: stats.speed,
      targetGx: target.gx,
      targetGz: target.gz,
      biteCooldownSec: 0.4 + i * 0.12,
      biteFlashSec: 0,
      collisionRadius: stats.collisionRadius,
      attackKind: stats.attackKind,
      attackAnimSec: 0,
      aiState: 'APPROACH',
      stateTimerSec: 0,
      chargeSec: 0,
      targetUid: null,
      scale: stats.scale
    });
  }
  const boss = def.fish.find((f) => f.kind === 'frost_hail_whale');
  if (boss) {
    pushDefenseEvent(
      def,
      'danger',
      '⚠ 霜雾冰雹鲸来袭！锅盖雷达可破雾，优先集火这只气象 Boss！'
    );
  } else if (def.fish.some((f) => f.kind === 'storm_manta' || f.kind === 'vortex_swordfish')) {
    pushDefenseEvent(def, 'warn', '⚠ 气象精英鱼出现：注意雷云 / 水龙卷预警圈！');
  }
}

/**
 * Continuous mode: exactly one fish per timer. No schools, no fake "wave cleared" pauses.
 * Spawn cadence and threat rise with captain level; the base interval stays deliberately slow.
 */
function spawnSingleFish(shelter: ShelterState): ShelterFishState | null {
  const def = shelter.defense;
  const cfg = SHELTER_DEFENSE_CONFIG;
  const edges = edgeTiles(shelter);
  if (edges.length === 0) return null;
  const { x: cx, z: cz, radius } = raftCenter(shelter);
  const lvl = shelter.progression?.level ?? 1;
  const storm = shelter.weatherPhase === 'STORM_ACTIVE';
  const warning = shelter.weatherPhase === 'STORM_WARNING';
  const roll = Math.random();
  let kind: ShelterFishKind = 'darter';
  if (storm && lvl >= 30 && roll < 0.06) kind = 'frost_hail_whale';
  else if ((storm || warning) && lvl >= 20 && roll < 0.12) kind = 'vortex_swordfish';
  else if (storm && lvl >= 12 && roll < 0.2) kind = 'storm_manta';
  else if (lvl >= 7 && roll < 0.32) kind = 'acid_archerfish';
  else if (lvl >= 4 && roll < 0.4) kind = 'mine_puffer';
  else {
    const basic: ShelterFishKind[] =
      lvl >= 18
        ? ['shark', 'armor', 'mutant', 'puffer', 'darter']
        : lvl >= 10
          ? ['armor', 'mutant', 'puffer', 'darter']
          : lvl >= 5
            ? ['puffer', 'mutant', 'darter']
            : ['mutant', 'darter', 'darter'];
    kind = basic[Math.floor(Math.random() * basic.length)];
  }
  const threat = Math.max(1, Math.floor(lvl / 3));
  def.wave = Math.max(def.wave, threat);
  const stats = shelterFishStats(kind, def.wave, shelter.weatherPhase, enemyPowerMultiplier(shelter));
  const angle = Math.random() * Math.PI * 2;
  const r = radius + cfg.spawnRadiusPadding + Math.random() * 4;
  const target = edges[Math.floor(Math.random() * edges.length)];
  const fish: ShelterFishState = {
    uid: `fish_${def.nextFishId++}`,
    kind,
    x: cx + Math.cos(angle) * r,
    y: 0.2,
    z: cz + Math.sin(angle) * r,
    angle: Math.atan2(cx - (cx + Math.cos(angle) * r), cz - (cz + Math.sin(angle) * r)),
    hp: stats.hp,
    maxHp: stats.hp,
    speed: stats.speed,
    targetGx: target.gx,
    targetGz: target.gz,
    biteCooldownSec: 0.6,
    biteFlashSec: 0,
    collisionRadius: stats.collisionRadius,
    attackKind: stats.attackKind,
    attackAnimSec: 0,
    aiState: 'APPROACH',
    stateTimerSec: 0,
    chargeSec: 0,
    targetUid: null,
    scale: stats.scale
  };
  def.fish.push(fish);
  if (kind === 'frost_hail_whale') {
    pushDefenseEvent(def, 'danger', '⚠ 霜雾冰雹鲸来袭！优先集火这只气象 Boss！');
  } else if (kind === 'storm_manta' || kind === 'vortex_swordfish') {
    pushDefenseEvent(def, 'warn', '⚠ 气象精英鱼出现：注意雷云 / 水龙卷预警圈！');
  }
  return fish;
}

function beginWave(shelter: ShelterState): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const def = shelter.defense;
  def.wave += 1;
  def.phase = 'WAVE';
  def.prepSec = 0;
  def.surgeTimerSec = cfg.surgeIntervalSec;
  def.surgeWarnSec = 0;
  // Starving / miserable captives bolt for the pirate fleet the moment a raid begins.
  const captives = shelter.captives ?? [];
  for (let i = captives.length - 1; i >= 0; i--) {
    if (captives[i].morale >= POWER_CONFIG.captiveDefectMorale) continue;
    const [defector] = captives.splice(i, 1);
    pushDefenseEvent(def, 'danger', `${defector.name} 士气崩溃，趁鱼群来袭跳海逃回海盗阵营！`);
  }
  spawnFish(shelter, def.wave);
  pushDefenseEvent(
    def,
    'danger',
    `第 ${def.wave} 波鱼群来袭：${def.fish.length} 条${surgesActive(shelter) ? '，探测到巨浪正在靠近！' : ''}`
  );
}

/** HUD "提前迎击" action: skips the remaining prep countdown. */
export function startShelterDefenseWaveNow(shelter: ShelterState): { ok: boolean; reason?: string } {
  const def = shelter.defense;
  if (!def) return { ok: false, reason: '防御系统尚未初始化' };
  if (def.phase === 'LOCKED') return { ok: false, reason: '完成新手教学后才会解锁基地防御' };
  if (def.phase === 'WAVE') {
    // Kept as a debug/test trigger: request an immediate extra random school.
    def.wave += 1;
    def.prepSec = 12 + Math.random() * 14;
    if (def.fish.length < SHELTER_DEFENSE_CONFIG.maxFishAlive) spawnFish(shelter, def.wave);
    return { ok: true };
  }
  if (def.phase === 'CLEAR') return { ok: false, reason: '正在清理战场' };
  def.prepSec = 0;
  beginWave(shelter);
  return { ok: true };
}

/**
 * Player-marked focus target. Turrets always pick it first while it is in range and hit it
 * harder; the mark clears itself as soon as the fish is gone.
 */
export function setShelterFocusFish(
  shelter: ShelterState,
  fishUid: string | null
): { ok: boolean; reason?: string } {
  const def = shelter.defense;
  if (!def) return { ok: false, reason: '防御系统尚未初始化' };
  if (!fishUid) {
    def.focusUid = null;
    return { ok: true };
  }
  const fish = def.fish.find((f) => f.uid === fishUid && f.hp > 0);
  if (!fish) return { ok: false, reason: '目标鱼群已不在场' };
  def.focusUid = fish.uid;
  const name = isHostileFishKind(fish.kind) ? HOSTILE_FISH[fish.kind]?.name : undefined;
  pushDefenseEvent(def, 'info', `🎯 集火标记：${name ?? '鱼群'}（炮台优先锁定，伤害 +50%）`);
  return { ok: true };
}

/** Tied to the captain level and not to `def.wave`, which old saves can carry far ahead of it. */
function surgesActive(shelter: ShelterState): boolean {
  return (shelter.progression?.level ?? 1) >= SHELTER_DEFENSE_CONFIG.surgeFromLevel;
}

/** The coral in front of a plate takes its share of a rogue wave. Returns how much it took. */
function coralTakesWave(shelter: ShelterState, tile: RaftTile, damage: number): number {
  let coral: RaftWallState | null = null;
  let taken = 0;
  for (const w of shelter.walls ?? []) {
    if (!isLivingWall(w.kind) || !wallStands(w)) continue;
    const v = WALL_SIDE_VECTORS[w.side];
    if (w.gx + v.dx !== tile.gx || w.gz + v.dz !== tile.gz) continue;
    // A corner plate with coral on both sides is covered by the better one, not twice.
    const share = Math.min(w.hp, damage * (getWallSpec(w.kind, w.level).waveShare ?? 0));
    if (share <= taken) continue;
    coral = w;
    taken = share;
  }
  if (!coral) return 0;
  coral.hp = Math.max(0, coral.hp - taken);
  coral.restSec = CORAL_REST_SEC;
  pushWallHit(shelter, coral);
  if (coral.hp <= 0) destroyWall(shelter, coral);
  return taken;
}

/** Every shrimp fires once into the wave, so that its ring opens just as the wave arrives. */
function shrimpsMeetSwell(shelter: ShelterState): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  for (const b of shelter.buildings) {
    const side = shrimpSide(shelter, b);
    if (!side) continue;
    const v = WALL_SIDE_VECTORS[side];
    pushSnapShot(shelter.defense, b, 'swell', b.gx * step + v.dx * step * 1.4, b.gz * step + v.dz * step * 1.4);
  }
}

function stepSurge(shelter: ShelterState, dt: number): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const def = shelter.defense;
  if (!surgesActive(shelter)) return;
  if (def.surgeWarnSec > 0) {
    const early = def.surgeWarnSec > SHRIMP_FLIGHT_SEC;
    def.surgeWarnSec -= dt;
    if (early && def.surgeWarnSec <= SHRIMP_FLIGHT_SEC) shrimpsMeetSwell(shelter);
    if (def.surgeWarnSec <= 0) {
      const mitigation = Math.min(0.6, turretCount(shelter) * cfg.surgeTurretMitigationPerTurret);
      const damage = cfg.surgeDamage * (1 - mitigation);
      const edges = edgeTiles(shelter);
      const cuts = shrimpWaveCuts(shelter);
      let scattered = 0;
      let shielded = 0;
      for (const tile of edges) {
        const cut = damage * (cuts.get(key(tile.gx, tile.gz)) ?? 0);
        const taken = coralTakesWave(shelter, tile, damage - cut);
        scattered += cut;
        shielded += taken;
        if (damage - cut - taken > 0.01) damageTileAndBuilding(shelter, tile, damage - cut - taken, 'surge');
      }
      const helpers = [scattered > 0 ? '枪虾' : '', shielded > 0 ? '珊瑚' : ''].filter(Boolean).join('和');
      def.surgeSeq += 1;
      def.surgeTimerSec = cfg.surgeIntervalSec;
      pushDefenseEvent(
        def,
        'danger',
        `巨浪拍击外圈甲板！${turretCount(shelter) > 0 ? '炮台缓冲了部分冲击。' : '建造防御炮台可降低巨浪伤害。'}${
          helpers ? `${helpers}挡下 ${Math.round(scattered + shielded)} 点。` : ''
        }`
      );
    }
    return;
  }
  def.surgeTimerSec -= dt;
  if (def.surgeTimerSec <= 0) {
    def.surgeTimerSec = 0;
    def.surgeWarnSec = cfg.surgeWarnSec;
    pushDefenseEvent(def, 'warn', `巨浪预警：${cfg.surgeWarnSec.toFixed(0)} 秒后拍击基地外圈，立即加固！`);
  }
}

/** Hard cap on the visual shot list, so a huge base cannot grow it without bound. */
const MAX_DEFENSE_SHOTS = 24;

/**
 * Appends a shot and trims the list back to MAX_DEFENSE_SHOTS. Only shots that carry no
 * unresolved payload are dropped, so a stone still in flight is never discarded silently
 * (that would lose its damage) when a late-game base floods the list.
 */
function pushDefenseShot(def: ShelterDefenseState, shot: ShelterDefenseShot): void {
  def.shots.push(shot);
  for (let i = 0; i < def.shots.length && def.shots.length > MAX_DEFENSE_SHOTS; ) {
    if (def.shots[i].landed || def.shots[i].pendingDamage === undefined) {
      def.shots.splice(i, 1);
    } else {
      i++;
    }
  }
}

/** One jet of a snapping shrimp. The one at a fish carries its damage to where it lands. */
function pushSnapShot(
  def: ShelterDefenseState,
  b: PlacedBuilding,
  snap: 'fish' | 'swell',
  toX: number,
  toZ: number,
  mark?: ShelterFishState
): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  pushDefenseShot(def, {
    id: def.nextShotId++,
    fromUid: b.uid,
    level: b.level,
    snap,
    fromX: b.gx * step,
    fromY: 1.2,
    fromZ: b.gz * step,
    toX,
    toY: 0,
    toZ,
    ageSec: 0,
    flightSec: SHRIMP_FLIGHT_SEC,
    targetUid: mark?.uid,
    pendingDamage: mark ? SHRIMP[b.level].damage : undefined
  });
}

/** The ring opens: it hurts what is close to where the jet landed and throws it away from the shrimp. */
function landSnapShot(def: ShelterDefenseState, shot: ShelterDefenseShot): void {
  const spec = SHRIMP[shot.level ?? 1];
  for (const f of def.fish) {
    if (f.hp <= 0 || Math.hypot(f.x - shot.toX, f.z - shot.toZ) - f.collisionRadius > spec.ring) continue;
    f.hp -= shot.pendingDamage ?? 0;
    const dx = f.x - shot.fromX;
    const dz = f.z - shot.fromZ;
    const len = Math.hypot(dx, dz);
    if (len > 0.01) shoveFish(f, dx / len, dz / len, spec.push, SHRIMP_PUSH_REF_RADIUS);
  }
}

function stepShrimpFire(shelter: ShelterState, def: ShelterDefenseState, dt: number): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  for (const b of shelter.buildings) {
    if (b.kind !== 'snap_cannon' || b.hp <= 0 || (b.constructionSec ?? 0) > 0) continue;
    const spec = SHRIMP[b.level];
    // Acid slows the claw just as it slows the turrets.
    b.progressSec = Math.min(spec.everySec, (b.progressSec ?? 0) + dt / ((b.rustedSec ?? 0) > 0 ? 2 : 1));
    if (b.progressSec < spec.everySec) continue;
    const mark = shrimpMark(def, b.gx * step, b.gz * step, spec.range);
    if (!mark || !shrimpSide(shelter, b)) continue;
    b.progressSec = 0;
    pushSnapShot(def, b, 'fish', mark.x, mark.z, mark);
  }
}

/** Throws a fish along a heading: the Lv2 gust and the shrimp's ring. Heavy bodies give way less. */
function shoveFish(
  fish: ShelterFishState,
  dirX: number,
  dirZ: number,
  pushMeters: number = SHELTER_DEFENSE_CONFIG.turretGustPushMeters,
  refRadius: number = SHELTER_DEFENSE_CONFIG.turretGustPushRefRadius
): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  if ((fish.shove?.immuneSec ?? 0) > 0) return;
  const meters = pushMeters * Math.min(1, refRadius / Math.max(0.1, fish.collisionRadius));
  const speed = meters / cfg.turretGustPushSec;
  fish.shove = {
    vx: dirX * speed,
    vz: dirZ * speed,
    sec: cfg.turretGustPushSec,
    immuneSec: cfg.turretGustImmuneSec
  };
}

/**
 * The trait each turret level adds when its shot lands. `mark` is the fish that just took the
 * full hit, or undefined when it was already gone: a stone still splashes and a gust still blows
 * through, but a bolt with nothing to strike has nothing to jump from.
 */
function applyTurretTrait(
  def: ShelterDefenseState,
  shot: ShelterDefenseShot,
  mark: ShelterFishState | undefined
): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const damage = shot.pendingDamage ?? 0;
  if (shot.level === 3) {
    if (!mark) return;
    const struck = new Set<string>([mark.uid]);
    let from = mark;
    let jumpDamage = damage;
    for (let jump = 0; jump < cfg.turretChainJumps; jump++) {
      let next: ShelterFishState | undefined;
      let nextDist: number = cfg.turretChainRange;
      for (const f of def.fish) {
        if (f.hp <= 0 || struck.has(f.uid)) continue;
        const d = Math.hypot(f.x - from.x, f.z - from.z);
        if (d > nextDist) continue;
        nextDist = d;
        next = f;
      }
      if (!next) break;
      jumpDamage *= cfg.turretChainMult;
      next.hp -= jumpDamage;
      struck.add(next.uid);
      (shot.chain ??= []).push({ x: next.x, y: next.y, z: next.z });
      from = next;
    }
    return;
  }
  if (shot.level === 2) {
    const dx = shot.toX - shot.fromX;
    const dz = shot.toZ - shot.fromZ;
    const len = Math.hypot(dx, dz);
    if (len < 0.01) return;
    const ux = dx / len;
    const uz = dz / len;
    for (const f of def.fish) {
      if (f.hp <= 0) continue;
      if (f !== mark) {
        const rx = f.x - shot.fromX;
        const rz = f.z - shot.fromZ;
        const along = rx * ux + rz * uz;
        if (along < 0 || along > len + cfg.turretGustPierceMeters) continue;
        if (Math.abs(rx * uz - rz * ux) > cfg.turretGustHalfWidth) continue;
        f.hp -= damage * cfg.turretGustPierceMult;
      }
      shoveFish(f, ux, uz);
    }
    return;
  }
  for (const f of def.fish) {
    if (f === mark || f.hp <= 0) continue;
    if (Math.hypot(f.x - shot.toX, f.z - shot.toZ) > cfg.turretSplashRadius) continue;
    f.hp -= damage * cfg.turretSplashMult;
  }
}

/**
 * Ages every shot and settles the stones that reached the end of their flight.
 * A lobbed stone homes in on its mark while it flies, so the splash, the damage and the
 * kill all happen at one spot. The level's own trait then plays out around that spot.
 */
function resolveLandedShots(def: ShelterDefenseState, dt: number): void {
  for (const shot of def.shots) {
    shot.ageSec += dt;
    if (shot.landed || shot.pendingDamage === undefined) continue;
    const target = shot.targetUid ? def.fish.find((f) => f.uid === shot.targetUid) : undefined;
    if (target && target.hp > 0) {
      shot.toX = target.x;
      shot.toY = target.y;
      shot.toZ = target.z;
    }
    if (shot.ageSec < (shot.flightSec ?? 0.4)) continue;
    shot.landed = true;
    if (shot.snap) {
      landSnapShot(def, shot);
      continue;
    }
    if (!target || target.hp <= 0) {
      applyTurretTrait(def, shot, undefined);
      continue;
    }
    target.hp -= shot.pendingDamage;
    applyTurretTrait(def, shot, target);
    if (target.kind === 'vortex_swordfish' && target.aiState === 'TELEGRAPH') {
      target.aiState = 'STUNNED';
      target.stateTimerSec = 4;
      target.chargeSec = 0;
      pushDefenseEvent(def, 'success', '💥 声波/电击打断了龙卷剑鱼的蓄力，它眩晕 4 秒！');
    }
  }
  def.shots = def.shots.filter(
    (s) =>
      s.ageSec <
      (s.flightSec ?? 0.4) + (s.chain ? SHELTER_DEFENSE_CONFIG.turretChainShowSec : 0.06)
  );
}

/** Lobbed-stone flight time: a long throw hangs in the air longer, so the arc reads as a real throw. */
function shotFlightSec(distance: number): number {
  return Math.max(0.3, Math.min(0.62, 0.26 + distance * 0.022));
}

/** Apex height of the lob, scaled with distance so long shots clear the deck railings. */
function shotArcHeight(distance: number): number {
  return Math.max(0.7, Math.min(2.4, 0.55 + distance * 0.1));
}

function stepTurretFire(shelter: ShelterState, def: ShelterDefenseState, dt: number): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const turrets = shelter.buildings.filter(
    (b) => b.kind === 'defense_turret' && b.hp > 0 && (b.constructionSec ?? 0) <= 0
  );
  for (let ti = 0; ti < turrets.length; ti++) {
    const b = turrets[ti];
    b.progressSec = (b.progressSec ?? 0) + dt;
    const power = shelter.power;
    const overloaded = Boolean(
      power?.overload && power.charge >= POWER_CONFIG.overloadChargePerShot
    );
    const wiredPower = (shelter.links ?? []).some((l) => {
      if (l.kind !== 'power' || (l.toUid !== b.uid && l.fromUid !== b.uid)) return false;
      const otherUid = l.fromUid === b.uid ? l.toUid : l.fromUid;
      return shelter.buildings.some(
        (it) => it.uid === otherUid && it.hp > 0 && (it.constructionSec ?? 0) <= 0
      );
    });
    const gunner = (shelter.captives ?? []).find(
      (c) =>
        c.workKind === 'turret_gunner' &&
        c.assignmentUid === b.uid &&
        (c.stamina ?? 70) >= 20 &&
        (c.health ?? 100) > 0
    );
    const gunnerRateMult = gunner ? 1.25 * (gunner.specialty === 'defense' ? 1.15 : 1) : 1;
    const gunnerDmgMult = gunner ? 1.2 * (gunner.specialty === 'defense' ? 1.15 : 1) : 1;
    const cooldown =
      (cfg.turretCooldownSec *
        ((b.rustedSec ?? 0) > 0 ? 2 : 1)) /
      ((overloaded ? POWER_CONFIG.overloadTurretRateMult : 1) * (wiredPower ? 1.15 : 1) * gunnerRateMult);
    if (b.progressSec < cooldown) continue;
    const radar = shelter.buildings.some((it) => it.kind === 'wok_radar' && it.hp > 0);
    const frostPenalty = !radar && (def.microWeather ?? []).some((z) => z.type === 'frost_fog_hail');
    const range =
      (cfg.turretRangeBase + (b.level - 1) * cfg.turretRangePerLevel) *
      (frostPenalty ? 0.4 : 1);
    const tx = b.gx * step;
    const tz = b.gz * step;
    let best: ShelterFishState | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const f of def.fish) {
      const d = Math.hypot(f.x - tx, f.z - tz);
      if (d > range) continue;
      // Manned gunners prioritize telegraphing or special hostile fish in range.
      const priorityBias = gunner
        ? f.aiState === 'TELEGRAPH'
          ? -12
          : f.attackKind !== 'bite'
            ? -5
            : 0
        : 0;
      // A player-marked focus target outranks everything else inside the range.
      const focusBias = f.uid === def.focusUid ? -cfg.focusScoreBias : 0;
      const score = d + priorityBias + focusBias;
      if (score < bestScore) {
        bestScore = score;
        best = f;
      }
    }
    if (!best) {
      b.progressSec = cooldown;
      continue;
    }
    b.progressSec = 0;
    const damage =
      (cfg.turretDamageBase + (b.level - 1) * cfg.turretDamagePerLevel) *
      (overloaded ? POWER_CONFIG.overloadTurretDamageMult : 1) *
      (wiredPower ? 1.15 : 1) *
      gunnerDmgMult *
      (best.uid === def.focusUid ? cfg.focusDamageMult : 1);
    if (overloaded && power) {
      power.charge = Math.max(0, power.charge - POWER_CONFIG.overloadChargePerShot);
    }
    // The shot is only launched here: the damage, the swordfish interrupt and the kill all settle
    // when it lands (resolveLandedShots), so the hit always matches the splash the player sees.
    const throwDist = Math.hypot(best.x - tx, best.z - tz);
    const ux = throwDist > 0.01 ? (best.x - tx) / throwDist : 0;
    const uz = throwDist > 0.01 ? (best.z - tz) / throwDist : 1;
    // Every level attacks with the module its name promises: Lv1 lobs a junk stone from the
    // throwing arm, Lv2 blows a flat rainbow gust out of the horn, Lv3 snaps a bolt off the top
    // electrode. Muzzle height, flight time and arc follow that module, not the turret centre.
    const level = Math.max(1, Math.min(3, Math.round(b.level))) as 1 | 2 | 3;
    const muzzleFwd = level === 3 ? 0 : 0.5;
    const muzzleY = level === 3 ? 3.05 : level === 2 ? 1.57 : 1.7;
    const flightSec =
      level === 3
        ? Math.max(0.16, shotFlightSec(throwDist) * 0.45)
        : level === 2
          ? shotFlightSec(throwDist) * 0.8
          : shotFlightSec(throwDist);
    const arcHeight =
      level === 3
        ? 0.05
        : level === 2
          ? shotArcHeight(throwDist) * 0.3
          : shotArcHeight(throwDist);
    pushDefenseShot(def, {
      id: def.nextShotId++,
      fromUid: b.uid,
      level,
      fromX: tx + ux * muzzleFwd,
      fromY: muzzleY,
      fromZ: tz + uz * muzzleFwd,
      toX: best.x,
      toY: best.y,
      toZ: best.z,
      ageSec: 0,
      flightSec,
      arcHeight,
      targetUid: best.uid,
      pendingDamage: damage
    });
  }
}

function stepFish(shelter: ShelterState, def: ShelterDefenseState, dt: number): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const survivors: ShelterFishState[] = [];
  for (const fish of def.fish) {
    fish.biteFlashSec = Math.max(0, fish.biteFlashSec - dt);
    fish.attackAnimSec = Math.max(0, (fish.attackAnimSec ?? 0) - dt);
    if (fish.hp <= 0) {
      def.kills += 1;
      continue;
    }
    const hostile = isHostileFishKind(fish.kind) ? HOSTILE_FISH[fish.kind] : null;
    const stats = shelterFishStats(
      normalizeFishKind(fish.kind),
      def.wave,
      shelter.weatherPhase,
      enemyPowerMultiplier(shelter)
    );
    const attackKind = fish.attackKind ?? stats.attackKind;
    const collisionRadius = fish.collisionRadius ?? stats.collisionRadius;
    fish.attackKind = attackKind;
    fish.collisionRadius = collisionRadius;
    if (!fish.aiState) fish.aiState = 'APPROACH';
    if (fish.stateTimerSec === undefined) fish.stateTimerSec = 0;
    if (fish.chargeSec === undefined) fish.chargeSec = 0;
    const tile = shelter.tiles.find((t) => t.gx === fish.targetGx && t.gz === fish.targetGz);
    if (!tile) {
      // The target plate was destroyed. Do not keep attacking the empty water where it used
      // to be: swim to the closest remaining exposed plate before resuming attacks.
      retargetNearestPlate(fish, shelter);
      fish.aiState = 'APPROACH';
      fish.biteCooldownSec = Math.max(fish.biteCooldownSec, 0.45);
      survivors.push(fish);
      continue;
    }
    const targetIsEdge = isEdgeTile(shelter.tiles, tile);
    const shove = fish.shove;
    const shoved = shove !== undefined && shove.sec > 0;
    const fromX = fish.x;
    const fromZ = fish.z;
    if (shove) {
      const push = Math.min(dt, shove.sec);
      fish.x += shove.vx * push;
      fish.z += shove.vz * push;
      shove.sec -= push;
      shove.immuneSec -= dt;
      if (shove.immuneSec <= 0) delete fish.shove;
    }
    if (targetIsEdge || shoved) keepFishOffDeck(fish, shelter, collisionRadius, fromX, fromZ);
    if (shoved) {
      // Tumbling in the gust: no swimming, biting or charging until it finds its fins again.
      survivors.push(fish);
      continue;
    }
    const tx = fish.targetGx * step;
    const tz = fish.targetGz * step;
    const dx = tx - fish.x;
    const dz = tz - fish.z;
    const dist = Math.hypot(dx, dz);
    if (fish.aiState === 'STUNNED') {
      fish.stateTimerSec = Math.max(0, (fish.stateTimerSec ?? 0) - dt);
      if (fish.stateTimerSec <= 0) fish.aiState = 'APPROACH';
      survivors.push(fish);
      continue;
    }
    // Mine puffer: stop and run a visible 3s fuse before detonating.
    if (attackKind === 'explode' && (fish.chargeSec ?? 0) > 0) {
      fish.chargeSec = Math.max(0, (fish.chargeSec ?? 0) - dt);
      fish.attackAnimSec = 0.3;
      fish.aiState = 'TELEGRAPH';
      if (fish.chargeSec <= 0) {
        const cx = fish.x;
        const cz = fish.z;
        const blast = hostile?.damage ?? 64;
        for (const t of [...shelter.tiles]) {
          if (t.hp <= 0) continue;
          const d = Math.hypot(t.gx * step - cx, t.gz * step - cz);
          if (d <= 2.8) {
            damageTileAndBuilding(
              shelter,
              t,
              d < 1.2 ? blast : blast * 0.5,
              'fish',
              { x: cx, z: cz },
              fish
            );
          }
        }
        pushDefenseEvent(def, 'danger', '💥 水雷河豚引爆！甲板被炸出一个缺口。');
        pushShatter(shelter, cx, cz, 'tile', '#ef4444');
        def.kills += 1;
        continue;
      }
      survivors.push(fish);
      continue;
    }
    // Vortex swordfish: 5s telegraph before spawning the waterspout.
    if (fish.aiState === 'TELEGRAPH' && attackKind === 'waterspout') {
      if (shelter.buildings.some((b) => b.kind === 'megaphone' && b.hp > 0)) {
        fish.aiState = 'STUNNED';
        fish.stateTimerSec = 4;
        fish.chargeSec = 0;
        pushDefenseEvent(def, 'success', '📢 广场舞大喇叭的声波震晕了龙卷剑鱼，蓄力被打断！');
        survivors.push(fish);
        continue;
      }
      fish.chargeSec = Math.max(0, (fish.chargeSec ?? 0) - dt);
      fish.attackAnimSec = 0.4;
      if (fish.chargeSec <= 0) {
        spawnMicroWeather(shelter, 'waterspout', tx, tz, 3.2, 8, Math.sin(fish.angle) * 2.4, Math.cos(fish.angle) * 2.4);
        pushDefenseEvent(def, 'danger', '🌪 龙卷剑鱼完成蓄力，水龙卷正在基地上移动！');
        fish.aiState = 'APPROACH';
        fish.biteCooldownSec = stats.attackCooldownSec * 2;
      }
      survivors.push(fish);
      continue;
    }
    // Floating spiked obstacles snag and shred anything swimming through their cell.
    let speedMult = 1;
    for (const w of shelter.walls ?? []) {
      if (WALL_DEFS[w.kind]?.footprint !== 'water_cell') continue;
      const box = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
      if (Math.hypot(fish.x - box.x, fish.z - box.z) > WATER_BOOM_FIELD_RADIUS) continue;
      const spec = getWallSpec(w.kind, w.level);
      // Coral neither snags nor scratches anything that swims past.
      if (isLivingWall(w.kind)) continue;
      speedMult = Math.min(speedMult, spec.slowMult ?? 0.6);
      fish.hp -= (spec.contactDps ?? 0) * dt;
      fish.biteFlashSec = Math.max(fish.biteFlashSec, 0.12);
      pushWallHit(shelter, w);
    }
    if (fish.hp <= 0) {
      def.kills += 1;
      continue;
    }

    // Deck collision: the fish body may not enter the tile footprint. The stop distance
    // follows the square boundary along the approach direction, so diagonals keep the same
    // body clearance as cardinal approaches.
    const dirLen = Math.max(1e-4, dist);
    const boundary =
      (step * 0.5) / Math.max(0.2, Math.max(Math.abs(dx / dirLen), Math.abs(dz / dirLen)));
    const deckEdge = boundary + collisionRadius;
    // Safety ejection for legacy saves / debug spawns that begin inside the deck volume.
    if (dist < deckEdge - 0.02) {
      const awayX = fish.x - tx;
      const awayZ = fish.z - tz;
      const awayLen = Math.hypot(awayX, awayZ);
      const ax = awayLen > 1e-4 ? awayX / awayLen : Math.sin(fish.angle);
      const az = awayLen > 1e-4 ? awayZ / awayLen : Math.cos(fish.angle);
      const push = Math.min(deckEdge - dist, fish.speed * speedMult * dt);
      fish.x += ax * push;
      fish.z += az * push;
      survivors.push(fish);
      continue;
    }
    const desiredDist =
      attackKind === 'saw'
        ? deckEdge
        : attackKind === 'explode'
          ? deckEdge + 0.4
          : attackKind === 'ranged' ||
              attackKind === 'acid' ||
              attackKind === 'lightning' ||
              attackKind === 'frost' ||
              attackKind === 'waterspout'
            ? Math.max(deckEdge + 0.5, stats.attackRange)
            : attackKind === 'lunge'
              ? deckEdge + 1.0
              : deckEdge;
    const damage = (cfg.fishBiteDamageBase + (def.wave - 1) * cfg.fishBiteDamagePerWave) * stats.damageMult;

    if (!tile || dist > desiredDist + 0.05) {
      const move = Math.min(Math.max(0, dist - desiredDist), fish.speed * speedMult * dt);
      if (dist > 1e-4 && move > 0) {
        const seed = uidSeed(fish.uid);
        const orbitDir = seed > 0.5 ? 1 : -1;
        const weaveAmp =
          attackKind === 'explode' ? 0.05 : attackKind === 'saw' ? 0.16 : 0.34;
        const weave =
          Math.sin(shelter.worldTimeSec * 0.9 + seed * Math.PI * 2) * weaveAmp;
        const ax = dx / dist;
        const az = dz / dist;
        const dirX = ax + az * weave * orbitDir;
        const dirZ = az - ax * weave * orbitDir;
        const dirLen = Math.hypot(dirX, dirZ) || 1;
        const startX = fish.x;
        const startZ = fish.z;
        fish.x += (dirX / dirLen) * move;
        fish.z += (dirZ / dirLen) * move;
        // Face the actual curved travel direction, not the target centre; this is what
        // makes the chase read as a flanking run instead of a straight-line torpedo.
        fish.angle = Math.atan2(dirX, dirZ);
        fish.aiState = 'CHASE';
        if (targetIsEdge && keepFishOffDeck(fish, shelter, collisionRadius, startX, startZ)) {
          // The hull is in the way. Sliding around a corner is fine, but a fish that gets no
          // closer (its plate is across the raft, or in a gap too narrow for it) used to press
          // against the deck forever: it goes for the plate in front of it instead.
          const gained = dist - Math.hypot(tx - fish.x, tz - fish.z);
          if (gained < move * 0.2) retargetNearestPlate(fish, shelter);
        }
      }
      fish.biteCooldownSec = Math.min(fish.biteCooldownSec, stats.attackCooldownSec);
      survivors.push(fish);
      continue;
    }

    fish.angle = Math.atan2(dx, dz);
    // While waiting for a ranged cooldown, circle the raft instead of parking nose-first.
    if (
      attackKind !== 'saw' &&
      attackKind !== 'explode' &&
      fish.biteCooldownSec > 0 &&
      dist > deckEdge + 0.1
    ) {
      const seed = uidSeed(fish.uid);
      const orbitDir = seed > 0.5 ? 1 : -1;
      const strafe = fish.speed * dt * 0.22 * orbitDir;
      const nx = fish.x + (dz / dist) * strafe;
      const nz = fish.z - (dx / dist) * strafe;
      if (
        Math.hypot(nx - tx, nz - tz) >= deckEdge - 0.05 &&
        !deckBlocks(shelter, nx, nz, collisionRadius)
      ) {
        fish.x = nx;
        fish.z = nz;
      }
      fish.angle = Math.atan2(tx - fish.x, tz - fish.z);
    }
    if (attackKind === 'saw') {
      fish.attackAnimSec = 0.2;
      fish.aiState = 'ATTACK';
      damageTileAndBuilding(
        shelter,
        tile,
        damage * dt,
        'fish',
        { x: fish.x, z: fish.z },
        fish,
        dt
      );
      survivors.push(fish);
      continue;
    }
    fish.biteCooldownSec -= dt;
    if (fish.biteCooldownSec > 0) {
      survivors.push(fish);
      continue;
    }
    fish.biteCooldownSec = stats.attackCooldownSec;
    fish.biteFlashSec = 0.32;
    fish.attackAnimSec = attackKind === 'ranged' || attackKind === 'acid' ? 0.5 : 0.42;

    if (attackKind === 'explode') {
      fish.chargeSec = 3;
      fish.aiState = 'TELEGRAPH';
      survivors.push(fish);
      continue;
    }
    if (attackKind === 'waterspout') {
      fish.chargeSec = 5;
      fish.aiState = 'TELEGRAPH';
      pushDefenseEvent(def, 'warn', '🌪 龙卷剑鱼开始绕圈蓄力，5 秒后召唤水龙卷！');
      survivors.push(fish);
      continue;
    }
    if (attackKind === 'lightning') {
      const center = raftCenter(shelter);
      spawnMicroWeather(shelter, 'local_thundercloud', center.x, center.z, 4.2, 10, 0, 0);
      fish.biteCooldownSec = 12;
      pushDefenseEvent(def, 'danger', '⛈ 雷云风暴鳐在基地上空召来 3×3 雷云！');
      survivors.push(fish);
      continue;
    }
    if (attackKind === 'frost') {
      const center = raftCenter(shelter);
      spawnMicroWeather(shelter, 'frost_fog_hail', center.x, center.z, 5.2, 10, 0, 0);
      fish.biteCooldownSec = 12;
      const purifier = shelter.buildings.find((b) => b.kind === 'water_purifier' && b.hp > 0);
      if (purifier) purifier.frozenSec = 8;
      pushDefenseEvent(def, 'danger', '❄ 霜雾冰雹鲸喷出浓雾与冰雹，净水器管路被冻结！');
      survivors.push(fish);
      continue;
    }
    if (attackKind === 'acid') {
      const targets = shelter.buildings.filter((b) => b.hp > 0 && !isDecorBuilding(b.kind));
      const target =
        targets.find((b) => b.kind === 'defense_turret') ??
        targets[Math.floor(hash01(def.wave, def.nextEventId, 7) * Math.max(1, targets.length))];
      const targetTile = target
        ? shelter.tiles.find((t) => t.gx === target.gx && t.gz === target.gz)
        : tile;
      if (target) target.rustedSec = 6;
      if (targetTile) {
        damageTileAndBuilding(
          shelter,
          targetTile,
          damage,
          'fish',
          { x: fish.x, z: fish.z },
          fish
        );
      }
      const acidTargetPos = target ? buildingCenter(target.gx, target.gz, target.kind, step) : null;
      pushDefenseShot(def, {
        id: def.nextShotId++,
        fromX: fish.x,
        fromY: 0.75,
        fromZ: fish.z,
        toX: acidTargetPos ? acidTargetPos.x : tx,
        toY: 0.8,
        toZ: acidTargetPos ? acidTargetPos.z : tz,
        ageSec: 0,
        hostile: true,
        color: 0x9be15d,
        attackKind: 'acid'
      });
      pushDefenseEvent(def, 'warn', '🧪 酸液射水鱼命中炮台：攻速 -50%，持续 6 秒！');
      survivors.push(fish);
      continue;
    }
    if (attackKind === 'ranged') {
      const targets = shelter.buildings.filter((b) => b.hp > 0 && !isDecorBuilding(b.kind));
      const target =
        targets.find((b) => b.kind === 'defense_turret') ??
        targets[Math.floor(hash01(def.wave, def.nextEventId, 7) * Math.max(1, targets.length))];
      const targetTile = target
        ? shelter.tiles.find((t) => t.gx === target.gx && t.gz === target.gz)
        : tile;
      if (targetTile) {
        damageTileAndBuilding(
          shelter,
          targetTile,
          damage,
          'fish',
          { x: fish.x, z: fish.z },
          fish
        );
      }
      const rangedTargetPos = target ? buildingCenter(target.gx, target.gz, target.kind, step) : null;
      pushDefenseShot(def, {
        id: def.nextShotId++,
        fromX: fish.x,
        fromY: 0.75,
        fromZ: fish.z,
        toX: rangedTargetPos ? rangedTargetPos.x : tx,
        toY: 0.8,
        toZ: rangedTargetPos ? rangedTargetPos.z : tz,
        ageSec: 0,
        hostile: true,
        color: fish.kind === 'storm_eel' ? 0x60a5fa : 0xf87171,
        attackKind: 'ranged'
      });
    } else {
      damageTileAndBuilding(
        shelter,
        tile,
        damage,
        'fish',
        { x: fish.x, z: fish.z },
        fish
      );
    }
    survivors.push(fish);
  }
  def.fish = survivors;
}

/** Queues a temporary local weather hazard (thundercloud / waterspout / frost fog). */
function spawnMicroWeather(
  shelter: ShelterState,
  type: MicroWeatherZone['type'],
  x: number,
  z: number,
  radius: number,
  durationSec: number,
  vx = 0,
  vz = 0
): void {
  const def = shelter.defense;
  if (!def) return;
  if (!Array.isArray(def.microWeather)) def.microWeather = [];
  def.microWeather.push({
    id: `mw_${def.nextMicroWeatherId++}`,
    type,
    x,
    z,
    radius,
    remainingSec: durationSec,
    tickTimerSec: type === 'local_thundercloud' ? 4 : 3,
    vx,
    vz
  });
  if (def.microWeather.length > 6) def.microWeather.shift();
}

function igniteOrShatterBuilding(shelter: ShelterState, b: PlacedBuilding, damage: number): void {
  const def = shelter.defense;
  if (!def) return;
  b.hp = Math.max(0, b.hp - damage);
  if (b.hp <= 0) {
    const idx = shelter.buildings.indexOf(b);
    if (idx >= 0) shelter.buildings.splice(idx, 1);
    const bPos = buildingCenter(b.gx, b.gz, b.kind, RAFT_GRID_CONFIG.tileSizeMeters);
    pushShatter(
      shelter,
      bPos.x,
      bPos.z,
      'building',
      BUILDINGS[b.kind]?.color ?? '#ef4444'
    );
    pushDefenseEvent(def, 'danger', `${BUILDINGS[b.kind]?.name ?? '设施'} 被气象攻击摧毁！`);
    return;
  }
  if (!shelter.power.fires.some((f) => f.uid === b.uid)) {
    shelter.power.fires.push({ uid: b.uid, ageSec: 0 });
  }
}

function stepMicroWeather(shelter: ShelterState, dt: number): void {
  const def = shelter.defense;
  if (!def) return;
  if (!Array.isArray(def.microWeather)) def.microWeather = [];
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  for (const zone of def.microWeather) {
    zone.remainingSec -= dt;
    zone.tickTimerSec -= dt;
    if (zone.type === 'local_thundercloud') {
      zone.x += zone.vx * dt;
      zone.z += zone.vz * dt;
      if (zone.tickTimerSec <= 0) {
        zone.tickTimerSec = 4;
        const rod = shelter.buildings.find(
          (b) =>
            b.kind === 'lightning_rod' &&
            b.hp > 0 &&
            Math.hypot(b.gx * step - zone.x, b.gz * step - zone.z) <= zone.radius + 0.6
        );
        if (rod) {
          shelter.power.charge = Math.min(100, shelter.power.charge + 60);
          pushDefenseEvent(def, 'success', '⚡ 避雷针接引风暴鳐的雷云，电池 +60%！');
        } else {
          const targets = shelter.buildings.filter((b) => b.hp > 0 && !isDecorBuilding(b.kind));
          const target = targets[Math.floor(Math.random() * Math.max(1, targets.length))];
          if (target) igniteOrShatterBuilding(shelter, target, 45);
          pushDefenseEvent(def, 'danger', '⚡ 雷云风暴鳐劈落天雷！快补铜丝避雷针白嫖电力。');
        }
      }
    } else if (zone.type === 'waterspout') {
      zone.x += zone.vx * dt;
      zone.z += zone.vz * dt;
      if (zone.tickTimerSec <= 0) {
        zone.tickTimerSec = 0.6;
        const tile = shelter.tiles.find(
          (t) =>
            t.hp > 0 &&
            Math.hypot(t.gx * step - zone.x, t.gz * step - zone.z) <= zone.radius
        );
        if (tile) damageTileAndBuilding(shelter, tile, 8, 'surge', { x: zone.x, z: zone.z });
      }
    } else if (zone.tickTimerSec <= 0) {
      zone.tickTimerSec = 3;
      const purifier = shelter.buildings.find((b) => b.kind === 'water_purifier' && b.hp > 0);
      if (purifier) purifier.frozenSec = Math.max(purifier.frozenSec ?? 0, 8);
      if (shelter.buildings.some((b) => b.kind === 'wok_radar' && b.hp > 0)) {
        pushDefenseEvent(def, 'info', '📡 锅盖雷达穿透冰雾：炮台索敌不受影响。');
      } else {
        pushDefenseEvent(def, 'warn', '❄ 冰雹冻住了净水器管路，8 秒内无法产水！');
      }
    }
  }
  def.microWeather = def.microWeather.filter((z) => z.remainingSec > 0);
}

/**
 * Steps the shelter tower-defense cycle. Only runs while at least one player is present in the
 * shelter (core passes `defense: true`), so waves never advance while the base is unattended.
 */
export function stepShelterDefense(shelter: ShelterState, dt: number): void {
  const def = shelter.defense;
  if (!def) return;
  const cfg = SHELTER_DEFENSE_CONFIG;

  for (const ev of def.events) ev.ageSec += dt;
  def.events = def.events.filter((e) => e.ageSec < 12);
  if (!Array.isArray(def.shatters)) def.shatters = [];
  for (const s of def.shatters) s.ageSec += dt;
  def.shatters = def.shatters.filter((s) => s.ageSec < 3);
  resolveLandedShots(def, dt);
  for (const hit of def.tileHits) hit.ageSec += dt;
  def.tileHits = def.tileHits.filter((h) => h.ageSec < 6);
  if (!Array.isArray(def.wallHits)) def.wallHits = [];
  for (const hit of def.wallHits) hit.ageSec += dt;
  def.wallHits = def.wallHits.filter((h) => h.ageSec < 6 && (shelter.walls ?? []).some((w) => w.uid === h.uid));
  stepMicroWeather(shelter, dt);
  for (const b of shelter.buildings) {
    if ((b.rustedSec ?? 0) > 0) b.rustedSec = Math.max(0, (b.rustedSec ?? 0) - dt);
    if ((b.frozenSec ?? 0) > 0) b.frozenSec = Math.max(0, (b.frozenSec ?? 0) - dt);
  }
  recalcIntegrity(shelter);

  if (def.phase === 'LOCKED') {
    if (shelter.tutorial.completed) {
      def.phase = 'WAVE';
      def.wave = Math.max(1, def.wave);
      def.prepSec = 14 + Math.random() * 9;
      pushDefenseEvent(def, 'info', '基地防御系统上线：鱼群会按船长等级逐步提高刷新频率，每次只来一条，不再分批次。');
    }
    return;
  }

  // Legacy saves may still be sitting in a prep/clear countdown. Fold them into the
  // continuous random-attack mode instead of keeping the old turn-based loop.
  if (def.phase === 'PREP' || def.phase === 'CLEAR') {
    def.phase = 'WAVE';
    def.prepSec = Math.min(def.prepSec > 0 && def.prepSec < 60 ? def.prepSec : 6, 12);
    def.clearHoldSec = 0;
  }

  // WAVE: no round completion, no fixed countdown-to-next-wave. A random spawn timer keeps
  // pressure on the base; clearing the current fish only gives a short breather.
  stepSurge(shelter, dt);
  stepFish(shelter, def, dt);
  // The mark never outlives its fish: clear it before the turrets pick their next target.
  if (def.focusUid && !def.fish.some((f) => f.uid === def.focusUid)) def.focusUid = null;
  stepTurretFire(shelter, def, dt);
  stepShrimpFire(shelter, def, dt);
  def.prepSec -= dt;
  if (def.prepSec <= 0) {
    const lvl = shelter.progression?.level ?? 1;
    const camp = shelter.progression?.campLevel ?? 1;
    if (def.fish.length < cfg.maxFishAlive) {
      const spawned = spawnSingleFish(shelter);
      if (spawned) {
        pushDefenseEvent(def, 'danger', `🌊 一条${isHostileFishKind(spawned.kind) ? HOSTILE_FISH[spawned.kind]?.name : '鱼'}正在靠近（威胁 ${def.wave}）`);
      }
    }
    const base = Math.max(28, 62 - lvl * 0.45 - (camp - 1) * 1.5);
    def.prepSec = base * (0.9 + Math.random() * 0.25);
  }
  recalcIntegrity(shelter);
}

/** Pause between two manual strikes: the weapon's own cooldown. */
export function shelterStrikeCooldownMs(weaponLevel: 1 | 2 | 3): number {
  return GEAR_CONFIG.weaponByLevel[weaponLevel].cooldownSec * 1000;
}

/**
 * Player manual auto-lock strike against nearby hostile fish in the shelter.
 * Interrupts vortex swordfish telegraphing and grants fish/alloy loot on kill.
 */
export function strikeShelterFish(
  shelter: ShelterState,
  playerX: number,
  playerZ: number,
  weaponLevel: 1 | 2 | 3
): { ok: boolean; killed?: boolean; damage?: number; targetKind?: ShelterFishKind; reason?: string } {
  const def = shelter.defense;
  if (!def || def.fish.length === 0) {
    return { ok: false, reason: '附近没有来袭敌鱼' };
  }
  const maxRange = 16;
  let best: ShelterFishState | null = null;
  let bestD = maxRange;
  for (const f of def.fish) {
    if (f.hp <= 0) continue;
    const d = Math.hypot(f.x - playerX, f.z - playerZ);
    if (d > maxRange) continue;
    // A focus-marked fish is always the first thing a manual strike goes for.
    const score = d - (f.uid === def.focusUid ? SHELTER_DEFENSE_CONFIG.focusScoreBias : 0);
    if (score <= bestD) {
      bestD = score;
      best = f;
    }
  }
  if (!best) {
    return { ok: false, reason: `射程 ${maxRange}m 内没有敌鱼` };
  }

  let rawDmg = GEAR_CONFIG.weaponByLevel[weaponLevel].damage * 1.15;
  if (best.uid === def.focusUid) rawDmg *= SHELTER_DEFENSE_CONFIG.focusDamageMult;
  if (weaponLevel >= 2 && shelter.weatherPhase === 'STORM_ACTIVE') {
    rawDmg *= 1.35;
  }
  if (weaponLevel >= 3 && best.kind === 'frost_hail_whale') {
    rawDmg *= 1.35;
  }
  const damage = Math.round(rawDmg);
  best.hp -= damage;
  best.biteFlashSec = 0.32;
  if (best.kind === 'vortex_swordfish' && best.aiState === 'TELEGRAPH') {
    best.aiState = 'STUNNED';
    best.stateTimerSec = 4;
    best.chargeSec = 0;
  }
  pushDefenseShot(def, {
    id: def.nextShotId++,
    fromX: playerX,
    fromY: 1.0,
    fromZ: playerZ,
    toX: best.x,
    toY: best.y,
    toZ: best.z,
    ageSec: 0,
    color: weaponLevel >= 3 ? 0xfb923c : weaponLevel === 2 ? 0x38bdf8 : 0x7fe7ff
  });

  let killed = false;
  if (best.hp <= 0) {
    killed = true;
    def.kills += 1;
    const kind = normalizeFishKind(best.kind);
    addItemToUnlimitedStacks(shelter.storage, 'raw_fish', 1);
    if (kind === 'shark' || isHostileFishKind(kind)) {
      addItemToUnlimitedStacks(shelter.storage, 'scrap_alloy', 1);
    }
    def.fish = def.fish.filter((f) => f.uid !== best!.uid);
    if (def.focusUid === best.uid) def.focusUid = null;
  }
  recalcIntegrity(shelter);
  return { ok: true, killed, damage, targetKind: normalizeFishKind(best.kind) };
}
