import type {
  SeaPoiState,
  ShelterDefenseState,
  ShelterPowerState,
  ShelterState,
  WorldLootNode
} from '../types.ts';

/**
 * Wire helpers shared by the authoritative core, the WebSocket server and the client transports.
 *
 * Snapshots go out at 20Hz, so both change detection and serialisation have to stay cheap. The
 * shelter is split in two:
 *
 * - the **structural** part (deck tiles, buildings, walls, storage, links, progression...) only
 *   changes when somebody builds, collects or a wave breaks something. It is versioned per room
 *   and only re-sent when that version moves;
 * - the **hot** part holds every field the simulation advances on (nearly) every tick: clocks,
 *   production progress, captive needs, deck/building/wall HP, the power grid and the fish wave.
 *   It is small and rides on every snapshot.
 *
 * Every per-tick field MUST be listed here. A field that keeps changing but is not hot makes the
 * structural version move every tick, which silently re-sends the whole shelter at 20Hz (that
 * is what `tests/arch_hardening.test.ts` guards against with real saves).
 */

/** Per-element shelter fields that move every tick; they travel index-aligned in `hot.cols`. */
export const SHELTER_HOT_COLUMNS = {
  tiles: ['hp'],
  buildings: ['progressSec', 'readyQty', 'hp', 'rustedSec', 'frozenSec', 'constructionSec', 'pupSec'],
  captives: ['morale', 'hunger', 'stamina', 'health', 'diseaseSec', 'salvageProgressSec'],
  walls: ['hp', 'restSec'],
  barricades: ['hp']
} as const satisfies Partial<Record<keyof ShelterState, readonly string[]>>;

export type ShelterHotListKey = keyof typeof SHELTER_HOT_COLUMNS;

/** Top-level clocks that advance every tick. */
const HOT_CLOCK_KEYS = ['worldTimeSec', 'weatherTimerSec'] as const;
/** Whole sub-objects that change every tick (grid charge and fire ages, the fish wave). */
const HOT_SUBTREE_KEYS = ['power', 'defense'] as const;
/** NPC countdowns inside `npcEvents`. */
const HOT_NPC_KEYS = ['nextEventSec', 'activeRemainingSec'] as const;

const HOT_TOP_LEVEL = new Set<string>([...HOT_CLOCK_KEYS, ...HOT_SUBTREE_KEYS]);

export interface ShelterHotWire {
  clock: { worldTimeSec: number; weatherTimerSec: number };
  npc?: { nextEventSec?: number; activeRemainingSec?: number };
  power?: ShelterPowerState;
  defense?: ShelterDefenseState;
  /**
   * Column-major per-list values in structural element order: `cols.buildings.hp[i]` is the HP
   * of `buildings[i]`. `null` stands for a field the element does not have; a column that is
   * null for every element is left out.
   */
  cols: Partial<Record<ShelterHotListKey, Record<string, Array<number | null>>>>;
}

function withoutKeys(obj: object, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!keys.includes(k)) out[k] = v;
  }
  return out;
}

/**
 * Splits a shelter into its structural view (plain object, safe to stringify) and its hot
 * payload. Neither result shares mutable state with the shelter beyond read-only references.
 */
export function splitShelterForWire(s: ShelterState): {
  struct: Record<string, unknown>;
  hot: ShelterHotWire;
} {
  const struct: Record<string, unknown> = {};
  const cols: ShelterHotWire['cols'] = {};
  for (const [key, value] of Object.entries(s)) {
    if (HOT_TOP_LEVEL.has(key)) continue;
    if (key === 'npcEvents' && value && typeof value === 'object') {
      struct[key] = withoutKeys(value, HOT_NPC_KEYS);
      continue;
    }
    const columns = (SHELTER_HOT_COLUMNS as Record<string, readonly string[]>)[key];
    if (columns && Array.isArray(value)) {
      struct[key] = value.map((el: object) => withoutKeys(el, columns));
      const listCols: Record<string, Array<number | null>> = {};
      for (const c of columns) {
        let any = false;
        const column = value.map((el: Record<string, unknown>) => {
          const v = el[c];
          if (typeof v !== 'number') return null;
          any = true;
          return v;
        });
        if (any) listCols[c] = column;
      }
      cols[key as ShelterHotListKey] = listCols;
      continue;
    }
    struct[key] = value;
  }
  const hot: ShelterHotWire = {
    clock: { worldTimeSec: s.worldTimeSec ?? 0, weatherTimerSec: s.weatherTimerSec ?? 0 },
    cols
  };
  if (s.npcEvents) {
    hot.npc = {
      nextEventSec: s.npcEvents.nextEventSec,
      activeRemainingSec: s.npcEvents.activeRemainingSec
    };
  }
  if (s.power) hot.power = s.power;
  if (s.defense) hot.defense = s.defense;
  return { struct, hot };
}

