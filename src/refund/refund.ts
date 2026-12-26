import { CHAINS, STELLAR_EXPLORER, USDC_ASSET, chainOfDomain, type ChainName } from '../burn/chains.ts';
import {
  choiceText,
  json,
  newestApproval,
  parseApprovals,
  parseApprovers,
  parseDecision,
} from '../recovery/approve.ts';
import { refundRefusal, verify, type Decision } from '../recovery/decide.ts';
import { fields, list, parseDeposits, text } from '../recovery/load.ts';
import { formatExact } from '../recovery/format.ts';
import { RejectedError } from '../relayer/stellar.ts';
import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import type { Attestation } from '../relayer/attestation.ts';
import { notStarted, readIfThere, type CliResult } from '../result.ts';
import type { Deposit } from '../recovery/types.ts';
import { viaDepositAddress, type Approver } from '../desk/items.ts';
import type { DepositFactory } from '../deposit/address.ts';
import { depositFactoriesOf } from '../deploy/record.ts';
import { root } from '../paths.ts';
import { plainSettleError, recordedText, type Settler } from './stellar.ts';

export const REFUND_USAGE =
  'inflowtrace refund <approvals.json> --tx <hash> --approvers <file> --deposits <file> [--record <file>] [--deployments <file>]';

export interface RefundClient extends Pick<Settler, 'settleRefund' | 'settle'> {
  attest: (burnTx: string) => Promise<Attestation>;
  received: (chain: ChainName, message: string) => Promise<boolean>;
  receive: (chain: ChainName, attestation: Attestation) => Promise<string>;
}

interface Pending {
  readonly hash: string;
  readonly expires: number;
}

export interface RefundRecord {
  readonly stray: string;
  readonly approval: Decision;
  readonly settlePending?: Pending | undefined;
  readonly settleTx?: string;
  readonly burnTx?: string;
  readonly receiveTx?: string;
}

function parseRefunds(source: string): RefundRecord[] {
  return list(fields(JSON.parse(source), 'The refund record')['refunds'], 'refunds').map((value) => {
    const r = fields(value, 'refund');
    const hash = (name: string): Record<string, string> =>
      r[name] === undefined ? {} : { [name]: text(r[name], name) };
    const pending = (name: string): Record<string, Pending> => {
      const fail = (what: string): never => {
        throw new Error(`${what} needs a numeric expires.`);
      };
      if (r[name] === undefined) return {};
      const p = fields(r[name], name);
      return {
        [name]: {
          hash: text(p['hash'], name),
          expires: Number.isFinite(p['expires']) ? Number(p['expires']) : fail(name),
        },
      };
    };
    return {
      stray: text(r['stray'], 'stray'),
      approval: parseDecision(r['approval']),
      ...pending('settlePending'),
      ...hash('settleTx'),
      ...hash('burnTx'),
      ...hash('receiveTx'),
    };
  });
}

export function refusalOf(
  decision: Decision,
  approvers: readonly Approver[],
  kind: 'refund' | 'credit' = 'refund',
): string | undefined {
  if (!approvers.some((a) => a.publicKey === decision.decidedBy))
    return `${decision.decidedBy} is not on the approvers list, so its approval does not count.`;
  if (!verify(decision, decision.decidedBy))
    return `The saved record under ${decision.decidedBy} is damaged: its signature does not match, so it is not trusted. Approve again with that key and --replace.`;
  if (decision.kind !== kind) return `This approval is for a ${decision.kind}, not a ${kind}.`;
  if (decision.asset !== USDC_ASSET) return `The asset ${decision.asset} is not the USDC the treasury holds.`;
  if (kind === 'credit') return decision.customerId === null ? 'The credit names no customer.' : undefined;
  return refundRefusal(decision.sourceChain, decision.refundTo, decision.amount);
}

