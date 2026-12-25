import type * as THREE from 'three';
import { BUILDINGS, buildingStockCap } from '../../shared/config/buildings.ts';
import { crabBins, type EcologyHalt } from '../../shared/sim/ecologyOps.ts';
import type { BuildingKind, PlacedBuilding } from '../../shared/types.ts';
import { bindCrabRig, crabPoint, syncCrabRig, type CrabState } from './crabRig.ts';
import { clamp01 } from './ecologyRig.ts';
import { bindOysterRig, syncOysterRig, type OysterState } from './oysterRig.ts';
import { bindSpongeRig, syncSpongeRig, type SpongeState } from './spongeRig.ts';

/**
 * Feeds the sponge filter, the crab salvage station and the oyster rack from the authoritative
 * building. Nothing here decides an outcome: stock, progress and halts are read, never written.
 */

export interface EcologySignals {
  halt: EcologyHalt | null;
  /** Yaw towards the water the building works in; 0 for the sponge filter. */
  yaw: number;
  /** Progress of the best purifier beside a sponge filter, 0..1. */
  clean: number;
  /** Swell, 0 calm .. 1 storm. */
  swell: number;
}

/** Pieces at which a bin of the crab station looks heaped; the station holds ten in all. */
const HEAP = 5;
/** Trips between two souvenirs. After the second one the shelf is cleared for new ones. */
const TRIPS_PER_SOUVENIR = 4;

export function bindEcologyRig(kind: BuildingKind, mesh: THREE.Object3D) {
  const sponge = kind === 'sponge_filter' ? bindSpongeRig(mesh) : undefined;
  const crab = kind === 'crab_salvage' ? bindCrabRig(mesh) : undefined;
  const oyster = kind === 'oyster_farm' ? bindOysterRig(mesh) : undefined;
  if (!sponge && !crab && !oyster) return undefined;
  return { mesh, sponge, crab, oyster, frameOut: 0 };
}
export type EcologyRig = NonNullable<ReturnType<typeof bindEcologyRig>>;

export const souvenirsAfter = (trips: number): number => Math.floor(Math.max(0, trips) / TRIPS_PER_SOUVENIR) % 3;

function base(b: PlacedBuilding, s: EcologySignals) {
  return {
    built: b.hp > 0 && (b.constructionSec ?? 0) <= 0,
    working: s.halt === null || s.halt === 'full',
    hp: b.hp / Math.max(1, b.maxHp)
  };
}

const share = (b: PlacedBuilding) =>
  clamp01(b.progressSec / Math.max(1, BUILDINGS[b.kind].levels[b.level].productionIntervalSec ?? 1));

export function spongeState(b: PlacedBuilding, s: EcologySignals): SpongeState {
  const cap = buildingStockCap(b.kind, b.level);
  // The box counts as full only once the simulation says so.
  const sediment = b.readyQty >= cap ? 1 : Math.min(0.99, (b.readyQty + share(b)) / cap);
  return { ...base(b, s), sediment, clean: s.clean };
}

export function crabState(b: PlacedBuilding, s: EcologySignals): CrabState {
  return {
    ...base(b, s),
    progress: share(b),
    bins: crabBins(b),
    binCap: HEAP,
    capacity: buildingStockCap(b.kind, b.level),
    souvenirs: souvenirsAfter(b.crabTrips ?? 0)
  };
}

export function oysterState(b: PlacedBuilding, s: EcologySignals): OysterState {
  // The black-lipped oyster holds two pearls, so the last shell stands for two pieces of stock.
  return { ...base(b, s), ready: b.readyQty, progress: share(b), swell: s.swell };
}

export function syncEcologyRig(e: EcologyRig, b: PlacedBuilding, s: EcologySignals, dt: number): boolean {
  e.mesh.rotation.y = s.yaw;
  let busy = false;
  if (e.sponge) busy = syncSpongeRig(e.sponge, spongeState(b, s), dt);
  else if (e.oyster) busy = syncOysterRig(e.oyster, oysterState(b, s), dt);
  else if (e.crab) {
    busy = syncCrabRig(e.crab, crabState(b, s), dt);
    if (e.crab.tilt === 0 || e.crab.tilt === 1) e.frameOut = e.crab.tilt;
  }
  // The cached shadow map is redrawn when the building has turned or the crab's frame has swung.
  e.mesh.userData.shadowTurn = s.yaw + e.frameOut * 10;
  return busy;
}

/** Drops thrown up by the crab's cage in this frame, and where in the world. */
export function ecologySplash(e: EcologyRig, out: THREE.Vector3): number {
  if (!e.crab?.splash) return 0;
  const { x, z } = crabPoint(e.crab, out);
  const yaw = e.mesh.rotation.y;
  out.x = x * Math.cos(yaw) + z * Math.sin(yaw);
  out.z = z * Math.cos(yaw) - x * Math.sin(yaw);
  out.add(e.mesh.position);
  return e.crab.splash;
}
