type Level = 1 | 2 | 3;

/** The otter that repairs the raft and the shrimp that clears the water around it. */
export const GUARD_KINDS = ['otter_repair', 'snap_cannon'] as const;
export type GuardKind = (typeof GUARD_KINDS)[number];

/** Stations one raft may have. */
export const OTTER_LIMIT = 1;
export const SHRIMP_LIMIT = 2;

/** One job costs one driftwood and gives this much health back to one plate, facility or wall. */
export const OTTER_HEAL = 60;
/** The last planks in the store belong to the crew: no job starts or ends while only these are left. */
export const OTTER_WOOD_KEPT = 10;
/** Scratches wait: a job starts once this share of the health, or a whole job's worth, is missing. */
export const OTTER_WORTH_SHARE = 0.25;
export const OTTER_WORK: Readonly<Record<Level, { jobSec: number; workers: number }>> = {
  1: { jobSec: 20, workers: 1 },
  2: { jobSec: 14, workers: 1 },
  // The pup has its own trestle.
  3: { jobSec: 14, workers: 2 }
};

/** A coral wall grows again this long after the last blow. */
export const CORAL_REST_SEC = 8;
/** Eaten down to the frame, it takes blows again from this share of its health on. */
export const CORAL_STANDS_AT = 0.3;

export interface ShrimpSpec {
  everySec: number;
  /** From the shrimp to the skin of the fish, metres. */
  range: number;
  /** Everything this close to the mark is pushed as well, metres. */
  ring: number;
  /** How far a fish of `SHRIMP_PUSH_REF_RADIUS` or less is thrown back, metres. */
  push: number;
  damage: number;
  /** Share a rogue wave loses on the outer plates in front. */
  waveCut: number;
}
export const SHRIMP: Readonly<Record<Level, ShrimpSpec>> = {
  1: { everySec: 8, range: 9, ring: 2.6, push: 2.4, damage: 6, waveCut: 0.3 },
  2: { everySec: 7, range: 10.5, ring: 3, push: 3.4, damage: 9, waveCut: 0.45 },
  3: { everySec: 5, range: 12, ring: 3.4, push: 4.2, damage: 12, waveCut: 0.6 }
};
/** Bigger bodies give way less. */
export const SHRIMP_PUSH_REF_RADIUS = 1;
/** From taking aim to the ring under the fish: swing level, cock, snap, and the jet's way there. */
export const SHRIMP_FLIGHT_SEC = 1.06;
/** Plates a shrimp shelters from rogue waves: the one it stands on and this many on either side. */
export const shrimpWaveReach = (level: Level): number => level;
