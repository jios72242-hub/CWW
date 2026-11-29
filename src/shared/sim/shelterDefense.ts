import { BUILDINGS, RAFT_GRID_CONFIG } from '../config/buildings.ts';
import { BARRICADE_CONFIG, BARRICADE_SIDES } from '../config/barricades.ts';
import { SHELTER_DEFENSE_CONFIG, shelterFishStats } from '../config/shelterDefense.ts';
import type {
  PlacedBuilding,
  RaftTile,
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
    nextEventId: 1,
    nextShotId: 1,
    nextFishId: 1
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
    fish: Array.isArray(r.fish) ? r.fish.filter((f) => typeof f === 'object' && f !== null) : [],
    shots: [],
    events: [],
    surgeTimerSec:
      typeof r.surgeTimerSec === 'number' ? r.surgeTimerSec : SHELTER_DEFENSE_CONFIG.surgeIntervalSec,
    surgeWarnSec: 0,
    kills: typeof r.kills === 'number' ? r.kills : 0,
    wavesCleared: typeof r.wavesCleared === 'number' ? r.wavesCleared : 0,
    tileHits: [],
    nextEventId: typeof r.nextEventId === 'number' ? r.nextEventId : 1,
    nextShotId: typeof r.nextShotId === 'number' ? r.nextShotId : 1,
    nextFishId: typeof r.nextFishId === 'number' ? r.nextFishId : 1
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

/** Damage flows: barricade on the struck edge -> deck tile (building on it grants extra protection). */
function damageTileAndBuilding(
  shelter: ShelterState,
  tile: RaftTile,
  damage: number,
  source: 'fish' | 'surge',
  attacker?: { x: number; z: number }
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
      pushDefenseEvent(def, 'danger', `一排 ${BARRICADE_CONFIG.name} 被摧毁了！`);
    }
    if (remaining <= 0.01) return;
  }

  const b = buildingAt(shelter, tile.gx, tile.gz);
  // A facility anchors the deck plate: incoming attacks deal only 60% to the tile.
  const buildingProtection = b ? 0.6 : 1;
  const dealt = remaining * tierDamageMult(tile) * buildingProtection;
  tile.hp = Math.max(cfg.tileFloorHp, tile.hp - dealt);
  pushTileHit(shelter, tile);
  if (!b || b.hp <= 0) return;
  b.hp = Math.max(0, b.hp - dealt * 1.15);
  if (b.hp <= 0) {
    const name = BUILDINGS[b.kind]?.name ?? '设施';
    const idx = shelter.buildings.indexOf(b);
    if (idx >= 0) shelter.buildings.splice(idx, 1);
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
  attacker?: { x: number; z: number }
): void {
  const tile = shelter.tiles.find((t) => t.gx === gx && t.gz === gz);
  if (!tile) return;
  damageTileAndBuilding(shelter, tile, damage, source, attacker);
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
  for (let i = 0; i < count; i++) {
    let kind: ShelterFishKind = 'mutant';
    if (wave >= 6 && i === 0) kind = 'shark';
    else if (wave >= 4 && i % 5 === 2) kind = 'armor';
    const stats = shelterFishStats(kind, wave);
    const angle = (i / count) * Math.PI * 2 + hash01(wave, i) * 0.55;
    const r = radius + cfg.spawnRadiusPadding + hash01(wave, i, 2) * 4;
    const target = edges[Math.floor(hash01(wave, i, 3) * edges.length)];
    def.fish.push({
      uid: `fish_${def.nextFishId++}`,
      kind,
      x: cx + Math.cos(angle) * r,
      y: 0.38,
      z: cz + Math.sin(angle) * r,
      angle: Math.atan2(cx - (cx + Math.cos(angle) * r), cz - (cz + Math.sin(angle) * r)),
      hp: stats.hp,
      maxHp: stats.hp,
      speed: stats.speed,
      targetGx: target.gx,
      targetGz: target.gz,
      biteCooldownSec: 0.4 + i * 0.12,
      biteFlashSec: 0,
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
    const cooldown = cfg.turretCooldownSec;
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
    const damage = cfg.turretDamageBase + (b.level - 1) * cfg.turretDamagePerLevel;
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
    if (fish.hp <= 0) {
      def.kills += 1;
      continue;
    }
    const tile = shelter.tiles.find((t) => t.gx === fish.targetGx && t.gz === fish.targetGz);
    const tx = fish.targetGx * step;
    const tz = fish.targetGz * step;
    const dx = tx - fish.x;
    const dz = tz - fish.z;
    const dist = Math.hypot(dx, dz);
    if (dist > cfg.fishBiteRange || !tile) {
      const move = Math.min(dist, fish.speed * dt);
      if (dist > 1e-4) {
        fish.x += (dx / dist) * move;
        fish.z += (dz / dist) * move;
        fish.angle = Math.atan2(dx, dz);
      }
      fish.biteCooldownSec = Math.min(fish.biteCooldownSec, cfg.fishBiteIntervalSec);
      survivors.push(fish);
      continue;
    }
    fish.angle = Math.atan2(dx, dz);
    fish.biteCooldownSec -= dt;
    if (fish.biteCooldownSec <= 0) {
      fish.biteCooldownSec = cfg.fishBiteIntervalSec;
      fish.biteFlashSec = 0.32;
      const damage = cfg.fishBiteDamageBase + (def.wave - 1) * cfg.fishBiteDamagePerWave;
      damageTileAndBuilding(shelter, tile, damage * (fish.kind === 'shark' ? 2.2 : fish.kind === 'armor' ? 1.3 : 1), 'fish', { x: fish.x, z: fish.z });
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
  for (const shot of def.shots) shot.ageSec += dt;
  def.shots = def.shots.filter((s) => s.ageSec < 0.28);
  for (const hit of def.tileHits) hit.ageSec += dt;
  def.tileHits = def.tileHits.filter((h) => h.ageSec < 6);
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
