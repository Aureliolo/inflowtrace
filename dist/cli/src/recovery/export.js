import { chainLabel, formatUsdc } from "./format.js";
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
function cell(value) {
    return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
export function exportDecisions(decisions) {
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
    return [HEADER, ...rows].map((row) => row.map(cell).join(',')).join('\n') + '\n';
}
