import type { Choice } from './decide.ts';
import type { Candidate } from './rank.ts';
import { SCORE } from './rank.ts';
import { STEADY_FROM } from './steady.ts';
import type { Exception, Reason } from './types.ts';

export const CREDIT_AT = 60;
const LEAD_BY = 20;
const NAMES_NOBODY: readonly Reason[] = [
  'HOOK_RECIPIENT_INVALID',
  'UNKNOWN_MUXED_ID',
  'UNKNOWN_MEMO',
  'MEMO_WRONG_TYPE',
];
const SENDER_ONLY: readonly (keyof typeof SCORE)[] = ['sender', 'steadySender', 'usualAmount'];

export const POLICY_NOTE = [
  `Score scale: recipient id exactly an issued id ${String(SCORE.exactId)}, same sender seen before ${String(SCORE.sender)} (${String(SCORE.steadySender)} after ${String(STEADY_FROM)} or more deposits, all for one customer), amount equals an open invoice ${String(SCORE.invoice)}, a usual amount ${String(SCORE.usualAmount)}, memo one edit off ${String(SCORE.nearMemo)}, recipient id one edit off ${String(SCORE.nearId)}.`,
  `An unmatched deposit is credited only when the top score is at least ${String(CREDIT_AT)} and leads the second by at least ${String(LEAD_BY)}. Otherwise it needs review.`,
  'A deposit with an id or memo we cannot read as one we issued needs more than the sender and a usual amount, such as an open invoice or an id one edit off. Otherwise it needs review.',
  'An amount below the minimum or a deposit in the wrong asset is never credited, it is held. With no likely owner, a deposit burned on another chain is refunded to its burner. One sent from a Stellar account has no burner to refund, so it is held.',
].join('\n');

export function suggest(exception: Exception, candidates: readonly Candidate[]): Choice {
  if (exception.reason === 'AMOUNT_DUST' || exception.reason === 'WRONG_ASSET' || exception.belowMinimum)
    return { kind: 'hold' };
  if (exception.reason === 'PLAIN_TREASURY_ADDRESS' && exception.deposit.sourceChain === 'stellar')
    return { kind: 'hold' };
  const [top, second] = candidates;
  if (!top) return { kind: exception.deposit.sourceChain === 'stellar' ? 'hold' : 'refund' };
  const evidenced = !NAMES_NOBODY.includes(exception.reason) || top.kinds.some((k) => !SENDER_ONLY.includes(k));
  return evidenced && top.score >= CREDIT_AT && top.score - (second?.score ?? 0) >= LEAD_BY
    ? { kind: 'credit', customerId: top.customerId }
    : { kind: 'review' };
}
