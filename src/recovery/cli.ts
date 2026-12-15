import { classify } from './classify.ts';
import { formatAmount } from './format.ts';
import { parseCustomers, parseDeposits } from './load.ts';
import { rankCandidates } from './rank.ts';
import type { PastDeposit } from './rank.ts';
import type { CliResult } from '../result.ts';

const TOP = 3;

export function recoverReport(depositsJson: string, customersJson: string): string {
  const { customers, treasury } = parseCustomers(customersJson);
  const results = parseDeposits(depositsJson).map((d) => ({ sender: d.sender, result: classify(d, customers, treasury) }));
  const history: PastDeposit[] = results.flatMap(({ sender, result }) =>
    result.status === 'attributed' ? [{ sender, customerId: result.customerId }] : [],
  );
  const lines = results.flatMap(({ result: r }) => {
    if (r.status === 'attributed') return [];
    const top = rankCandidates(r, customers, history).slice(0, TOP);
    const candidates = top.length
      ? top.map((c, i) => `  ${String(i + 1)}. ${c.label} (id ${String(c.customerId)}), score ${String(c.score)}: ${c.evidence.join(' ')}`)
      : ['  No likely owner.'];
    return [`${r.deposit.txHash}  ${formatAmount(r.deposit.amount)}  ${r.reason}: ${r.explanation}`, ...candidates];
  });
  return lines.length ? lines.join('\n') + '\n' : 'No exceptions.\n';
}

export const RECOVER_USAGE = 'inflowtrace recover <deposits.json> <customers.json>';

export function runRecover(args: string[], readFile: (path: string) => string): CliResult {
  const [depositsPath, customersPath] = args;
  if (depositsPath === undefined || customersPath === undefined) return { code: 2, out: `usage: ${RECOVER_USAGE}` };
  try {
    return { code: 0, out: recoverReport(readFile(depositsPath), readFile(customersPath)) };
  } catch (error) {
    return { code: 2, out: `cannot read the files: ${error instanceof Error ? error.message : String(error)}\n` };
  }
}