export function depositRefusal(decision: Decision, deposits: readonly Deposit[]): string | undefined {
  const deposit = deposits.find((d) => d.txHash === decision.txHash);
  if (deposit === undefined)
    return `Deposit ${decision.txHash} is not in the deposits file, so there is nothing to check the approval against.`;
  const sender = decision.kind !== 'refund' || deposit.sender.toLowerCase() === (decision.refundTo ?? '').toLowerCase();
  if (!(
    sender &&
    deposit.amount === decision.amount &&
    deposit.asset === decision.asset &&
    deposit.sourceChain === decision.sourceChain
  )) {
    return 'The approval does not match the deposit: its amount, asset, source chain or refund address differs.';
  }
  return deposit.chain?.cctp === undefined
    ? 'The deposit carries no CCTP message from the chain, so the treasury holds no arrival to settle. Read it with scan.'
    : undefined;
}

interface Approved {
  readonly decision: Decision;
  readonly arrival: { readonly sourceDomain: number; readonly nonce: string };
  readonly agreed: readonly Decision[];
}

type Opened =
  { readonly kind: 'approved'; readonly approved: Approved } | { readonly kind: 'stopped'; readonly result: CliResult };

const stopped = (result: CliResult): Opened => ({ kind: 'stopped', result });

function loadApproved(
  path: string,
  values: { stray: string; approvers: string; deposits: string },
  read: (path: string) => string,
  kind: 'refund' | 'credit',
  factories: readonly Pick<DepositFactory, 'address' | 'initCodeHash'>[] = [],
): Opened {
  const approvals = parseApprovals(read(path));
  const approvers = parseApprovers(read(values.approvers));
  const listed = approvals.filter((d) => approvers.some((a) => a.publicKey === d.decidedBy));
  const decision = newestApproval(listed, values.stray) ?? newestApproval(approvals, values.stray);
  if (!decision) return stopped({ code: 1, out: `Refused: no approval for deposit ${values.stray} in ${path}.` });
  const deposits = parseDeposits(read(values.deposits));
  const deposit = deposits.find((d) => d.txHash === decision.txHash);
  const loop =
    kind === 'refund' && deposit !== undefined && viaDepositAddress(deposit, factories)
      ? 'The deposit came through a deposit address, so a refund would go back to the deposit contract and be swept again to the same customer id. Credit it to its owner or hold it.'
      : undefined;
  const latest = approvers.flatMap(
    (a) =>
      newestApproval(
        listed.filter((d) => d.decidedBy === a.publicKey),
        values.stray,
      ) ?? [],
  );
  const other = latest.find((d) => choiceText(d) !== choiceText(decision));
  const clash =
    other === undefined
      ? undefined
      : `${decision.decidedBy} chose ${choiceText(decision)}, ${other.decidedBy} chose ${choiceText(other)}. One of them must approve again with --replace.`;
  const invalid = (d: Decision): string | undefined => refusalOf(d, approvers, kind) ?? depositRefusal(d, deposits);
  const damaged = latest.find((d) => (d === decision || d === other) && !verify(d, d.decidedBy));
  const refusal = (damaged === undefined ? clash : refusalOf(damaged, approvers, kind)) ?? invalid(decision) ?? loop;
  const cctp = deposit?.chain?.cctp;
  return refusal === undefined && cctp !== undefined
    ? {
        kind: 'approved',
        approved: {
          decision,
          arrival: { sourceDomain: cctp.sourceDomain, nonce: cctp.nonce },
          agreed: latest.filter((d) => invalid(d) === undefined),
        },
      }
    : stopped({ code: 1, out: `Refused: ${refusal ?? 'the deposit has no arrival.'}` });
}

export function approverRefusal(decision: Decision, approver: string): string | undefined {
  return decision.decidedBy === approver
    ? undefined
    : `The approval was signed by ${decision.decidedBy}, but the stellar key in use is ${approver}. The treasury needs the approver itself to authorise the call, so run this with that key (STELLAR_IDENTITY).`;
}

