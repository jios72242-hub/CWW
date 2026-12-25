import type { BuildingKind, PlacedBuilding } from '../types.ts';
import { buildingStockCap } from './buildings.ts';
import { SPONGE_BOOST } from './ecology.ts';

/**
 * 1x1 absurd-adjacency combos. Every rule is a 4-neighbour pair, matching the build-grid loop:
 * planning where a facility stands is now part of the strategy instead of "just place it anywhere".
 */
export type AdjacencyEffect =
  | 'crop_growth'
  | 'glow_fish'
  | 'koi_mutation'
  | 'salt_speed'
  | 'power'
  | 'dorm_rest'
  | 'crop_bonus'
  | 'lightning_salt'
  | 'water_prefilter';

export interface AdjacencyRule {
  id: string;
  name: string;
  description: string;
  a: BuildingKind;
  b: BuildingKind;
  /** Minimum level required on the `a` side (used for the Lv2 blower turret). */
  aMinLevel?: 1 | 2 | 3;
  effect: AdjacencyEffect;
  /** Additive bonus: crop 1 = +100%, glow 0.35 = 35% chance, salt 0.8 = +80%, power 0.3 = +30%. */
  bonus: number;
  /** Replaces `bonus` when it grows with the level of the `a` side. */
  bonusByLevel?: Readonly<Record<1 | 2 | 3, number>>;
  color: string;
}

export const ADJACENCY_RULES: AdjacencyRule[] = [
  {
    id: 'organic_fertilizer',
    name: '有机肥力',
    description: '黄金马桶的“天然肥料”让相邻菜圃疯长：生长速度 +100%。',
    a: 'golden_toilet',
    b: 'crop_planter',
    effect: 'crop_growth',
    bonus: 1,
    color: '#84cc16'
  },
  {
    id: 'mutant_oxygen',
    name: '变异富氧',
    description: '河豚造氧机的富氧海水灌进养鱼区：生长 +30%，收鱼时 35% 变异为废灯泡霓虹灯笼鱼。',
    a: 'puffer_oxygen',
    b: 'fish_farm',
    effect: 'glow_fish',
    bonus: 0.35,
    color: '#22d3ee'
  },
  {
    id: 'golden_koi',
    name: '黄金锦鲤',
    description: '黄金马桶的“富贵水”流进养鱼区：收鱼时有 5% 概率养出土豪金锦鲤王。',
    a: 'golden_toilet',
    b: 'fish_farm',
    effect: 'koi_mutation',
    bonus: 0.05,
    color: '#f59e0b'
  },
  {
    id: 'wind_dry',
    name: '强风速干',
    description: 'Lv2+ 暴风吹风炮对着晒盐架猛吹：晒盐产速 +80%。',
    a: 'defense_turret',
    aMinLevel: 2,
    b: 'salt_rack',
    effect: 'salt_speed',
    bonus: 0.8,
    color: '#fb923c'
  },
  {
    id: 'disco_bike',
    name: '动感单车',
    description: '广场舞大喇叭给蹬车的俘虏打拍子：相邻脚踏发电机效率 +30%。',
    a: 'megaphone',
    b: 'pedal_generator',
    effect: 'power',
    bonus: 0.3,
    color: '#f472b6'
  },
  {
    id: 'luxury_suite',
    name: '五星海景套房',
    description: '黄金马桶紧邻俘虏宿舍：俘虏休息恢复体力与士气速度 +60%。',
    a: 'golden_toilet',
    b: 'dormitory',
    effect: 'dorm_rest',
    bonus: 0.6,
    color: '#fde047'
  },
  {
    id: 'disco_crops',
    name: '胎教音乐菜园',
    description: '广场舞大喇叭对着浮箱菜圃外放神曲：海蔬生长速度 +35%。',
    a: 'megaphone',
    b: 'crop_planter',
    effect: 'crop_bonus',
    bonus: 0.35,
    color: '#4ade80'
  },
  {
    id: 'lightning_salt',
    name: '雷暴焦香烤盐',
    description: '铜丝避雷针挨着晒盐架：晒盐速度 +40%，每次接雷还会直接结晶出 3 份海盐。',
    a: 'lightning_rod',
    b: 'salt_rack',
    effect: 'lightning_salt',
    bonus: 0.4,
    color: '#facc15'
  },
  {
    id: 'sponge_dew',
    name: '海绵预过滤',
    description: '海绵生物过滤器先滤掉泥沙：相邻集露净水器产水 +25%，升级后 +35% / +50%。几座海绵只算最强的一座。',
    a: 'sponge_filter',
    b: 'water_purifier',
    effect: 'water_prefilter',
    bonus: SPONGE_BOOST[1],
    bonusByLevel: SPONGE_BOOST,
    color: '#f2b84b'
  },
  {
    id: 'sponge_sea',
    name: '海绵预过滤',
    description: '海绵生物过滤器先滤掉泥沙：相邻海水净化器产水 +25%，升级后 +35% / +50%。几座海绵只算最强的一座。',
    a: 'sponge_filter',
    b: 'sea_purifier',
    effect: 'water_prefilter',
    bonus: SPONGE_BOOST[1],
    bonusByLevel: SPONGE_BOOST,
    color: '#f2b84b'
  }
];

