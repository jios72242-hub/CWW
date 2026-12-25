import {
  CORAL_STANDS_AT,
  GUARD_KINDS,
  OTTER_HEAL,
  OTTER_WOOD_KEPT,
  OTTER_WORK,
  OTTER_WORTH_SHARE,
  SHRIMP,
  shrimpWaveReach,
  type GuardKind
} from '../config/guard.ts';
import { WALL_SIDE_VECTORS, getWallSpec, isLivingWall } from '../config/walls.ts';
import type {
  BarricadeSide,
  BuildingKind,
  PlacedBuilding,
  RaftWallState,
  ShelterDefenseState,
  ShelterFishState,
  ShelterState
} from '../types.ts';
import { workSide } from './ecologyOps.ts';
import { countItemInStacks, removeItemFromStacks } from './inventory.ts';

export function isGuardKind(kind: BuildingKind): kind is GuardKind {
  return (GUARD_KINDS as readonly BuildingKind[]).includes(kind);
}

const isBuilt = (b: PlacedBuilding) => b.hp > 0 && (b.constructionSec ?? 0) <= 0;

/* ---- Otter repair station ---- */

type Piece = { hp: number; maxHp: number };

/** The plate, facility or wall a job key stands for; undefined once it is gone. */
export function repairPiece(shelter: ShelterState, key: string): Piece | undefined {
  const id = key.slice(2);
  if (key[0] === 'b') return shelter.buildings.find((b) => b.uid === id);
  if (key[0] === 'w') return shelter.walls?.find((w) => w.uid === id);
  return shelter.tiles.find((t) => `${t.gx},${t.gz}` === id);
}

/** What an otter mends next: whatever has the smallest share of its health left. */
export function nextRepairKey(shelter: ShelterState, taken: ReadonlyArray<string | null | undefined> = []): string | null {
  let best: string | null = null;
  let bestRatio = 1;
  const look = (key: () => string, p: Piece) => {
    if (p.hp <= 0 || p.maxHp - p.hp < Math.min(OTTER_HEAL, p.maxHp * OTTER_WORTH_SHARE)) return;
    const ratio = p.hp / p.maxHp;
    if (ratio >= bestRatio || taken.includes(key())) return;
    bestRatio = ratio;
    best = key();
  };
  for (const t of shelter.tiles) look(() => `t:${t.gx},${t.gz}`, t);
  for (const b of shelter.buildings) if ((b.constructionSec ?? 0) <= 0) look(() => `b:${b.uid}`, b);
  // Coral mends itself.
  for (const w of shelter.walls ?? []) if (!isLivingWall(w.kind)) look(() => `w:${w.uid}`, w);
  return best;
}

const woodToSpare = (shelter: ShelterState) => countItemInStacks(shelter.storage, 'driftwood') > OTTER_WOOD_KEPT;

export function stepOtters(shelter: ShelterState, dt: number): void {
  for (const b of shelter.buildings) {
    if (b.kind !== 'otter_repair' || !isBuilt(b)) continue;
    const { jobSec, workers } = OTTER_WORK[b.level];
    const targets = Array.from({ length: workers }, (_, i) => b.repairTargets?.[i] ?? null);
    const spent = [b.progressSec, b.pupSec ?? 0];
    for (let i = 0; i < workers; i++) {
      let key = targets[i];
      const piece = key ? repairPiece(shelter, key) : undefined;
      // Somebody else was quicker, or the thing is gone.
      if (!piece || piece.hp <= 0 || piece.hp >= piece.maxHp) key = null;
      if (!woodToSpare(shelter)) {
        if (!key) spent[i] = 0;
        targets[i] = key;
        continue;
      }
      if (!key) {
        key = nextRepairKey(shelter, targets);
        spent[i] = 0;
      }
      if (key) spent[i] += dt;
      if (key && spent[i] >= jobSec) {
        const done = repairPiece(shelter, key);
        if (done && removeItemFromStacks(shelter.storage, 'driftwood', 1)) {
          done.hp = Math.min(done.maxHp, done.hp + OTTER_HEAL);
        }
        key = null;
        spent[i] = 0;
      }
      targets[i] = key;
    }
    // The list is part of the slow snapshot: keep the old one unless a job began or ended.
    if (targets.length !== b.repairTargets?.length || targets.some((t, i) => t !== b.repairTargets![i])) {
      b.repairTargets = targets;
    }
    b.progressSec = spent[0];
    if (workers > 1) b.pupSec = spent[1];
    else delete b.pupSec;
  }
}

