import type { SeaPoiState, ShelterState, WorldLootNode } from '../types.ts';

/**
 * Wire helpers shared by the authoritative core and the WebSocket server.
 *
 * Snapshots go out at 20Hz, so both change detection and serialisation have to stay cheap:
 * structural shelter changes are tracked with a version number, and the near-static raid lists
 * (loot nodes, POIs) are only re-sent when their content signature changes.
 */

/** Shelter fields that advance every tick and never count as a structural change. */
export const SHELTER_CLOCK_KEYS = new Set([
  'worldTimeSec',
  'weatherTimerSec',
  'nextFireSec',
  'nextLightningSec',
  'nextEventSec',
  'surgeTimerSec',
  'surgeWarnSec'
]);

/**
 * The per-tick shelter clocks that `shelterStructReplacer` strips from the shelter payload. They
 * travel beside it on every delta snapshot so clients keep the day cycle, weather countdown and
 * surge warning ticking (without this the shelter arrives with `worldTimeSec` undefined).
 */
export interface ShelterClockWire {
  worldTimeSec: number;
  weatherTimerSec: number;
  nextFireSec?: number;
  nextLightningSec?: number;
  nextEventSec?: number;
  surgeTimerSec?: number;
  surgeWarnSec?: number;
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

export function pickShelterClock(s: ShelterState): ShelterClockWire {
  const out: ShelterClockWire = {
    worldTimeSec: round3(s.worldTimeSec ?? 0),
    weatherTimerSec: round3(s.weatherTimerSec ?? 0)
  };
  if (s.power) {
    out.nextFireSec = round3(s.power.nextFireSec ?? 0);
    out.nextLightningSec = round3(s.power.nextLightningSec ?? 0);
  }
  if (s.npcEvents) out.nextEventSec = round3(s.npcEvents.nextEventSec ?? 0);
  if (s.defense) {
    out.surgeTimerSec = round3(s.defense.surgeTimerSec ?? 0);
    out.surgeWarnSec = round3(s.defense.surgeWarnSec ?? 0);
  }
  return out;
}

/** Writes the clocks back onto a (cached or freshly parsed) client-side shelter. */
export function applyShelterClock(s: ShelterState, c: ShelterClockWire): void {
  s.worldTimeSec = c.worldTimeSec;
  s.weatherTimerSec = c.weatherTimerSec;
  if (s.power) {
    if (c.nextFireSec !== undefined) s.power.nextFireSec = c.nextFireSec;
    if (c.nextLightningSec !== undefined) s.power.nextLightningSec = c.nextLightningSec;
  }
  if (s.npcEvents && c.nextEventSec !== undefined) s.npcEvents.nextEventSec = c.nextEventSec;
  if (s.defense) {
    if (c.surgeTimerSec !== undefined) s.defense.surgeTimerSec = c.surgeTimerSec;
    if (c.surgeWarnSec !== undefined) s.defense.surgeWarnSec = c.surgeWarnSec;
  }
}

export function roundFloatReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value)) {
    return Math.round(value * 1000) / 1000;
  }
  return value;
}

export function shelterStructReplacer(key: string, value: unknown): unknown {
  if (SHELTER_CLOCK_KEYS.has(key)) return undefined;
  return roundFloatReplacer(key, value);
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
