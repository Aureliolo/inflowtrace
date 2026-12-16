import type { Approver, DeskItem } from '../demo/demo.ts';
import type { Choice, Decision, Stray } from './decide.ts';
import { big, chain, fields, list, text } from './load.ts';
import { REASONS, SETTLED_KINDS, type Reason, type SettledKind } from './types.ts';

/** One stray as recover wrote it, with what the desk suggested. */
interface Suggestion {
  readonly stray: Stray;
  readonly suggested: Choice;
}

export const json = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n';

/** The suggestions file, which recover writes and approve reads. Nothing in it is signed. */
export function suggestionsJson(items: readonly DeskItem[], customerIds: readonly bigint[]): string {
  const settled = items.flatMap((item) => (item.status === 'stray' && (item.state === 'done' || item.state === 'alert') ? [{ txHash: item.deposit.txHash, kind: item.deposit.chain?.settled?.kind ?? 'refund' }] : []));
  const strays = items.flatMap((item) =>
    item.status === 'stray' && item.state !== 'done' && item.state !== 'alert'
      ? [{
          txHash: item.deposit.txHash,
          sender: item.deposit.sender,
          sourceChain: item.deposit.sourceChain,
          asset: item.deposit.asset,
          amount: item.deposit.amount,
          reason: item.exception.reason,
          candidates: item.candidates.map((c) => c.customerId),
          suggested: item.choice,
        }]
      : [],
  );
  return json({ customerIds, strays, settled });
}

export function parseSuggestions(source: string): { customerIds: bigint[]; strays: Suggestion[]; settled: { txHash: string; kind: SettledKind }[] } {
  const file = fields(JSON.parse(source), 'The decisions file');
  const reasons = Object.keys(REASONS);
  return {
    customerIds: list(file['customerIds'], 'customerIds').map((id) => big(id, 'customer id')),
    settled: list(file['settled'] ?? [], 'settled').map((value) => {
      const s = fields(value, 'settled stray');
      const kind = SETTLED_KINDS.find((k) => k === s['kind']);
      if (kind === undefined) throw new Error('A settled stray names an unknown kind.');
      return { txHash: text(s['txHash'], 'txHash'), kind };
    }),
    strays: list(file['strays'], 'strays').map((value) => {
      const s = fields(value, 'stray');
      const reason = text(s['reason'], 'reason');
      if (!reasons.includes(reason)) throw new Error(`Unknown reason "${reason}".`);
      const suggested = fields(s['suggested'], 'suggested');
      const kind = text(suggested['kind'], 'suggested kind');
      return {
        stray: {
          txHash: text(s['txHash'], 'txHash'),
          sender: text(s['sender'], 'sender'),
          sourceChain: chain(s['sourceChain']),
          asset: text(s['asset'], 'asset'),
          amount: big(s['amount'], 'amount'),
          reason: reason as Reason,
          candidates: list(s['candidates'], 'candidates').map((id) => big(id, 'candidate')),
        },
        suggested: kind === 'credit' ? { kind, customerId: big(suggested['customerId'], 'customerId') } : { kind: kind === 'refund' || kind === 'hold' ? kind : 'review' },
      };
    }),
  };
}

const KINDS = ['credit', 'refund', 'hold', 'review'] as const;

export function parseDecision(value: unknown): Decision {
  const d = fields(value, 'approval');
  const kind = text(d['kind'], 'approval kind');
  const reason = text(d['reason'], 'approval reason');
  if (!KINDS.some((k) => k === kind)) throw new Error(`Unknown approval kind "${kind}".`);
  if (!(reason in REASONS)) throw new Error(`Unknown reason "${reason}".`);
  const refundTo = d['refundTo'];
  const customerId = d['customerId'];
  return {
    kind: kind as Decision['kind'],
    txHash: text(d['txHash'], 'txHash'),
    customerId: customerId === null ? null : big(customerId, 'customerId'),
    refundTo: refundTo === null ? null : text(refundTo, 'refundTo'),
    sourceChain: chain(d['sourceChain']),
    asset: text(d['asset'], 'asset'),
    amount: big(d['amount'], 'amount'),
    reason: reason as Reason,
    candidates: list(d['candidates'], 'candidates').map((id) => big(id, 'candidate')),
    decidedBy: text(d['decidedBy'], 'decidedBy'),
    decidedAt: text(d['decidedAt'], 'decidedAt'),
    signature: text(d['signature'], 'signature'),
  };
}

/** The newest approval for a stray. It is the one that counts, since approve adds a replacement after the one it replaces. */
export function newestApproval(approvals: readonly Decision[], txHash: string): Decision | undefined {
  return approvals.findLast((a) => a.txHash === txHash);
}

/** The approvals file that approve writes. It keeps every record, oldest first. */
export function parseApprovals(source: string): Decision[] {
  return list(fields(JSON.parse(source), 'The approvals file')['approvals'], 'approvals').map(parseDecision);
}

/** The approvers file lists names and public keys only. */
export function parseApprovers(source: string): Approver[] {
  return list(fields(JSON.parse(source), 'The approvers file')['approvers'], 'approvers').map((value) => {
    const a = fields(value, 'approver');
    return { name: text(a['name'], 'approver name'), publicKey: text(a['publicKey'], 'approver publicKey') };
  });
}
