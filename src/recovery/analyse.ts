import { classify } from './classify.ts';
import { rankCandidates } from './rank.ts';
import type { Candidate, PastDeposit } from './rank.ts';
import type { Customer, Deposit, Exception, Treasury } from './types.ts';

const TOP = 3;

export const candidateLine = (c: Candidate, index: number): string =>
  `  ${String(index + 1)}. ${c.label} (id ${String(c.customerId)}), score ${String(c.score)}: ${c.evidence.join(' ')}`;

export type Analysed =
  | { status: 'attributed'; deposit: Deposit; customerId: bigint; via: 'hook' | 'muxed' | 'memo' }
  | { status: 'own'; deposit: Deposit }
  | { status: 'exception'; exception: Exception; candidates: Candidate[] };

/** Classifies each deposit, and ranks owners for the exceptions using the attributed ones as history. A deposit the treasury settled on chain is never its own transfer. */
export function analyse(deposits: readonly Deposit[], customers: readonly Customer[], treasury: Treasury): Analysed[] {
  const own = new Set(treasury.ownAccounts);
  const results = deposits.map((deposit) => ({ deposit, result: own.has(deposit.sender) && !deposit.chain?.settled ? ({ status: 'own' } as const) : classify(deposit, customers, treasury) }));
  const history: PastDeposit[] = results.flatMap(({ deposit, result }) =>
    result.status === 'attributed' ? [{ sender: deposit.sender, customerId: result.customerId }] : [],
  );
  return results.map(({ deposit, result }): Analysed =>
    result.status === 'own'
      ? { status: 'own', deposit }
      : result.status === 'attributed'
        ? { status: 'attributed', deposit, customerId: result.customerId, via: result.via }
        : { status: 'exception', exception: result, candidates: rankCandidates(result, customers, history).slice(0, TOP) },
  );
}
