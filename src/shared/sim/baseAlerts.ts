import { BUILDINGS, RAFT_GRID_CONFIG, buildingCenter } from '../config/buildings.ts';
import { WALL_DEFS, wallCollisionCenter } from '../config/walls.ts';
import type { PlacedBuilding, ShelterState, WallKind } from '../types.ts';
import { getBuildingUtilityPorts } from './shelterSim.ts';

/**
 * Base anomaly alerts for the top HUD strip: burning, cut-off, stalled and damaged pieces of a
 * big raft, each with a world focus point so the camera can glide to it. Pure and shared so the
 * rules are unit-tested and never drift from what the renderer highlights.
 */

export type BaseAlertKind = 'fire' | 'outage' | 'stalled' | 'damaged';

/** Display order of the chips, most urgent first. */
export const BASE_ALERT_ORDER: readonly BaseAlertKind[] = ['fire', 'outage', 'stalled', 'damaged'];

export const BASE_ALERT_META: Record<BaseAlertKind, { icon: string; label: string }> = {
  fire: { icon: '🔥', label: '着火' },
  outage: { icon: '⚡', label: '断电' },
  stalled: { icon: '❄', label: '停机' },
  damaged: { icon: '🛠', label: '受损' }
};

/** A tile, wall or facility at or below this share of its max HP counts as damaged. */
export const DAMAGE_ALERT_RATIO = 0.6;

export interface BaseAlertTarget {
  /** Stable identity across snapshots: `b:<uid>`, `w:<uid>` or `t:<gx>,<gz>`. */
  key: string;
  kind: BaseAlertKind;
  target: 'building' | 'wall' | 'tile';
  uid?: string;
  /** Set for wall targets (the repair cost depends on it). */
  wallKind?: WallKind;
  gx: number;
  gz: number;
  /** World-space focus point (metres). */
  x: number;
  z: number;
  label: string;
  detail: string;
  /** hp / maxHp, 0..1. */
  ratio: number;
  /** Higher is more urgent; alerts of one kind are sorted by it. */
  severity: number;
}

export interface BaseAlertSummary {
  byKind: Record<BaseAlertKind, BaseAlertTarget[]>;
  total: number;
  /** Cheap change signature for the HUD (keys plus 10% HP buckets). */
  sig: string;
}

function ratioOf(piece: { hp: number; maxHp: number }): number {
  return Math.max(0, Math.min(1, piece.hp / Math.max(1, piece.maxHp)));
}

function isBuilt(b: PlacedBuilding): boolean {
  return b.hp > 0 && (b.constructionSec ?? 0) <= 0;
}

/**
 * Wired consumers whose every power line ends at a destroyed, removed or unfinished source.
 * A consumer that was never wired is not an outage (it only misses the wiring bonus), so a
 * fresh base does not light up the alert strip.
 */
export function findPowerOutages(shelter: ShelterState): PlacedBuilding[] {
  const links = shelter.links ?? [];
  if (links.length === 0) return [];
  const byUid = new Map<string, PlacedBuilding>();
  for (const b of shelter.buildings) byUid.set(b.uid, b);
  const out: PlacedBuilding[] = [];
  for (const b of shelter.buildings) {
    if (!isBuilt(b) || !getBuildingUtilityPorts(b.kind).powerConsumer) continue;
    let wired = false;
    let live = false;
    for (const l of links) {
      if (l.kind !== 'power' || l.toUid !== b.uid) continue;
      wired = true;
      const src = byUid.get(l.fromUid);
      if (src && isBuilt(src)) {
        live = true;
        break;
      }
    }
    if (wired && !live) out.push(b);
  }
  return out;
}

