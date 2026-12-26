import type { Decision } from './decide.ts';
import { BOM, chainLabel, formatUsdc } from './format.ts';

const HEADER = [
  'txHash',
  'kind',
  'customerId',
  'refundTo',
  'sourceChain',
  'asset',
  'amount',
  'reason',
  'candidates',
  'decidedBy',
  'decidedAt',
  'signature',
];

function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function exportDecisions(decisions: readonly Decision[]): string {
  const rows = decisions.map((d) => [
    d.txHash,
    d.kind,
    d.customerId === null ? '' : String(d.customerId),
    d.refundTo ?? '',
    chainLabel(d.sourceChain),
    d.asset,
    formatUsdc(d.amount),
    d.reason,
    d.candidates.map(String).join(';'),
    d.decidedBy,
    d.decidedAt,
    d.signature,
  ]);
  return BOM + [HEADER, ...rows].map((row) => row.map(cell).join(',')).join('\n') + '\n';
}
