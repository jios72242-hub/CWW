import type { RaidRating } from '../types.ts';

/** Inputs the post-raid battle report is graded from. */
export interface RaidReportInput {
  outcome: 'EXTRACTED' | 'DIED' | 'TIMEOUT';
  /** True when the player bailed out with the emergency evac instead of a clean extraction. */
  emergency?: boolean;
  /** Value of the cargo that actually reached the shelter. */
  bankedValue: number;
  /** Value of the cargo left behind on the sea. */
  lostValue: number;
  piratesKilled: number;
  sharksKilled: number;
  salvageQty: number;
  bountyCount: number;
  durationSec: number;
}

export interface RaidReport {
  netValue: number;
  lostValue: number;
  score: number;
  rating: RaidRating;
  highlights: string[];
}

/** Score weights of the battle report; kept in one place so the HUD and the server agree. */
export const RAID_REPORT_SCORE = {
  perBankedValue: 1,
  perPirateKill: 60,
  perSharkKill: 120,
  perSalvagedItem: 6,
  perBounty: 80,
  cleanExtractionBonus: 100,
  perLostValue: 0.5,
  perSecond: 0.25
} as const;

const RATING_THRESHOLDS: ReadonlyArray<{ min: number; rating: RaidRating }> = [
  { min: 700, rating: 'S' },
  { min: 400, rating: 'A' },
  { min: 180, rating: 'B' },
  { min: 60, rating: 'C' },
  { min: Number.NEGATIVE_INFINITY, rating: 'D' }
];

const RATING_ORDER: readonly RaidRating[] = ['D', 'C', 'B', 'A', 'S'];

function capRating(rating: RaidRating, cap: RaidRating): RaidRating {
  return RATING_ORDER.indexOf(rating) > RATING_ORDER.indexOf(cap) ? cap : rating;
}

/**
 * Grades one finished raid: net value, score, letter grade and the highlight chips shown on
 * the battle report. Pure and deterministic so the server and the client can both call it.
 */
export function buildRaidReport(input: RaidReportInput): RaidReport {
  const banked = Math.max(0, input.bankedValue);
  const lost = Math.max(0, input.lostValue);
  const netValue = Math.round(banked - lost);
  const raw =
    banked * RAID_REPORT_SCORE.perBankedValue +
    input.piratesKilled * RAID_REPORT_SCORE.perPirateKill +
    input.sharksKilled * RAID_REPORT_SCORE.perSharkKill +
    input.salvageQty * RAID_REPORT_SCORE.perSalvagedItem +
    input.bountyCount * RAID_REPORT_SCORE.perBounty -
    lost * RAID_REPORT_SCORE.perLostValue -
    input.durationSec * RAID_REPORT_SCORE.perSecond +
    (input.outcome === 'EXTRACTED' && !input.emergency
      ? RAID_REPORT_SCORE.cleanExtractionBonus
      : 0);
  const score = Math.max(0, Math.round(raw));

  let rating: RaidRating = 'D';
  for (const t of RATING_THRESHOLDS) {
    if (score >= t.min) {
      rating = t.rating;
      break;
    }
  }
  // A raid that ended in the water, or was cut short on purpose, never earns a top grade.
  if (input.outcome !== 'EXTRACTED') rating = capRating(rating, 'C');
  if (input.emergency) rating = capRating(rating, 'B');

  const highlights: string[] = [];
  if (input.outcome === 'EXTRACTED') {
    highlights.push(input.emergency ? '紧急撤离：丢弃背包止损' : '安全撤离');
  } else if (input.outcome === 'DIED') {
    highlights.push('海上阵亡');
  } else {
    highlights.push('超时未归');
  }
  if (input.salvageQty > 0) highlights.push(`打捞 ${input.salvageQty} 件物资`);
  if (input.piratesKilled > 0) highlights.push(`击沉 ${input.piratesKilled} 艘海盗船`);
  if (input.sharksKilled > 0) highlights.push(`击退 ${input.sharksKilled} 条深海鲨鱼`);
  if (input.bountyCount > 0) highlights.push(`完成 ${input.bountyCount} 项悬赏`);
  if (netValue > 0) highlights.push(`净收益 +${netValue}`);
  else if (netValue < 0) highlights.push(`净亏损 ${netValue}`);

  return { netValue, lostValue: Math.round(lost), score, rating, highlights };
}