export function collectBaseAlerts(shelter: ShelterState): BaseAlertSummary {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const byKind: Record<BaseAlertKind, BaseAlertTarget[]> = {
    fire: [],
    outage: [],
    stalled: [],
    damaged: []
  };
  const burning = new Set<string>();

  const pushBuilding = (
    b: PlacedBuilding,
    kind: BaseAlertKind,
    detail: string,
    severity: number
  ): void => {
    const c = buildingCenter(b.gx, b.gz, b.kind, step);
    byKind[kind].push({
      key: `b:${b.uid}`,
      kind,
      target: 'building',
      uid: b.uid,
      gx: b.gx,
      gz: b.gz,
      x: c.x,
      z: c.z,
      label: `${BUILDINGS[b.kind]?.name ?? b.kind} Lv.${b.level}`,
      detail,
      ratio: ratioOf(b),
      severity
    });
  };

  for (const fire of shelter.power?.fires ?? []) {
    const b = shelter.buildings.find((it) => it.uid === fire.uid && it.hp > 0);
    if (!b) continue;
    burning.add(b.uid);
    const pct = Math.round(ratioOf(b) * 100);
    pushBuilding(b, 'fire', `起火 · 耐久 ${pct}%`, 300 + (100 - pct) + Math.min(30, fire.ageSec));
  }

  for (const b of findPowerOutages(shelter)) {
    pushBuilding(b, 'outage', '电源损毁，线路断开', 200 + (100 - Math.round(ratioOf(b) * 100)) * 0.1);
  }

  for (const b of shelter.buildings) {
    if (!isBuilt(b)) continue;
    const frozen = b.frozenSec ?? 0;
    const rusted = b.rustedSec ?? 0;
    if (frozen > 0) {
      pushBuilding(b, 'stalled', `冰冻停机 ${Math.ceil(frozen)}s`, 150 + frozen);
    } else if (rusted > 0) {
      pushBuilding(b, 'stalled', `酸液锈蚀 · 射速减半 ${Math.ceil(rusted)}s`, 140 + rusted);
    }
  }

  for (const b of shelter.buildings) {
    if (!isBuilt(b) || burning.has(b.uid)) continue;
    const r = ratioOf(b);
    if (r > DAMAGE_ALERT_RATIO) continue;
    const pct = Math.round(r * 100);
    pushBuilding(b, 'damaged', `耐久 ${pct}%`, 100 + (100 - pct));
  }
  for (const w of shelter.walls ?? []) {
    const def = WALL_DEFS[w.kind];
    // Coral grows back by itself: there is nothing to go and repair.
    if (!def || def.living || w.hp <= 0) continue;
    const r = ratioOf(w);
    if (r > DAMAGE_ALERT_RATIO) continue;
    const pct = Math.round(r * 100);
    const c = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
    byKind.damaged.push({
      key: `w:${w.uid}`,
      kind: 'damaged',
      target: 'wall',
      uid: w.uid,
      wallKind: w.kind,
      gx: w.gx,
      gz: w.gz,
      x: c.x,
      z: c.z,
      label: `${def.name} Lv.${w.level}`,
      detail: `耐久 ${pct}%`,
      ratio: r,
      // Walls are the outer defence: rank them a little above equally damaged facilities.
      severity: 105 + (100 - pct)
    });
  }
  for (const t of shelter.tiles) {
    const r = ratioOf(t);
    if (r > DAMAGE_ALERT_RATIO) continue;
    const pct = Math.round(r * 100);
    byKind.damaged.push({
      key: `t:${t.gx},${t.gz}`,
      kind: 'damaged',
      target: 'tile',
      gx: t.gx,
      gz: t.gz,
      x: t.gx * step,
      z: t.gz * step,
      label: `甲板 Lv.${t.tier} (${t.gx},${t.gz})`,
      detail: `耐久 ${pct}%`,
      ratio: r,
      severity: 95 + (100 - pct)
    });
  }

  let total = 0;
  let sig = '';
  for (const kind of BASE_ALERT_ORDER) {
    const list = byKind[kind];
    list.sort((a, b) => b.severity - a.severity || (a.key < b.key ? -1 : 1));
    total += list.length;
    sig += `${kind}:`;
    for (const a of list) sig += `${a.key}@${Math.floor(a.ratio * 10)};`;
    sig += '|';
  }
  return { byKind, total, sig };
}

/**
 * Next alert to focus when a chip is pressed again: keeps cycling in severity order and
 * survives the list changing underneath (a fixed piece drops out, a new fire appears).
 */
export function nextAlertTarget(
  list: readonly BaseAlertTarget[],
  currentKey: string | null
): { target: BaseAlertTarget; index: number } | null {
  if (list.length === 0) return null;
  if (!currentKey) return { target: list[0], index: 0 };
  const idx = list.findIndex((a) => a.key === currentKey);
  const next = idx < 0 ? 0 : (idx + 1) % list.length;
  return { target: list[next], index: next };
}