/** Strength of a combo whose supplying building has this level. */
export function adjacencyBonusAt(rule: AdjacencyRule, sourceLevel: 1 | 2 | 3): number {
  return rule.bonusByLevel?.[sourceLevel] ?? rule.bonus;
}

export interface AdjacencyBonus {
  rule: AdjacencyRule;
  /** Building that supplies the combo (toilet / oxygen machine / turret / megaphone). */
  sourceUid: string;
  /** Building that receives the bonus (planter / fish farm / salt rack / generator). */
  targetUid: string;
  gx: number;
  gz: number;
  level: 1 | 2 | 3;
  /** Strength at the level the supplying building has. */
  value: number;
}

export interface AdjacencySnapshot {
  bonuses: AdjacencyBonus[];
  /** target uid -> multiplier on growth/production rate. */
  cropGrowthMult: Map<string, number>;
  saltSpeedMult: Map<string, number>;
  powerMult: Map<string, number>;
  /** Purifier uid -> multiplier from the best sponge filter beside it that still has room. */
  waterSpeedMult: Map<string, number>;
  /** Sponge filters with a finished purifier beside them; the others have nothing to do. */
  fedSpongeUids: Set<string>;
  /** target fish-farm uid -> chance for a collected fish to become a glow fish. */
  glowChance: Map<string, number>;
  /** Golden toilet -> fish farm: 5% golden koi chance. */
  koiChance: Map<string, number>;
  /** Puffer oxygen -> fish farm: +30% growth. */
  fishGrowthMult: Map<string, number>;
  /** True when a working megaphone exists anywhere (passive captive morale aura). */
  hasMegaphone: boolean;
  /** True when a golden toilet exists (small captive hygiene/morale aura). */
  hasGoldenToilet: boolean;
  /** True when golden toilet + dormitory are 4-neighbors (+60% dorm rest). */
  hasLuxurySuite: boolean;
  /** Lightning rod uid -> adjacent salt_rack uids for instant storm salt bursts. */
  lightningSaltRackUids: Map<string, string[]>;
}

const NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
];

function addMultiplier(map: Map<string, number>, uid: string, delta: number): void {
  map.set(uid, Math.max(1, (map.get(uid) ?? 1) + delta));
}

/**
 * Pure adjacency evaluation shared by the production sim, the build hints, the HUD and tests.
 * Only living buildings participate; each 4-neighbour pair can trigger each rule once.
 */
