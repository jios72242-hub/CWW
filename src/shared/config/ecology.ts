import type { ItemId } from '../types.ts';

type Level = 1 | 2 | 3;

/** Facilities worked by sea animals: they stop, instead of starting over, when they cannot go on. */
export const ECOLOGY_KINDS = ['sponge_filter', 'crab_salvage', 'oyster_farm'] as const;
export type EcologyKind = (typeof ECOLOGY_KINDS)[number];

/** A purifier beside a sponge filter runs this much faster. Several sponges do not add up. */
export const SPONGE_BOOST: Readonly<Record<Level, number>> = { 1: 0.25, 2: 0.35, 3: 0.5 };

/** Crab salvage stations one raft may have. */
export const CRAB_STATION_LIMIT = 2;

/** Bins of a crab station, in the order of the labels on the model. */
export const CRAB_BINS = ['driftwood', 'polymer_scrap', 'copper_coil', 'scrap_alloy'] as const satisfies readonly ItemId[];

/** Out of 100 finds, how many land in each bin. */
export const CRAB_FINDS: Readonly<Record<Level, readonly number[]>> = {
  1: [50, 50, 0, 0],
  2: [45, 40, 15, 0],
  3: [30, 30, 15, 25]
};

/** Shells on a rack. The seventh is the black-lipped oyster under glass, which gives two pearls. */
export const OYSTER_SHELLS: Readonly<Record<Level, number>> = { 1: 3, 2: 6, 3: 7 };
