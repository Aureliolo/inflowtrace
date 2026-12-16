import { Keypair } from '@stellar/stellar-sdk/base';
import type { Approver, DeskItem } from '../demo/demo.ts';
import { parse, usageError } from '../live/args.ts';
import type { CliResult } from '../result.ts';
import { propose, sign, DecisionRefused, type Choice, type Decision, type Stray } from './decide.ts';
import { formatAmount } from './format.ts';
import { big, chain, fields, list, text } from './load.ts';
import { REASONS, SETTLED_DONE, SETTLED_KINDS, type Reason, type SettledKind } from './types.ts';

export const APPROVE_USAGE = 'inflowtrace approve <decisions.json> --stray <hash> [--decision credit:<id>|refund|hold] --approvers <file> [--out <file>] [--replace]';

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

function parseSuggestions(source: string): { customerIds: bigint[]; strays: Suggestion[]; settled: { txHash: string; kind: SettledKind }[] } {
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

function chosen(option: string | undefined, suggested: Choice): Choice {
  if (option === undefined) {
    if (suggested.kind === 'review') throw new Error('The desk suggests no decision for this stray. Pass --decision credit:<id>, refund or hold.');
    return suggested;
  }
  const credit = /^credit:([0-9]+)$/.exec(option);
  if (credit) return { kind: 'credit', customerId: BigInt(credit[1] ?? '') };
  if (option === 'refund' || option === 'hold') return { kind: option };
  throw new Error('--decision must be credit:<id>, refund or hold.');
}

export interface ApproveIo {
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  env: Record<string, string | undefined>;
  now: () => Date;
}

const DEFAULT_OUT = 'approvals.json';

/** A named approver signs one decision with their own key. The key stays in memory. */
export function runApprove(args: string[], io: ApproveIo): CliResult {
  try {
    const { values, positionals } = parse({
      args,
      allowPositionals: true,
      options: { stray: { type: 'string' }, decision: { type: 'string' }, approvers: { type: 'string' }, out: { type: 'string' }, replace: { type: 'boolean' } },
    });
    const [path] = positionals;
    if (path === undefined || positionals.length > 1 || values.stray === undefined || values.approvers === undefined) return { code: 2, out: `Usage: ${APPROVE_USAGE}` };
    const secret = io.env['STELLAR_APPROVER_SECRET'];
    if (!secret) return { code: 2, out: 'Set STELLAR_APPROVER_SECRET to the approver\'s Stellar secret key.' };
    let signer: Keypair;
    try {
      signer = Keypair.fromSecret(secret);
    } catch {
      return { code: 2, out: 'STELLAR_APPROVER_SECRET is not a valid Stellar secret key.' };
    }
    const approver = signer.publicKey();
    if (!parseApprovers(io.read(values.approvers)).some((a) => a.publicKey === approver)) {
      return { code: 1, out: `${approver} is not on the approvers list, so its approval would not count.` };
    }
    const { customerIds, strays, settled } = parseSuggestions(io.read(path));
    const done = settled.find((s) => s.txHash === values.stray);
    if (done) return { code: 1, out: `Stray ${values.stray} is already ${SETTLED_DONE[done.kind]}, so there is nothing to approve.` };
    const found = strays.find((s) => s.stray.txHash === values.stray);
    if (!found) return { code: 1, out: `No stray with hash ${values.stray} in ${path}.` };
    const decision = sign(propose(found.stray, chosen(values.decision, found.suggested), customerIds), { decidedBy: approver, decidedAt: io.now(), signer });
    const out = values.out ?? DEFAULT_OUT;
    const earlier = existing(io.read, out);
    const replaced = earlier.filter((d) => d.txHash === decision.txHash).at(-1);
    if (replaced && values.replace !== true) {
      return { code: 1, out: `${decision.txHash} already has an approval in ${out}: ${replaced.kind} by ${replaced.decidedBy} at ${replaced.decidedAt}. Pass --replace to add a new one. The earlier record stays in the file.` };
    }
    io.write(out, json({ approvals: [...earlier, decision] }));
    const note = replaced ? `\nReplaced the approval of ${replaced.kind} by ${replaced.decidedBy} at ${replaced.decidedAt}. It stays in the file, and the desk shows the newer record.` : '';
    return { code: 0, out: `Approved ${decision.kind} for ${decision.txHash} as ${approver}, who is on the approvers list.\nSigned: ${formatAmount(decision.amount)} ${decision.asset}, ${target(decision)}.\nRecord written to ${out}.${note}` };
  } catch (error) {
    return error instanceof DecisionRefused ? { code: 1, out: error.message } : usageError(error, APPROVE_USAGE);
  }
}

function target(d: Decision): string {
  if (d.kind === 'credit') return `credit to customer ${String(d.customerId)}`;
  if (d.kind === 'refund') return `refund to ${String(d.refundTo)}`;
  return 'held, nothing is paid';
}

function existing(read: (path: string) => string, path: string): Decision[] {
  let source: string;
  try {
    source = read(path);
  } catch {
    return [];
  }
  return parseApprovals(source);
}
