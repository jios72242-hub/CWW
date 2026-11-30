import { BUILDINGS, RAFT_GRID_CONFIG } from '../config/buildings.ts';
import { BARRICADE_CONFIG, BARRICADE_SIDES, BARRICADE_SIDE_VECTORS } from '../config/barricades.ts';
import {
  OPPOSITE_WALL_SIDE,
  WALL_DEFS,
  WATER_BOOM_FIELD_RADIUS,
  getWallSpec,
  wallCollisionCenter
} from '../config/walls.ts';
import { SHELTER_DEFENSE_CONFIG, shelterFishStats } from '../config/shelterDefense.ts';
import { POWER_CONFIG } from '../config/power.ts';
import type {
  BarricadeSide,
  PlacedBuilding,
  RaftTile,
  RaftWallState,
  ShelterDefenseEvent,
  ShelterDefenseState,
  ShelterFishKind,
  ShelterFishState,
  ShelterState
} from '../types.ts';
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
  'fog_angler'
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
    nextShatterId: 1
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
              attackAnimSec: 0
            };
          })
      : [],
    shots: [],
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

function isEdgeTile(tiles: readonly RaftTile[], tile: RaftTile): boolean {
  const set = new Set(tiles.map((t) => key(t.gx, t.gz)));
  return EDGE_DIRS.some(([dx, dz]) => !set.has(key(tile.gx + dx, tile.gz + dz)));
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
  const edges = shelter.tiles.filter((t) => isEdgeTile(shelter.tiles, t));
  return edges.length > 0 ? edges : shelter.tiles;
}

function buildingAt(shelter: ShelterState, gx: number, gz: number): PlacedBuilding | undefined {
  return shelter.buildings.find((b) => b.gx === gx && b.gz === gz);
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

/** Removes a destroyed wall and broadcasts the loss to the HUD. */
function destroyWall(shelter: ShelterState, wall: RaftWallState): void {
  const def = shelter.defense;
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
 */
function damageTileAndBuilding(
  shelter: ShelterState,
  tile: RaftTile,
  damage: number,
  source: 'fish' | 'surge',
  attacker?: { x: number; z: number },
  attackerFish?: ShelterFishState
): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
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
    if (wall.hp <= 0) continue;
    const spec = getWallSpec(wall.kind, wall.level);
    const absorbed = Math.min(wall.hp, remaining);
    wall.hp = Math.max(0, wall.hp - absorbed);
    remaining -= absorbed;
    reflected += absorbed * spec.reflectRatio + spec.reflectFlat;
    // Lv3 reinforced barrel walls weld the barbed wire to the base grid: a nasty shock.
    if (spec.contactDps && attackerFish) reflected += spec.contactDps * 1.2;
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
  const buildingProtection = b ? 0.6 : 1;
  const dealt = remaining * tierDamageMult(tile) * buildingProtection;
  const hadHp = tile.hp > 0;
  tile.hp = Math.max(0, tile.hp - dealt);
  if (hadHp && tile.hp <= 0) {
    pushShatter(shelter, tile.gx * step, tile.gz * step, 'tile', '#b45309');
    pushDefenseEvent(def, 'danger', '💥 一块甲板耐久归零，木板碎裂！点击甲板可修复。');
  }
  pushTileHit(shelter, tile);
  if (!b || b.hp <= 0) return;
  b.hp = Math.max(0, b.hp - dealt * 1.15);
  if (b.hp <= 0) {
    const name = BUILDINGS[b.kind]?.name ?? '设施';
    const idx = shelter.buildings.indexOf(b);
    if (idx >= 0) shelter.buildings.splice(idx, 1);
    pushShatter(shelter, tile.gx * step, tile.gz * step, 'building', BUILDINGS[b.kind]?.color ?? '#f59e0b');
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
  const normalKinds: ShelterFishKind[] = ['darter', 'mutant', 'mutant', 'puffer'];
  const storm = shelter.weatherPhase === 'STORM_ACTIVE';
  const fog = shelter.weatherPhase === 'STORM_WARNING';
  for (let i = 0; i < count; i++) {
    let kind: ShelterFishKind = normalKinds[i % normalKinds.length];
    if (wave >= 6 && i === 0) kind = 'shark';
    else if (wave >= 4 && i % 5 === 2) kind = 'armor';
    // Weather mutants ride in with the storm/fog and are visibly bigger/harder.
    if (storm && i === 1) kind = 'storm_eel';
    else if (fog && i === 1) kind = 'fog_angler';
    const stats = shelterFishStats(kind, wave);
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
      scale: stats.scale
    });
  }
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
  const surge = def.wave >= cfg.surgeFromWave && (def.wave - cfg.surgeFromWave) % cfg.surgeEveryWaves === 0;
  pushDefenseEvent(
    def,
    'danger',
    `第 ${def.wave} 波鱼群来袭：${def.fish.length} 条${surge ? '，探测到巨浪正在靠近！' : ''}`
  );
}

