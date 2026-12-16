import type { Choice } from './decide.ts';
import type { Candidate } from './rank.ts';
import { SCORE } from './rank.ts';
import type { Exception, Reason } from './types.ts';

const CREDIT_AT = 60;
const LEAD_BY = 20;
/** The id was never issued, so the sender and a usual amount alone say nothing about whose it is. */
const NEVER_ISSUED: readonly Reason[] = ['HOOK_RECIPIENT_INVALID', 'UNKNOWN_MUXED_ID'];
const SENDER_ONLY: readonly (keyof typeof SCORE)[] = ['sender', 'usualAmount'];

/** The demo desk's rules in plain words, printed once. */
export const POLICY_NOTE = [
  `Score scale: recipient id exactly an issued id ${String(SCORE.exactId)}, same sender seen before ${String(SCORE.sender)}, amount equals an open invoice ${String(SCORE.invoice)}, a usual amount ${String(SCORE.usualAmount)}, memo one edit off ${String(SCORE.nearMemo)}, recipient id one edit off ${String(SCORE.nearId)}.`,
  `A stray is credited only when the top score is at least ${String(CREDIT_AT)} and leads the second by at least ${String(LEAD_BY)}. Otherwise it needs review.`,
  'A deposit to an id we never issued needs more than the sender and a usual amount, such as an open invoice or an id one edit off. Otherwise it needs review.',
  'An amount below the minimum or a deposit in the wrong asset is never credited, it is held. With no likely owner, a deposit burned on another chain is refunded to its burner. One sent from a Stellar account has no burner to refund, so it is held.',
].join('\n');

export function suggest(exception: Exception, candidates: readonly Candidate[]): Choice {
  if (exception.reason === 'AMOUNT_DUST' || exception.reason === 'WRONG_ASSET' || exception.belowMinimum) return { kind: 'hold' };
  // A Stellar transfer has no recorded arrival to refund or credit, only payout moves it.
  if (exception.reason === 'PLAIN_TREASURY_ADDRESS' && exception.deposit.sourceChain === 'stellar') return { kind: 'hold' };
  const [top, second] = candidates;
  if (!top) return { kind: 'refund' };
  const evidenced = !NEVER_ISSUED.includes(exception.reason) || top.kinds.some((k) => !SENDER_ONLY.includes(k));
  return evidenced && top.score >= CREDIT_AT && top.score - (second?.score ?? 0) >= LEAD_BY ? { kind: 'credit', customerId: top.customerId } : { kind: 'review' };
}