interface Arguments {
  readonly positionals: readonly string[];
  readonly values: {
    readonly tx?: string | undefined;
    readonly approvers?: string | undefined;
    readonly deposits?: string | undefined;
  };
}

export function openApproved(
  kind: 'refund' | 'credit',
  { positionals, values }: Arguments,
  usage: string,
  read: (path: string) => string,
  live: Live,
): Opened {
  const [path] = positionals;
  if (
    path === undefined ||
    positionals.length > 1 ||
    values.tx === undefined ||
    values.approvers === undefined ||
    values.deposits === undefined
  )
    return stopped({ code: 2, out: `Usage: ${usage}` });
  const opened = loadApproved(
    path,
    { stray: values.tx, approvers: values.approvers, deposits: values.deposits },
    read,
    kind,
    kind === 'refund' ? depositFactoriesOf(live.deployments()) : [],
  );
  if (opened.kind === 'stopped') return opened;
  let approver: string;
  try {
    approver = live.preflight({ evm: kind === 'refund' });
  } catch (error) {
    return stopped(notStarted(error));
  }
  const { approved } = opened;
  const decision = approved.agreed.find((d) => d.decidedBy === approver) ?? approved.decision;
  const mismatch = approverRefusal(decision, approver);
  if (mismatch !== undefined) return stopped({ code: 1, out: `Refused: ${mismatch}` });
  return { kind: 'approved', approved: { ...approved, decision } };
}

export interface RefundIo {
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  say: (line: string) => void;
}

const DEFAULT_RECORD = 'refunds.json';
const DEMO_RECORD = root('test/fixtures/demo/refunds.json');

export function readRefunds(read: (path: string) => string, path: string): RefundRecord[] {
  const source = readIfThere(read, path);
  return source === undefined ? [] : parseRefunds(source);
}

function sourceOf(domain: Decision['sourceChain']): ChainName {
  const chain = chainOfDomain(domain);
  if (chain === undefined) throw new Error(`No chain is known for source ${String(domain)}.`);
  return chain;
}

export const alreadyReceived = (chain: ChainName, burnTx: string): CliResult => ({
  code: 0,
  out: `The refund had already been received on ${chain}.\n  Burned by the treasury on Stellar: ${burnTx} ${STELLAR_EXPLORER}${burnTx}`,
});

type Execution =
  | { readonly kind: 'refunded'; readonly record: RefundRecord }
  | { readonly kind: 'recorded'; readonly hash: string }
  | { readonly kind: 'received'; readonly result: CliResult };

async function execute(
  earlier: RefundRecord,
  { decision, arrival }: Approved,
  client: RefundClient,
  save: (record: RefundRecord) => void,
): Promise<Execution> {
  const { sourceChain } = decision;
  let record: RefundRecord = { ...earlier, approval: decision };
  const step = (next: Partial<RefundRecord>): void => {
    record = { ...record, ...next };
    save(record);
  };
  const pending = record.settlePending;
  if (record.settleTx === undefined) {
    const done = pending === undefined ? undefined : await client.settle(pending.hash, pending.expires);
    if (done === 'unknown')
      throw new Error(
        `Transaction ${pending?.hash ?? ''} was sent and its outcome is not known yet. Nothing is sent again until it is.`,
      );
    if (done === 'recorded' && pending !== undefined) return { kind: 'recorded', hash: pending.hash };
    if (done === 'success' && pending !== undefined) step({ settleTx: pending.hash });
    else {
      try {
        const sent = await client.settleRefund(arrival.sourceDomain, arrival.nonce, (hash, expires) => {
          step({ settlePending: { hash, expires } });
        });
        if (!sent.settled) return { kind: 'recorded', hash: sent.hash };
        step({ settleTx: sent.hash });
      } catch (error) {
        if (error instanceof RejectedError) {
          step({ settlePending: undefined });
        }
        throw error;
      }
    }
  }
  const { settleTx } = record;
  if (settleTx === undefined) throw new Error('The refund record has no settle transaction to attest.');
  const chain = sourceOf(sourceChain);
  const attestation = await client.attest(settleTx);
  if (await client.received(chain, attestation.message))
    return { kind: 'received', result: alreadyReceived(chain, settleTx) };
  step({ receiveTx: await client.receive(chain, attestation) });
  return { kind: 'refunded', record };
}

