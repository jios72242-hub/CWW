import type * as THREE from 'three';
import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import { OTTER_WOOD_KEPT, OTTER_WORK, SHRIMP } from '../../shared/config/guard.ts';
import { guardHalt, shrimpSide } from '../../shared/sim/guardOps.ts';
import { countItemInStacks } from '../../shared/sim/inventory.ts';
import type { BuildingKind, PlacedBuilding, ShelterDefenseShot, ShelterState } from '../../shared/types.ts';
import { bindOtterRig, syncOtterRig, type OtterState } from './otterRig.ts';
import { WALL_SIDE_YAW } from './sceneConsts.ts';
import { SHRIMP_BEATS, bindShrimpRig, syncShrimpRig, type ShrimpShot, type ShrimpState } from './shrimpRig.ts';

/**
 * Feeds the otter repair station and the snapping shrimp from the authoritative building. Nothing
 * here decides an outcome: jobs, planks and shots are read, never made up.
 */

export function bindGuardRig(kind: BuildingKind, mesh: THREE.Object3D) {
  const otter = kind === 'otter_repair' ? bindOtterRig(mesh) : undefined;
  const shrimp = kind === 'snap_cannon' ? bindShrimpRig(mesh) : undefined;
  if (!otter && !shrimp) return undefined;
  return { mesh, otter, shrimp, seconds: [0, 0], lastShot: -1 };
}
export type GuardRig = NonNullable<ReturnType<typeof bindGuardRig>>;

const base = (b: PlacedBuilding) => ({
  built: b.hp > 0 && (b.constructionSec ?? 0) <= 0,
  hp: b.hp / Math.max(1, b.maxHp)
});

/** Snapshots arrive in steps; the hammer needs a clock that runs on between them. */
function runOn(shown: number, real: number, moving: boolean, dt: number): number {
  const next = moving ? shown + dt : shown;
  return Math.abs(next - real) > 0.6 ? real : next + (real - next) * Math.min(1, dt * 3);
}

export function otterState(g: GuardRig, shelter: ShelterState, b: PlacedBuilding, dt: number): OtterState {
  const { jobSec, workers } = OTTER_WORK[b.level];
  const wood = Math.max(0, countItemInStacks(shelter.storage, 'driftwood') - OTTER_WOOD_KEPT);
  const real = [b.progressSec, b.pupSec ?? 0];
  const jobs = Array.from({ length: workers }, (_, i) => {
    // Out of planks: the job is kept, but nobody swings a hammer meanwhile.
    if (!b.repairTargets?.[i] || wood <= 0) return null;
    g.seconds[i] = runOn(g.seconds[i], real[i], true, dt);
    return g.seconds[i] / jobSec;
  });
  return { ...base(b), working: jobs.some(j => j !== null), jobs, wood };
}

/** The latest shot of this shrimp, in the building's own frame. The mark moves on with the fish until it lands. */
function latestShot(g: GuardRig, shelter: ShelterState, b: PlacedBuilding, yaw: number): ShrimpShot | null {
  let last: ShelterDefenseShot | undefined;
  for (const s of shelter.defense?.shots ?? []) {
    if (s.snap && s.fromUid === b.uid && (!last || s.id > last.id)) last = s;
  }
  if (!last || last.landed) return null;
  // Coming back to the raft in the middle of a shot: do not replay it.
  const fresh = last.id !== g.lastShot && last.ageSec < SHRIMP_BEATS.level;
  g.lastShot = last.id;
  const dx = last.toX - last.fromX;
  const dz = last.toZ - last.fromZ;
  return {
    fresh,
    x: dx * Math.cos(yaw) - dz * Math.sin(yaw),
    z: dz * Math.cos(yaw) + dx * Math.sin(yaw),
    ring: SHRIMP[b.level].ring,
    ageSec: last.ageSec
  };
}

/** Between two shots it keeps an eye on the nearest fish. */
function lookOut(shelter: ShelterState, b: PlacedBuilding, yaw: number): number {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  let best = SHRIMP[b.level].range + 3;
  let aim = 0;
  for (const f of shelter.defense?.fish ?? []) {
    const dx = f.x - b.gx * step;
    const dz = f.z - b.gz * step;
    const d = Math.hypot(dx, dz);
    if (f.hp <= 0 || d >= best) continue;
    best = d;
    aim = Math.atan2(dx, dz) - yaw;
  }
  return aim;
}

export function shrimpState(g: GuardRig, shelter: ShelterState, b: PlacedBuilding, yaw: number): ShrimpState {
  return {
    ...base(b),
    working: guardHalt(shelter, b) === null,
    shot: latestShot(g, shelter, b, yaw),
    charge: b.progressSec / SHRIMP[b.level].everySec,
    aim: lookOut(shelter, b, yaw)
  };
}

export function syncGuardRig(g: GuardRig, shelter: ShelterState, b: PlacedBuilding, dt: number): boolean {
  if (g.otter) {
    const state = otterState(g, shelter, b, dt);
    syncOtterRig(g.otter, state, dt);
    return state.working;
  }
  if (!g.shrimp) return false;
  const side = shrimpSide(shelter, b);
  // Closed in on every side it keeps looking the way it did.
  if (side) g.mesh.rotation.y = WALL_SIDE_YAW[side];
  const yaw = g.mesh.rotation.y;
  const state = shrimpState(g, shelter, b, yaw);
  syncShrimpRig(g.shrimp, state, dt);
  // The cached shadow map is redrawn when the shrimp has turned by a good piece.
  g.mesh.userData.shadowTurn = yaw + Math.round(g.shrimp.yaw / 0.5) * 10;
  return state.working;
}

/** Where a hammer met a nail in this frame, in world space; false when none did. */
export function hammerPoint(g: GuardRig, out: THREE.Vector3): boolean {
  const r = g.otter;
  if (!r || r.hit < 0) return false;
  r.workers[r.hit].nails.getWorldPosition(out);
  return true;
}
