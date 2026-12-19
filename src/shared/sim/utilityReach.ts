import { BUILDINGS, RAFT_GRID_CONFIG, buildingCenter } from '../config/buildings.ts';
import type { BuildingKind, PlacedBuilding, ShelterState, UtilityLinkKind } from '../types.ts';
import { MAX_UTILITY_LINKS_PER_PORT, getBuildingUtilityPorts } from './shelterSim.ts';

/**
 * Placement-time water/power reach preview: which facilities a building would be able to wire to
 * if it were placed (or relocated) on a given cell. Utility links have no distance limit, so the
 * preview shows the nearest useful partners per utility instead of every facility on the raft.
 */

export interface UtilityReachLink {
  uid: string;
  kind: UtilityLinkKind;
  /** 'out': the placed building feeds this partner; 'in': the partner feeds the placed building. */
  direction: 'out' | 'in';
  name: string;
  x: number;
  z: number;
  dist: number;
  /** Relocation only: this cable already exists and will follow the building. */
  existing: boolean;
  /** The partner's source port is already at its link limit, so it cannot take another cable. */
  full: boolean;
}

export interface UtilityReachPlan {
  origin: { x: number; z: number };
  links: UtilityReachLink[];
  /** Counts for the placement bar: live partners (not full) per utility. */
  power: number;
  water: number;
}

/** Nearest partners shown per utility. Matches the source port limit. */
export const UTILITY_REACH_MAX_PER_KIND = MAX_UTILITY_LINKS_PER_PORT;

function isLive(b: PlacedBuilding): boolean {
  return b.hp > 0 && (b.constructionSec ?? 0) <= 0;
}

export function planUtilityReach(
  shelter: ShelterState,
  kind: BuildingKind,
  gx: number,
  gz: number,
  opts: { ignoreUid?: string | null; maxPerKind?: number } = {}
): UtilityReachPlan {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const origin = buildingCenter(gx, gz, kind, step);
  const ports = getBuildingUtilityPorts(kind);
  const ignoreUid = opts.ignoreUid ?? null;
  const maxPerKind = opts.maxPerKind ?? UTILITY_REACH_MAX_PER_KIND;
  const links = shelter.links ?? [];
  const empty: UtilityReachPlan = { origin, links: [], power: 0, water: 0 };
  if (!ports.powerSource && !ports.powerConsumer && !ports.waterSource && !ports.waterConsumer) {
    return empty;
  }

  const sourceLoad = (uid: string, k: UtilityLinkKind): number =>
    links.filter((l) => l.kind === k && l.fromUid === uid && l.toUid !== ignoreUid).length;
  const linkedTo = (uid: string, k: UtilityLinkKind): boolean =>
    ignoreUid !== null &&
    links.some(
      (l) =>
        l.kind === k &&
        ((l.fromUid === ignoreUid && l.toUid === uid) || (l.toUid === ignoreUid && l.fromUid === uid))
    );
  const consumerFed = (uid: string, k: UtilityLinkKind): boolean =>
    links.some((l) => l.kind === k && l.toUid === uid && l.fromUid !== ignoreUid);

  const collect = (k: UtilityLinkKind, direction: 'out' | 'in'): UtilityReachLink[] => {
    const out: UtilityReachLink[] = [];
    for (const b of shelter.buildings) {
      if (b.uid === ignoreUid || !isLive(b)) continue;
      const p = getBuildingUtilityPorts(b.kind);
      const partnerOk =
        direction === 'in'
          ? k === 'power'
            ? p.powerSource
            : p.waterSource
          : k === 'power'
            ? p.powerConsumer
            : p.waterConsumer;
      if (!partnerOk) continue;
      const existing = linkedTo(b.uid, k);
      // A partner already fed by another source is no use to a new source, unless it is the
      // building's own cable during a relocation.
      if (direction === 'out' && !existing && consumerFed(b.uid, k)) continue;
      const c = buildingCenter(b.gx, b.gz, b.kind, step);
      out.push({
        uid: b.uid,
        kind: k,
        direction,
        name: BUILDINGS[b.kind]?.name ?? b.kind,
        x: c.x,
        z: c.z,
        dist: Math.hypot(c.x - origin.x, c.z - origin.z),
        existing,
        full: direction === 'in' && !existing && sourceLoad(b.uid, k) >= MAX_UTILITY_LINKS_PER_PORT
      });
    }
    out.sort(
      (a, b) =>
        Number(b.existing) - Number(a.existing) || Number(a.full) - Number(b.full) || a.dist - b.dist
    );
    return out.slice(0, Math.max(maxPerKind, out.filter((l) => l.existing).length));
  };

  const result: UtilityReachLink[] = [];
  if (ports.powerConsumer) result.push(...collect('power', 'in'));
  if (ports.powerSource) result.push(...collect('power', 'out'));
  if (ports.waterConsumer) result.push(...collect('water', 'in'));
  if (ports.waterSource) result.push(...collect('water', 'out'));
  return {
    origin,
    links: result,
    power: result.filter((l) => l.kind === 'power' && !l.full).length,
    water: result.filter((l) => l.kind === 'water' && !l.full).length
  };
}

/**
 * One-line placement-bar summary of a reach plan, e.g. "⚡ 可接电源 2 · 💧 可接水源 1".
 * `relocating` adds how many existing cables follow the building.
 */
export function describeUtilityReach(kind: BuildingKind, plan: UtilityReachPlan, relocating = false): string {
  const ports = getBuildingUtilityPorts(kind);
  const live = (k: UtilityLinkKind, direction: 'in' | 'out'): number =>
    plan.links.filter((l) => l.kind === k && l.direction === direction && !l.full).length;
  const parts: string[] = [];
  if (ports.powerConsumer) {
    const n = live('power', 'in');
    parts.push(n > 0 ? `⚡ 可接电源 ${n}` : '⚡ 电源端口已满');
  }
  if (ports.powerSource) {
    const n = live('power', 'out');
    parts.push(n > 0 ? `⚡ 可供电 ${n} 台` : '⚡ 暂无待供电设施');
  }
  if (ports.waterConsumer) {
    const n = live('water', 'in');
    parts.push(n > 0 ? `💧 可接水源 ${n}` : '💧 附近没有净水器');
  }
  if (ports.waterSource) {
    const n = live('water', 'out');
    parts.push(n > 0 ? `💧 可供水 ${n} 台` : '💧 暂无待供水设施');
  }
  if (relocating) {
    const kept = plan.links.filter((l) => l.existing).length;
    if (kept > 0) parts.push(`🔗 ${kept} 条线路随迁`);
  }
  return parts.join(' · ');
}