function refundBook(io: RefundIo, file: string, stray: string) {
  const files = [...new Set([file, DEFAULT_RECORD, DEMO_RECORD])];
  const known = new Map(files.map((name) => [name, readRefunds(io.read, name)]));
  return {
    earlier: files.flatMap((name) => known.get(name) ?? []).find((r) => r.stray === stray),
    write: (records: RefundRecord[]): void => {
      for (const name of new Set([file, DEFAULT_RECORD]))
        io.write(name, json({ refunds: [...(known.get(name) ?? []).filter((r) => r.stray !== stray), ...records] }));
    },
  };
}

function earlierRefusal(earlier: RefundRecord | undefined, decision: Decision): string | undefined {
  if (earlier === undefined) return undefined;
  if (earlier.receiveTx !== undefined)
    return `deposit ${decision.txHash} was already refunded, receive ${earlier.receiveTx}.`;
  return !verify(earlier.approval, earlier.approval.decidedBy) ||
    choiceText(earlier.approval) !== choiceText(decision) ||
    earlier.approval.amount !== decision.amount
    ? `the record holds a different approval for deposit ${decision.txHash} than the one given.`
    : undefined;
}

export async function runRefund(args: string[], io: RefundIo, live: Live): Promise<CliResult> {
  let options;
  try {
    options = parse({
      args,
      allowPositionals: true,
      options: {
        tx: { type: 'string' },
        approvers: { type: 'string' },
        deposits: { type: 'string' },
        record: { type: 'string' },
      },
    });
  } catch (error) {
    return usageError(error, REFUND_USAGE);
  }
  const state = { started: false };
  try {
    const opened = openApproved('refund', options, REFUND_USAGE, io.read, live);
    if (opened.kind === 'stopped') return opened.result;
    const { decision } = opened.approved;
    const file = options.values.record ?? DEFAULT_RECORD;
    const book = refundBook(io, file, decision.txHash);
    const refusal = earlierRefusal(book.earlier, decision);
    if (refusal !== undefined) return { code: 1, out: `Refused: ${refusal}` };
    const done = await execute(
      book.earlier ?? { stray: decision.txHash, approval: decision },
      opened.approved,
      live.refundClient(),
      (record) => {
        state.started = true;
        book.write([record]);
      },
    );
    if (done.kind === 'received') return done.result;
    if (done.kind === 'recorded') {
      book.write([]);
      return { code: 0, out: recordedText('Settle transaction', done.hash) };
    }
    return { code: 0, out: summary(done.record, file) };
  } catch (error) {
    const reason = `Refund failed: ${plainSettleError(error)}`;
    return {
      code: 1,
      out: state.started
        ? `${reason}\nRun the same command again to carry on from the last saved step.`
        : `${reason}\nNothing was sent.`,
    };
  }
}

function summary(record: RefundRecord, file: string): string {
  const { amount, refundTo, sourceChain } = record.approval;
  const chain = CHAINS[sourceOf(sourceChain)];
  return [
    `Refunded ${formatExact(amount)} USDC of deposit ${record.stray} to ${refundTo ?? ''}.`,
    `  Burned by the treasury on Stellar: ${record.settleTx ?? ''} ${STELLAR_EXPLORER}${record.settleTx ?? ''}`,
    `  Receive on the source chain: ${record.receiveTx ?? ''} ${chain.explorer}${record.receiveTx ?? ''}`,
    `Record written to ${file}.`,
  ].join('\n');
}
