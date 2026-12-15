#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { classify } from './classify.ts';
import { formatAmount } from './format.ts';
import { parseCustomers, parseDeposits } from './load.ts';
import { rankCandidates } from './rank.ts';
import type { PastDeposit } from './rank.ts';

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

if (import.meta.main) {
  const [command, depositsPath, customersPath] = process.argv.slice(2);
  if (command !== 'recover' || depositsPath === undefined || customersPath === undefined) {
    console.error('Usage: inflowtrace recover <deposits.json> <customers.json>');
    process.exitCode = 2;
  } else {
    process.stdout.write(recoverReport(readFileSync(depositsPath, 'utf8'), readFileSync(customersPath, 'utf8')));
  }
}
