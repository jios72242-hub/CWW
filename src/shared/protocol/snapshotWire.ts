import type { SeaPoiState, WorldLootNode } from '../types.ts';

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