/** Structural shelter JSON plus hot JSON, as computed once per room per tick by the core. */
export function encodeShelterWire(s: ShelterState): { structJson: string; hotJson: string } {
  const { struct, hot } = splitShelterForWire(s);
  return {
    structJson: JSON.stringify(struct, roundFloatReplacer),
    hotJson: JSON.stringify(hot, roundHotReplacer)
  };
}

/**
 * Writes a hot payload onto a (cached or freshly parsed) client-side shelter. Returns false when
 * a list no longer lines up with the structural copy; that list is left untouched.
 */
export function applyShelterHot(s: ShelterState, hot: ShelterHotWire): boolean {
  let aligned = true;
  s.worldTimeSec = hot.clock.worldTimeSec;
  s.weatherTimerSec = hot.clock.weatherTimerSec;
  if (hot.npc && s.npcEvents) {
    if (hot.npc.nextEventSec !== undefined) s.npcEvents.nextEventSec = hot.npc.nextEventSec;
    if (hot.npc.activeRemainingSec !== undefined) {
      s.npcEvents.activeRemainingSec = hot.npc.activeRemainingSec;
    }
  }
  if (hot.power) s.power = hot.power;
  if (hot.defense) s.defense = hot.defense;
  for (const [key, listCols] of Object.entries(hot.cols) as Array<
    [ShelterHotListKey, Record<string, Array<number | null>>]
  >) {
    const list = s[key] as unknown as Array<Record<string, unknown>> | undefined;
    const columns = SHELTER_HOT_COLUMNS[key] as readonly string[] | undefined;
    if (!Array.isArray(list) || !columns) {
      aligned = false;
      continue;
    }
    if (Object.values(listCols).some((column) => column.length !== list.length)) {
      aligned = false;
      continue;
    }
    for (const c of columns) {
      const column = listCols[c];
      for (let i = 0; i < list.length; i++) {
        const v = column?.[i];
        if (v === null || v === undefined) delete list[i][c];
        else list[i][c] = v;
      }
    }
  }
  return aligned;
}

export function roundFloatReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value)) {
    return Math.round(value * 1000) / 1000;
  }
  return value;
}

/** The hot payload only feeds HUD bars, timers and 20Hz positions: centimetre precision is plenty. */
export function roundHotReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value)) {
    return Math.round(value * 100) / 100;
  }
  return value;
}

/** FNV-1a string hash, used to fold identifiers into a numeric signature. */
export function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
  }
  return hash | 0;
}

/**
 * Cheap content signature for the AOI-filtered loot nodes plus the POI list.
 * Two snapshots with the same signature carry identical static data and can skip the payload.
 * POI channelling progress is quantised to 0.5s so a channel in progress does not force a
 * re-send on every tick.
 */
export function computeRaidStaticsSig(
  nodes: readonly WorldLootNode[],
  pois: readonly SeaPoiState[]
): number {
  let sig = (nodes.length * 31 + pois.length) | 0;
  for (const n of nodes) {
    sig = Math.imul(sig ^ hashString(n.uid), 16777619);
    sig =
      (sig +
        Math.imul(n.qty | 0, 2654435761) +
        Math.round(n.x) +
        Math.round(n.y) * 3 +
        Math.round(n.z) * 7 +
        (n.collected ? 977 : 0)) |
      0;
  }
  for (const p of pois) {
    sig = Math.imul(sig ^ hashString(p.uid), 16777619);
    sig = (sig + (p.looted ? 613 : 0) + Math.round(p.progressSec * 2)) | 0;
  }
  return sig | 0;
}
