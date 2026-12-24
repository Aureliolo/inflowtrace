import { big, chain, fields, list, text } from "./load.js";
import { REASONS, SETTLED_KINDS } from "./types.js";
export const json = (value) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n';
export function suggestionsJson(items, customerIds) {
    const settled = items.flatMap((item) => item.status === 'stray' && (item.state === 'done' || item.state === 'alert')
        ? [{ txHash: item.deposit.txHash, kind: item.deposit.chain?.settled?.kind ?? 'refund' }]
        : []);
    const strays = items.flatMap((item) => item.status === 'stray' && item.state !== 'done' && item.state !== 'alert'
        ? [
            {
                txHash: item.deposit.txHash,
                sender: item.deposit.sender,
                sourceChain: item.deposit.sourceChain,
                asset: item.deposit.asset,
                amount: item.deposit.amount,
                reason: item.exception.reason,
                candidates: item.candidates.map((c) => c.customerId),
                suggested: item.choice,
            },
        ]
        : []);
    return json({ customerIds, strays, settled });
}
export function parseSuggestions(source) {
    const file = fields(JSON.parse(source), 'The decisions file');
    const reasons = Object.keys(REASONS);
    return {
        customerIds: list(file['customerIds'], 'customerIds').map((id) => big(id, 'customer id')),
        settled: list(file['settled'] ?? [], 'settled').map((value) => {
            const s = fields(value, 'settled deposit');
            const kind = SETTLED_KINDS.find((k) => k === s['kind']);
            if (kind === undefined)
                throw new Error('A settled deposit names an unknown kind.');
            return { txHash: text(s['txHash'], 'txHash'), kind };
        }),
        strays: list(file['strays'], 'strays').map((value) => {
            const s = fields(value, 'stray');
            const reason = text(s['reason'], 'reason');
            if (!reasons.includes(reason))
                throw new Error(`Unknown reason "${reason}".`);
            const suggested = fields(s['suggested'], 'suggested');
            const kind = text(suggested['kind'], 'suggested kind');
            return {
                stray: {
                    txHash: text(s['txHash'], 'txHash'),
                    sender: text(s['sender'], 'sender'),
                    sourceChain: chain(s['sourceChain']),
                    asset: text(s['asset'], 'asset'),
                    amount: big(s['amount'], 'amount'),
                    reason: reason,
                    candidates: list(s['candidates'], 'candidates').map((id) => big(id, 'candidate')),
                },
                suggested: kind === 'credit'
                    ? { kind, customerId: big(suggested['customerId'], 'customerId') }
                    : { kind: kind === 'refund' || kind === 'hold' ? kind : 'review' },
            };
        }),
    };
}
const KINDS = ['credit', 'refund', 'hold', 'review'];
export function parseDecision(value) {
    const d = fields(value, 'approval');
    const kind = text(d['kind'], 'approval kind');
    const reason = text(d['reason'], 'approval reason');
    if (!KINDS.some((k) => k === kind))
        throw new Error(`Unknown approval kind "${kind}".`);
    if (!(reason in REASONS))
        throw new Error(`Unknown reason "${reason}".`);
    const refundTo = d['refundTo'];
    const customerId = d['customerId'];
    return {
        kind: kind,
        txHash: text(d['txHash'], 'txHash'),
        customerId: customerId === null ? null : big(customerId, 'customerId'),
        refundTo: refundTo === null ? null : text(refundTo, 'refundTo'),
        sourceChain: chain(d['sourceChain']),
        asset: text(d['asset'], 'asset'),
        amount: big(d['amount'], 'amount'),
        reason: reason,
        candidates: list(d['candidates'], 'candidates').map((id) => big(id, 'candidate')),
        decidedBy: text(d['decidedBy'], 'decidedBy'),
        decidedAt: text(d['decidedAt'], 'decidedAt'),
        signature: text(d['signature'], 'signature'),
    };
}
export function newestApproval(approvals, txHash) {
    return approvals.findLast((a) => a.txHash === txHash);
}
export function parseApprovals(source) {
    return list(fields(JSON.parse(source), 'The approvals file')['approvals'], 'approvals').map(parseDecision);
}
export function parseApprovers(source) {
    return list(fields(JSON.parse(source), 'The approvers file')['approvers'], 'approvers').map((value) => {
        const a = fields(value, 'approver');
        return { name: text(a['name'], 'approver name'), publicKey: text(a['publicKey'], 'approver publicKey') };
    });
}
