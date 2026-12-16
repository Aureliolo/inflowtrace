import type { Choice } from './decide.ts';
import type { Candidate } from './rank.ts';
import { SCORE } from './rank.ts';
import type { Exception } from './types.ts';

const CREDIT_AT = 60;
const LEAD_BY = 20;

/** The demo desk's rules in plain words, printed once. */
export const POLICY_NOTE = [
  `Score scale: same sender seen before ${String(SCORE.sender)}, amount equals an open invoice ${String(SCORE.invoice)}, a usual amount ${String(SCORE.usualAmount)}, memo one edit off ${String(SCORE.nearMemo)}, recipient id one edit off ${String(SCORE.nearId)}.`,
  `A stray is credited only when the top score is at least ${String(CREDIT_AT)} and leads the second by at least ${String(LEAD_BY)}. Otherwise it needs review.`,
  'An amount below the minimum or a deposit in the wrong asset is never credited, it is held. With no likely owner the sender is refunded.',
].join('\n');

export function suggest(exception: Exception, candidates: readonly Candidate[]): Choice {
  if (exception.reason === 'AMOUNT_DUST' || exception.reason === 'WRONG_ASSET') return { kind: 'hold' };
  const [top, second] = candidates;
  if (!top) return { kind: 'refund' };
  return top.score >= CREDIT_AT && top.score - (second?.score ?? 0) >= LEAD_BY ? { kind: 'credit', customerId: top.customerId } : { kind: 'review' };
}