/** HUD "提前迎击" action: skips the remaining prep countdown. */
export function startShelterDefenseWaveNow(shelter: ShelterState): { ok: boolean; reason?: string } {
  const def = shelter.defense;
  if (!def) return { ok: false, reason: '防御系统尚未初始化' };
  if (def.phase === 'LOCKED') return { ok: false, reason: '完成新手教学后才会解锁基地防御' };
  if (def.phase === 'WAVE') return { ok: false, reason: '鱼群已经来袭' };
  if (def.phase === 'CLEAR') return { ok: false, reason: '正在清理战场' };
  def.prepSec = 0;
  beginWave(shelter);
  return { ok: true };
}

function grantWaveRewards(shelter: ShelterState, wave: number): string {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const fish = Math.max(1, Math.round(cfg.rewardFishBase + Math.floor(wave * cfg.rewardFishPerWave)));
  const polymer = Math.max(1, cfg.rewardPolymerBase + Math.floor(wave / 4));
  const alloy = Math.max(1, cfg.rewardAlloyBase + Math.floor(wave / 5));
  addItemToUnlimitedStacks(shelter.storage, 'raw_fish', fish);
  addItemToUnlimitedStacks(shelter.storage, 'polymer_scrap', polymer);
  addItemToUnlimitedStacks(shelter.storage, 'scrap_alloy', alloy);
  let text = `第 ${wave} 波已击退：生鱼×${fish}、聚酯瓶捆×${polymer}、锈蚀合金×${alloy}`;
  if (wave % cfg.rewardBlueprintEveryWaves === 0) {
    addItemToUnlimitedStacks(shelter.storage, 'blueprint_chip', 1);
    text += '、蓝图芯片×1';
  }
  return text;
}

