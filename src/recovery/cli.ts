import { classify } from './classify.ts';
import { formatAmount } from './format.ts';
import { parseCustomers, parseDeposits } from './load.ts';
import { rankCandidates } from './rank.ts';
import type { Candidate, PastDeposit } from './rank.ts';
import type { Customer, Deposit, Exception, Treasury } from './types.ts';
import type { CliResult } from '../result.ts';

const TOP = 3;

export const candidateLine = (c: Candidate, index: number): string =>
  `  ${String(index + 1)}. ${c.label} (id ${String(c.customerId)}), score ${String(c.score)}: ${c.evidence.join(' ')}`;

export type Analysed =
  | { status: 'attributed'; deposit: Deposit; customerId: bigint; via: 'hook' | 'muxed' | 'memo' }
  | { status: 'exception'; exception: Exception; candidates: Candidate[] };

/** Classifies each deposit, and ranks owners for the exceptions using the attributed ones as history. */
export function analyse(deposits: readonly Deposit[], customers: readonly Customer[], treasury: Treasury): Analysed[] {
  const results = deposits.map((deposit) => ({ deposit, result: classify(deposit, customers, treasury) }));
  const history: PastDeposit[] = results.flatMap(({ deposit, result }) =>
    result.status === 'attributed' ? [{ sender: deposit.sender, customerId: result.customerId }] : [],
  );
  return results.map(({ deposit, result }): Analysed =>
    result.status === 'attributed'
      ? { status: 'attributed', deposit, customerId: result.customerId, via: result.via }
      : { status: 'exception', exception: result, candidates: rankCandidates(result, customers, history).slice(0, TOP) },
  );
}

export function recoverReport(depositsJson: string, customersJson: string): string {
  const { customers, treasury } = parseCustomers(customersJson);
  const lines = analyse(parseDeposits(depositsJson), customers, treasury).flatMap((a) => {
    if (a.status === 'attributed') return [];
    const { exception: r, candidates: top } = a;
    const candidates = top.length ? top.map(candidateLine) : ['  No likely owner.'];
    return [`${r.deposit.txHash}  ${formatAmount(r.deposit.amount)}  ${r.reason}: ${r.explanation}`, ...candidates];
  });
  return lines.length ? lines.join('\n') + '\n' : 'No exceptions.\n';
}

export const RECOVER_USAGE = 'inflowtrace recover <deposits.json> <customers.json>';

export function runRecover(args: string[], readFile: (path: string) => string): CliResult {
  const [depositsPath, customersPath] = args;
  if (depositsPath === undefined || customersPath === undefined) return { code: 2, out: `Usage: ${RECOVER_USAGE}` };
  try {
    return { code: 0, out: recoverReport(readFile(depositsPath), readFile(customersPath)) };
  } catch (error) {
    return { code: 2, out: `Cannot read the files: ${error instanceof Error ? error.message : String(error)}\n` };
  }
}