/* ---- Coral breakwater ---- */

/** Lets every coral wall grow. Returns the ones that have just become strong enough to stand again. */
export function growCoral(shelter: ShelterState, dt: number): RaftWallState[] {
  const back: RaftWallState[] = [];
  for (const w of shelter.walls ?? []) {
    const perMin = isLivingWall(w.kind) ? getWallSpec(w.kind, w.level).regrowPerMin : undefined;
    if (!perMin) continue;
    if (w.restSec !== undefined) {
      w.restSec -= dt;
      if (w.restSec > 0) continue;
      delete w.restSec;
    }
    if (w.hp < w.maxHp) w.hp = Math.min(w.maxHp, w.hp + (perMin / 60) * dt);
    if (w.broken && w.hp >= w.maxHp * CORAL_STANDS_AT) {
      delete w.broken;
      back.push(w);
    }
  }
  return back;
}

/* ---- Snapping shrimp ---- */

/** The side a finished shrimp looks out on; null while it cannot work. */
export function shrimpSide(shelter: ShelterState, b: PlacedBuilding): BarricadeSide | null {
  return b.kind === 'snap_cannon' && isBuilt(b) ? workSide(shelter, b.kind, b.gx, b.gz) : null;
}

/** The fish a shrimp fires at: a puffer whose fuse is burning first, otherwise the nearest. */
export function shrimpMark(
  def: Pick<ShelterDefenseState, 'fish' | 'shots'>,
  x: number,
  z: number,
  range: number
): ShelterFishState | null {
  let best: ShelterFishState | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const f of def.fish) {
    // A fish that was just thrown back cannot be pushed again yet: the shot would be wasted on it.
    if (f.hp <= 0 || (f.shove?.immuneSec ?? 0) > 0) continue;
    if (def.shots.some((s) => s.snap === 'fish' && !s.landed && s.targetUid === f.uid)) continue;
    const d = Math.hypot(f.x - x, f.z - z);
    if (d - f.collisionRadius > range) continue;
    const score = d - (f.attackKind === 'explode' && (f.chargeSec ?? 0) > 0 ? 1000 : 0);
    if (score >= bestScore) continue;
    bestScore = score;
    best = f;
  }
  return best;
}

/** Share a rogue wave loses per plate (`gx,gz`) in front of the shrimps. Two of them do not add up. */
export function shrimpWaveCuts(shelter: ShelterState): Map<string, number> {
  const cuts = new Map<string, number>();
  const has = new Set(shelter.tiles.map((t) => `${t.gx},${t.gz}`));
  for (const b of shelter.buildings) {
    const side = shrimpSide(shelter, b);
    if (!side) continue;
    const { dx, dz } = WALL_SIDE_VECTORS[side];
    const reach = shrimpWaveReach(b.level);
    for (let across = -reach; across <= reach; across++) {
      // The outer plate of this column that lies closest to the shrimp's own row.
      let hit: string | null = null;
      for (let out = 0; out <= reach && !hit; out++) {
        for (const depth of out ? [out, -out] : [0]) {
          const gx = b.gx + dx * depth + Math.abs(dz) * across;
          const gz = b.gz + dz * depth + Math.abs(dx) * across;
          if (!has.has(`${gx},${gz}`) || has.has(`${gx + dx},${gz + dz}`)) continue;
          hit = `${gx},${gz}`;
          break;
        }
      }
      if (hit) cuts.set(hit, Math.max(cuts.get(hit) ?? 0, SHRIMP[b.level].waveCut));
    }
  }
  return cuts;
}

/* ---- What the screen says ---- */

export type GuardHalt = 'no_wood' | 'nothing_broken' | 'no_water';

/** Why a finished otter station or shrimp stands still; null while it works or keeps watch. */
export function guardHalt(shelter: ShelterState, b: PlacedBuilding): GuardHalt | null {
  if (b.kind === 'snap_cannon') return shrimpSide(shelter, b) ? null : 'no_water';
  if (b.kind !== 'otter_repair') return null;
  const busy = b.repairTargets?.some(Boolean) ?? false;
  if (!woodToSpare(shelter)) return busy || nextRepairKey(shelter) ? 'no_wood' : 'nothing_broken';
  return busy ? null : 'nothing_broken';
}

export const GUARD_HALT_TEXT: Record<GuardHalt, string> = {
  no_wood: `仓库浮木只剩 ${OTTER_WOOD_KEPT} 块以内，先停手`,
  nothing_broken: '没有要修的东西，正在歇着',
  no_water: '前面没有开阔水面，未工作'
};