export function computeAdjacency(buildings: readonly PlacedBuilding[]): AdjacencySnapshot {
  const bonuses: AdjacencyBonus[] = [];
  const cropGrowthMult = new Map<string, number>();
  const saltSpeedMult = new Map<string, number>();
  const powerMult = new Map<string, number>();
  const waterSpeedMult = new Map<string, number>();
  const fedSpongeUids = new Set<string>();
  const glowChance = new Map<string, number>();
  const koiChance = new Map<string, number>();
  const fishGrowthMult = new Map<string, number>();
  const lightningSaltRackUids = new Map<string, string[]>();
  let hasLuxurySuite = false;
  const byCell = new Map<string, PlacedBuilding>();
  for (const b of buildings) {
    if (b.hp <= 0) continue;
    byCell.set(`${b.gx},${b.gz}`, b);
  }
  const seenPairs = new Set<string>();

  for (const building of byCell.values()) {
    for (const [dx, dz] of NEIGHBOR_OFFSETS) {
      const other = byCell.get(`${building.gx + dx},${building.gz + dz}`);
      if (!other) continue;
      for (const rule of ADJACENCY_RULES) {
        let source: PlacedBuilding | null = null;
        let target: PlacedBuilding | null = null;
        if (
          building.kind === rule.a &&
          other.kind === rule.b &&
          (!rule.aMinLevel || building.level >= rule.aMinLevel)
        ) {
          source = building;
          target = other;
        } else if (
          other.kind === rule.a &&
          building.kind === rule.b &&
          (!rule.aMinLevel || other.level >= rule.aMinLevel)
        ) {
          source = other;
          target = building;
        }
        if (!source || !target) continue;
        const value = adjacencyBonusAt(rule, source.level);
        if (rule.effect === 'water_prefilter') {
          if ((source.constructionSec ?? 0) > 0 || (target.constructionSec ?? 0) > 0) continue;
          fedSpongeUids.add(source.uid);
          // A full settling box lets no more water through.
          if (source.readyQty >= buildingStockCap(source.kind, source.level)) continue;
        }
        const pairKey = `${rule.id}:${source.uid}:${target.uid}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        bonuses.push({
          rule,
          sourceUid: source.uid,
          targetUid: target.uid,
          gx: target.gx,
          gz: target.gz,
          level: target.level,
          value
        });
        switch (rule.effect) {
          case 'crop_growth':
            addMultiplier(cropGrowthMult, target.uid, rule.bonus);
            break;
          case 'salt_speed':
            addMultiplier(saltSpeedMult, target.uid, rule.bonus);
            break;
          case 'water_prefilter':
            waterSpeedMult.set(target.uid, Math.max(waterSpeedMult.get(target.uid) ?? 1, 1 + value));
            break;
          case 'power':
            addMultiplier(powerMult, target.uid, rule.bonus);
            break;
          case 'glow_fish':
            glowChance.set(target.uid, Math.min(0.7, (glowChance.get(target.uid) ?? 0) + rule.bonus));
            if (target.kind === 'fish_farm') addMultiplier(fishGrowthMult, target.uid, 0.3);
            break;
          case 'koi_mutation':
            koiChance.set(target.uid, Math.min(0.25, (koiChance.get(target.uid) ?? 0) + rule.bonus));
            break;
          case 'dorm_rest':
            hasLuxurySuite = true;
            break;
          case 'crop_bonus':
            addMultiplier(cropGrowthMult, target.uid, rule.bonus);
            break;
          case 'lightning_salt': {
            addMultiplier(saltSpeedMult, target.uid, rule.bonus);
            const list = lightningSaltRackUids.get(source.uid) ?? [];
            if (!list.includes(target.uid)) list.push(target.uid);
            lightningSaltRackUids.set(source.uid, list);
            break;
          }
        }
      }
    }
  }

  return {
    bonuses,
    cropGrowthMult,
    saltSpeedMult,
    powerMult,
    waterSpeedMult,
    fedSpongeUids,
    glowChance,
    koiChance,
    fishGrowthMult,
    hasMegaphone: [...byCell.values()].some((b) => b.kind === 'megaphone'),
    hasGoldenToilet: [...byCell.values()].some((b) => b.kind === 'golden_toilet'),
    hasLuxurySuite,
    lightningSaltRackUids
  };
}

/** uid of the hypothetical building used while previewing a placement or relocation. */
export const ADJACENCY_PREVIEW_UID = '__adjacency_preview__';

export interface AdjacencyPreviewHit {
  rule: AdjacencyRule;
  /** Existing neighbour that forms (or would form) the combo with the previewed cell. */
  partner: PlacedBuilding;
  /** True when the previewed cell supplies the combo (the rule's `a` side). */
  selfIsSource: boolean;
  /** Strength at the level the supplying building has. */
  value: number;
  /** Set when the kinds match but the supplying side still needs a higher level. */
  needsLevel: 1 | 2 | 3 | null;
}

/**
 * Adjacency combos a building of `kind`/`level` would trigger at `gx,gz`.
 * Pure and side-effect free: it evaluates the real rule table on a hypothetical building list,
 * so the placement preview can never disagree with what the sim will apply afterwards.
 * `ignoreUid` drops the building being relocated from its old cell.
 */
export function previewAdjacency(
  buildings: readonly PlacedBuilding[],
  kind: BuildingKind,
  level: 1 | 2 | 3,
  gx: number,
  gz: number,
  opts?: { ignoreUid?: string | null }
): AdjacencyPreviewHit[] {
  const ignoreUid = opts?.ignoreUid ?? null;
  const byCell = new Map<string, PlacedBuilding>();
  const byUid = new Map<string, PlacedBuilding>();
  for (const b of buildings) {
    if (b.hp <= 0 || b.uid === ignoreUid) continue;
    byCell.set(`${b.gx},${b.gz}`, b);
    byUid.set(b.uid, b);
  }
  const virtual: PlacedBuilding = {
    uid: ADJACENCY_PREVIEW_UID,
    kind,
    gx,
    gz,
    level,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: 1,
    maxHp: 1
  };
  const snapshot = computeAdjacency([...byCell.values(), virtual]);
  const hits: AdjacencyPreviewHit[] = [];
  for (const bonus of snapshot.bonuses) {
    const selfIsSource = bonus.sourceUid === ADJACENCY_PREVIEW_UID;
    if (!selfIsSource && bonus.targetUid !== ADJACENCY_PREVIEW_UID) continue;
    const partner = byUid.get(selfIsSource ? bonus.targetUid : bonus.sourceUid);
    if (!partner) continue;
    hits.push({ rule: bonus.rule, partner, selfIsSource, value: bonus.value, needsLevel: null });
  }

  // Kinds that match but are still gated by `aMinLevel`: show the player what an upgrade unlocks.
  for (const [dx, dz] of NEIGHBOR_OFFSETS) {
    const other = byCell.get(`${gx + dx},${gz + dz}`);
    if (!other) continue;
    for (const rule of ADJACENCY_RULES) {
      const selfIsA = kind === rule.a && other.kind === rule.b;
      const otherIsA = other.kind === rule.a && kind === rule.b;
      if (!selfIsA && !otherIsA) continue;
      const sourceLevel = selfIsA ? level : other.level;
      if (!rule.aMinLevel || sourceLevel >= rule.aMinLevel) continue;
      hits.push({ rule, partner: other, selfIsSource: selfIsA, value: rule.bonus, needsLevel: rule.aMinLevel });
    }
  }
  return hits;
}
