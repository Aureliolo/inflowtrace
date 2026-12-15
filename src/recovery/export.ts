import type { Decision } from './decide.ts';

const HEADER = ['txHash', 'kind', 'customerId', 'refundTo', 'sourceChain', 'asset', 'amount', 'reason', 'candidates', 'decidedBy', 'decidedAt', 'signature'];

function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Amounts stay as 7-decimal integer units. Candidates are customer ids joined by semicolons. */
export function exportDecisions(decisions: readonly Decision[]): string {
  const rows = decisions.map((d) => [
    d.txHash,
    d.kind,
    d.customerId === null ? '' : String(d.customerId),
    d.refundTo ?? '',
    String(d.sourceChain),
    d.asset,
    String(d.amount),
    d.reason,
    d.candidates.map(String).join(';'),
    d.decidedBy,
    d.decidedAt,
    d.signature,
  ]);
  return [HEADER, ...rows].map((row) => row.map(cell).join(',')).join('\n') + '\n';
}
