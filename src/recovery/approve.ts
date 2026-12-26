import type { Approver, DeskItem } from '../desk/items.ts';
import { verify, type Choice, type Decision, type Stray } from './decide.ts';
import { big, chain, fields, list, parsed, text } from './load.ts';
import { REASONS, SETTLED_KINDS, type Reason, type SettledKind } from './types.ts';

interface Suggestion {
  readonly stray: Stray;
  readonly suggested: Choice;
  readonly noCctp: boolean;
}

export const noCctpRefusal = (txHash: string): string =>
  `The deposit carries no CCTP message from the chain, so the treasury holds no arrival to settle. Only payout can move this money: inflowtrace payout --deposit ${txHash} --deposits <scan.json> --amount <usdc> --to <address>`;

export const json = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n';

export function suggestionsJson(items: readonly DeskItem[], customerIds: readonly bigint[]): string {
  const settled = items.flatMap((item) =>
    item.status === 'stray' && (item.state === 'done' || item.state === 'alert')
      ? [{ txHash: item.deposit.txHash, kind: item.deposit.chain?.settled?.kind ?? 'refund' }]
      : [],
  );
  const strays = items.flatMap((item) =>
    item.status === 'stray' && item.state !== 'done' && item.state !== 'alert'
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
            ...(item.deposit.chain && !item.deposit.chain.cctp && { noCctp: true }),
            ...(item.disagreement !== undefined && { disagreement: item.disagreement }),
          },
        ]
      : [],
  );
  return json({ customerIds, strays, settled });
}

export function parseSuggestions(source: string): {
  customerIds: bigint[];
  strays: Suggestion[];
  settled: { txHash: string; kind: SettledKind }[];
} {
  const file = fields(parsed(source), 'The decisions file');
  if (!Array.isArray(file['strays']))
    throw new Error('This is not a decisions file from recover --decisions: it has no strays list.');
  const reasons = Object.keys(REASONS);
  return {
    customerIds: list(file['customerIds'], 'customerIds').map((id) => big(id, 'customer id')),
    settled: list(file['settled'] ?? [], 'settled').map((value) => {
      const s = fields(value, 'settled deposit');
      const kind = SETTLED_KINDS.find((k) => k === s['kind']);
      if (kind === undefined) throw new Error('A settled deposit names an unknown kind.');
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
        suggested:
          kind === 'credit'
            ? { kind, customerId: big(suggested['customerId'], 'customerId') }
            : { kind: kind === 'refund' || kind === 'hold' ? kind : 'review' },
        noCctp: s['noCctp'] === true,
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

export function newestApproval(approvals: readonly Decision[], txHash: string): Decision | undefined {
  return approvals.findLast((a) => a.txHash === txHash);
}

export function choiceText({ kind, customerId, refundTo }: Decision): string {
  if (kind === 'credit') return `credit to customer ${String(customerId)}`;
  return kind === 'refund' ? `a refund to ${String(refundTo)}` : kind;
}

export function standingApproval(approvals: readonly Decision[], approvers: readonly Approver[], txHash: string) {
  const listed = approvals.filter((d) => approvers.some((a) => a.publicKey === d.decidedBy));
  const decision = newestApproval(listed, txHash) ?? newestApproval(approvals, txHash);
  const latest = approvers.flatMap(
    (a) =>
      newestApproval(
        listed.filter((d) => d.decidedBy === a.publicKey),
        txHash,
      ) ?? [],
  );
  const other = decision && latest.find((d) => choiceText(d) !== choiceText(decision));
  const damaged = latest.find((d) => (d === decision || d === other) && !verify(d, d.decidedBy));
  const disagreement =
    decision && other && !damaged
      ? `The approvers disagree: ${decision.decidedBy} chose ${choiceText(decision)}, ${other.decidedBy} chose ${choiceText(other)}. The refund and credit commands refuse until they agree. One of them must approve again with --replace.`
      : undefined;
  return { decision, latest, damaged, disagreement };
}

function entries(source: string, key: string): unknown[] {
  const found = fields(parsed(source), `The ${key} file`)[key];
  if (!Array.isArray(found)) throw new Error(`This is not an ${key} file: it has no ${key} list.`);
  return found as unknown[];
}

export function parseApprovals(source: string): Decision[] {
  return entries(source, 'approvals').map(parseDecision);
}

export function parseApprovers(source: string): Approver[] {
  return entries(source, 'approvers')
    .map((value) => {
      const a = fields(value, 'approver');
      return { name: text(a['name'], 'approver name'), publicKey: text(a['publicKey'], 'approver publicKey') };
    })
    .filter((a, i, all) => all.findIndex((o) => o.publicKey === a.publicKey) === i);
}
