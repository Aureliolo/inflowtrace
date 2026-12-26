import { Keypair } from '@stellar/stellar-sdk/base';
import { FileBusyError, type withFileLock } from '../atomic-write.ts';
import { parse, usageError } from '../live/args.ts';
import { readIfThere, type CliResult } from '../result.ts';
import {
  choiceText,
  json,
  newestApproval,
  noCctpRefusal,
  parseApprovals,
  parseApprovers,
  parseSuggestions,
  standingApproval,
} from './approve.ts';
import { propose, sign, DecisionRefused, type Choice, type Decision } from './decide.ts';
import { formatExact } from './format.ts';
import { named, readAs } from './load.ts';
import { SETTLED_DONE } from './types.ts';

export const APPROVE_USAGE =
  'inflowtrace approve <decisions.json> --tx <hash> [--decision credit:<id>|refund|hold] --approvers <file> [--out <file>] [--replace]';

function chosen(option: string | undefined, suggested: Choice): Choice {
  if (option === undefined) {
    if (suggested.kind === 'review')
      throw new Error(
        'The desk suggests no decision for this unmatched deposit. Pass --decision credit:<id>, refund or hold.',
      );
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
  lock?: typeof withFileLock;
}

const DEFAULT_OUT = 'approvals.json';

export function runApprove(args: string[], io: ApproveIo): CliResult {
  try {
    const { values, positionals } = parse({
      args,
      allowPositionals: true,
      options: {
        tx: { type: 'string' },
        decision: { type: 'string' },
        approvers: { type: 'string' },
        out: { type: 'string' },
        replace: { type: 'boolean' },
      },
    });
    const [path] = positionals;
    if (path === undefined || positionals.length > 1 || values.tx === undefined || values.approvers === undefined)
      return { code: 2, out: `Usage: ${APPROVE_USAGE}` };
    const secret = io.env['STELLAR_APPROVER_SECRET'];
    if (!secret) return { code: 2, out: "Set STELLAR_APPROVER_SECRET to the approver's Stellar secret key." };
    let signer: Keypair;
    try {
      signer = Keypair.fromSecret(secret);
    } catch {
      return { code: 2, out: 'STELLAR_APPROVER_SECRET is not a valid Stellar secret key.' };
    }
    const approver = signer.publicKey();
    const approvers = readAs(io.read, values.approvers, parseApprovers);
    if (!approvers.some((a) => a.publicKey === approver)) {
      return { code: 1, out: `${approver} is not on the approvers list, so its approval would not count.` };
    }
    const { customerIds, strays, settled } = readAs(io.read, path, parseSuggestions);
    const done = settled.find((s) => s.txHash === values.tx);
    if (done)
      return {
        code: 1,
        out: `Deposit ${values.tx} is already ${SETTLED_DONE[done.kind]}, so there is nothing to approve.`,
      };
    const found = strays.find((s) => s.stray.txHash === values.tx);
    if (!found) return { code: 1, out: `No unmatched deposit with hash ${values.tx} in ${path}.` };
    const choice = chosen(values.decision, found.suggested);
    if (found.noCctp && (choice.kind === 'credit' || choice.kind === 'refund'))
      return { code: 1, out: noCctpRefusal(values.tx) };
    const decision = sign(propose(found.stray, choice, customerIds), {
      decidedBy: approver,
      decidedAt: io.now(),
      signer,
    });
    const out = values.out ?? DEFAULT_OUT;
    const record = (): CliResult => {
      const source = readIfThere(io.read, out);
      const earlier = source === undefined ? [] : named(out, () => parseApprovals(source));
      const own = earlier.filter((d) => d.decidedBy === approver);
      const replaced = newestApproval(own, decision.txHash);
      if (replaced && values.replace !== true) {
        return {
          code: 1,
          out: `${decision.txHash} already has an approval in ${out}: ${replaced.kind} by ${replaced.decidedBy} at ${replaced.decidedAt}. Pass --replace to add a new one. The earlier record stays in the file.`,
        };
      }
      const all = [...earlier, decision];
      io.write(out, json({ approvals: all }));
      const note = replaced
        ? `\nReplaced the approval of ${replaced.kind} by ${replaced.decidedBy} at ${replaced.decidedAt}. It stays in the file, and the desk shows the newer record.`
        : '';
      const others = approvers
        .flatMap((a) => {
          const theirs = earlier.filter((d) => d.decidedBy === a.publicKey && a.publicKey !== approver);
          return newestApproval(theirs, decision.txHash) ?? [];
        })
        .map((d) => `\n${d.decidedBy} also has an approval for this deposit: ${choiceText(d)}.`)
        .join('');
      const { disagreement } = standingApproval(all, approvers, decision.txHash);
      const next = disagreement === undefined ? nextStep(decision, out, values.approvers ?? '') : `\n${disagreement}`;
      return {
        code: 0,
        out: `Approved ${decision.kind} for ${decision.txHash} as ${approver}, who is on the approvers list.\nSigned: ${formatExact(decision.amount)} ${decision.asset}, ${target(decision)}.\nRecord written to ${out}.${note}${others}${next}`,
      };
    };
    return io.lock ? io.lock(out, record) : record();
  } catch (error) {
    return error instanceof DecisionRefused || error instanceof FileBusyError
      ? { code: 1, out: error.message }
      : usageError(error, APPROVE_USAGE);
  }
}

function nextStep({ kind, txHash }: Decision, out: string, approvers: string): string {
  if (kind !== 'credit' && kind !== 'refund') return '';
  return `\nNext: inflowtrace ${kind} ${out} --tx ${txHash} --approvers ${approvers} --deposits <scan.json>`;
}

function target(d: Decision): string {
  if (d.kind === 'credit') return `credit to customer ${String(d.customerId)}`;
  if (d.kind === 'refund') return `refund to ${String(d.refundTo)}`;
  return 'held, nothing is paid';
}