function stepSurge(shelter: ShelterState, dt: number): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const def = shelter.defense;
  if (def.wave < cfg.surgeFromWave || def.wave % cfg.surgeEveryWaves !== 0) return;
  if (def.surgeWarnSec > 0) {
    def.surgeWarnSec -= dt;
    if (def.surgeWarnSec <= 0) {
      const mitigation = Math.min(0.6, turretCount(shelter) * cfg.surgeTurretMitigationPerTurret);
      const damage = cfg.surgeDamage * (1 - mitigation);
      const edges = edgeTiles(shelter);
      for (const tile of edges) damageTileAndBuilding(shelter, tile, damage, 'surge');
      def.surgeSeq += 1;
      def.surgeTimerSec = cfg.surgeIntervalSec;
      pushDefenseEvent(
        def,
        'danger',
        `巨浪拍击外圈甲板！${turretCount(shelter) > 0 ? '炮台缓冲了部分冲击。' : '建造防御炮台可降低巨浪伤害。'}`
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

function stepTurretFire(shelter: ShelterState, def: ShelterDefenseState, dt: number): void {
  const cfg = SHELTER_DEFENSE_CONFIG;
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const turrets = shelter.buildings.filter((b) => b.kind === 'defense_turret' && b.hp > 0);
  for (let ti = 0; ti < turrets.length; ti++) {
    const b = turrets[ti];
    b.progressSec = (b.progressSec ?? 0) + dt;
    const power = shelter.power;
    const overloaded = Boolean(
      power?.overload && power.charge >= POWER_CONFIG.overloadChargePerShot
    );
    const cooldown = cfg.turretCooldownSec / (overloaded ? POWER_CONFIG.overloadTurretRateMult : 1);
    if (b.progressSec < cooldown) continue;
    const range = cfg.turretRangeBase + (b.level - 1) * cfg.turretRangePerLevel;
    const tx = b.gx * step;
    const tz = b.gz * step;
    let best: ShelterFishState | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const f of def.fish) {
      const d = Math.hypot(f.x - tx, f.z - tz);
      if (d < bestD && d <= range) {
        bestD = d;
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
      (overloaded ? POWER_CONFIG.overloadTurretDamageMult : 1);
    if (overloaded && power) {
      power.charge = Math.max(0, power.charge - POWER_CONFIG.overloadChargePerShot);
    }
    best.hp -= damage;
    def.shots.push({
      id: def.nextShotId++,
      fromX: tx,
      fromY: 1.15,
      fromZ: tz,
      toX: best.x,
      toY: best.y,
      toZ: best.z,
      ageSec: 0
    });
    if (def.shots.length > 24) def.shots.splice(0, def.shots.length - 24);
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
    const stats = shelterFishStats(normalizeFishKind(fish.kind), def.wave);
    const attackKind = fish.attackKind ?? stats.attackKind;
    const collisionRadius = fish.collisionRadius ?? stats.collisionRadius;
    fish.attackKind = attackKind;
    fish.collisionRadius = collisionRadius;
    const tile = shelter.tiles.find((t) => t.gx === fish.targetGx && t.gz === fish.targetGz);
    const tx = fish.targetGx * step;
    const tz = fish.targetGz * step;
    const dx = tx - fish.x;
    const dz = tz - fish.z;
    const dist = Math.hypot(dx, dz);

    // Floating spiked obstacles snag and shred anything swimming through their cell.
    let speedMult = 1;
    for (const w of shelter.walls ?? []) {
      if (WALL_DEFS[w.kind]?.footprint !== 'water_cell') continue;
      const box = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
      if (Math.hypot(fish.x - box.x, fish.z - box.z) > WATER_BOOM_FIELD_RADIUS) continue;
      const spec = getWallSpec(w.kind, w.level);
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
      attackKind === 'ranged'
        ? Math.max(deckEdge + 0.4, stats.attackRange)
        : attackKind === 'lunge'
          ? deckEdge + 1.0
          : deckEdge;
    const damage = (cfg.fishBiteDamageBase + (def.wave - 1) * cfg.fishBiteDamagePerWave) * stats.damageMult;

    if (!tile || dist > desiredDist + 0.05) {
      const move = Math.min(Math.max(0, dist - desiredDist), fish.speed * speedMult * dt);
      if (dist > 1e-4 && move > 0) {
        fish.x += (dx / dist) * move;
        fish.z += (dz / dist) * move;
        fish.angle = Math.atan2(dx, dz);
      }
      fish.biteCooldownSec = Math.min(fish.biteCooldownSec, stats.attackCooldownSec);
      survivors.push(fish);
      continue;
    }

    fish.angle = Math.atan2(dx, dz);
    fish.biteCooldownSec -= dt;
    if (fish.biteCooldownSec > 0) {
      survivors.push(fish);
      continue;
    }
    fish.biteCooldownSec = stats.attackCooldownSec;
    fish.biteFlashSec = 0.32;
    fish.attackAnimSec = attackKind === 'ranged' ? 0.5 : 0.42;

    if (attackKind === 'ranged') {
      const targets = shelter.buildings.filter((b) => b.hp > 0);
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
      def.shots.push({
        id: def.nextShotId++,
        fromX: fish.x,
        fromY: 0.75,
        fromZ: fish.z,
        toX: target ? target.gx * step : tx,
        toY: 0.8,
        toZ: target ? target.gz * step : tz,
        ageSec: 0,
        hostile: true
      });
      if (def.shots.length > 24) def.shots.splice(0, def.shots.length - 24);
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
  for (const shot of def.shots) shot.ageSec += dt;
  def.shots = def.shots.filter((s) => s.ageSec < 0.28);
  for (const hit of def.tileHits) hit.ageSec += dt;
  def.tileHits = def.tileHits.filter((h) => h.ageSec < 6);
  if (!Array.isArray(def.wallHits)) def.wallHits = [];
  for (const hit of def.wallHits) hit.ageSec += dt;
  def.wallHits = def.wallHits.filter((h) => h.ageSec < 6 && (shelter.walls ?? []).some((w) => w.uid === h.uid));
  recalcIntegrity(shelter);

  if (def.phase === 'LOCKED') {
    if (shelter.tutorial.completed) {
      def.phase = 'PREP';
      def.prepSec = cfg.unlockDelaySec;
      pushDefenseEvent(def, 'info', '基地防御系统上线：炮台会自动迎击鱼群，提前建好防御与加固外圈！');
    }
    return;
  }

  if (def.phase === 'PREP') {
    def.prepSec -= dt;
    if (def.prepSec <= 0) beginWave(shelter);
    return;
  }

  if (def.phase === 'CLEAR') {
    def.clearHoldSec -= dt;
    if (def.clearHoldSec <= 0) {
      def.phase = 'PREP';
      def.prepSec = cfg.nextPrepSec;
      def.wave += 1;
      def.surgeTimerSec = cfg.surgeIntervalSec;
      def.surgeWarnSec = 0;
      pushDefenseEvent(def, 'info', `准备阶段：${cfg.nextPrepSec.toFixed(0)} 秒后迎击第 ${def.wave} 波。`);
    }
    return;
  }

  // WAVE
  stepSurge(shelter, dt);
  stepFish(shelter, def, dt);
  stepTurretFire(shelter, def, dt);

  if (def.fish.length === 0) {
    def.phase = 'CLEAR';
    def.clearHoldSec = cfg.clearHoldSec;
    def.wavesCleared += 1;
    const rewardText = grantWaveRewards(shelter, def.wave);
    pushDefenseEvent(def, 'success', `波次清空！${rewardText}`);
  }
  recalcIntegrity(shelter);
}
