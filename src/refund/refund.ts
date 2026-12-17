import { CHAINS, STELLAR_EXPLORER, USDC_ASSET, chainOfDomain, type ChainName } from '../burn/chains.ts';
import { json, newestApproval, parseApprovals, parseApprovers, parseDecision } from '../recovery/approve.ts';
import { refundRefusal, verify, type Decision } from '../recovery/decide.ts';
import { fields, list, parseDeposits, text } from '../recovery/load.ts';
import { formatAmount } from '../recovery/format.ts';
import { RejectedError } from '../relayer/stellar.ts';
import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import type { Attestation } from '../relayer/attestation.ts';
import { notStarted, type CliResult } from '../result.ts';
import type { Deposit } from '../recovery/types.ts';
import { viaDepositAddress, type Approver } from '../demo/demo.ts';
import type { DepositFactory } from '../deposit/address.ts';
import { depositFactoriesOf } from '../deploy/record.ts';
import { plainSettleError, type Settler } from './stellar.ts';

export const REFUND_USAGE = 'inflowtrace refund <approvals.json> --stray <hash> --approvers <file> --deposits <file> [--record <file>] [--deployments <file>]';

/** Everything a refund reaches outside the process for. */
export interface RefundClient extends Pick<Settler, 'settleRefund' | 'settle'> {
  /** Waits for Circle to attest the Stellar burn. */
  attest: (burnTx: string) => Promise<Attestation>;
  /** Completes the burn on the EVM chain and returns the receive hash. */
  receive: (chain: ChainName, attestation: Attestation) => Promise<string>;
}

/** A transaction signed and possibly sent, with the unix time after which it can no longer land. */
interface Pending {
  readonly hash: string;
  readonly expires: number;
}

/** What a refund has done so far. A record without a receive hash is a refund still under way. */
export interface RefundRecord {
  readonly stray: string;
  readonly approval: Decision;
  /** Signed and possibly sent, outcome not yet seen. */
  readonly settlePending?: Pending;
  /** The treasury's settle_refund, which holds the burn. */
  readonly settleTx?: string;
  /** Hashes of a refund made before the treasury burned by itself: a withdraw to the admin, then the admin's burn. */
  readonly withdrawTx?: string;
  readonly burnTx?: string;
  readonly receiveTx?: string;
}

function parseRefunds(source: string): RefundRecord[] {
  return list(fields(JSON.parse(source), 'The refund record')['refunds'], 'refunds').map((value) => {
    const r = fields(value, 'refund');
    const hash = (name: string): Record<string, string> => (r[name] === undefined ? {} : { [name]: text(r[name], name) });
    const pending = (name: string): Record<string, Pending> => {
      const fail = (what: string): never => { throw new Error(`${what} needs a numeric expires.`); };
      if (r[name] === undefined) return {};
      const p = fields(r[name], name);
      return { [name]: { hash: text(p['hash'], name), expires: Number.isFinite(p['expires']) ? Number(p['expires']) : fail(name) } };
    };
    return { stray: text(r['stray'], 'stray'), approval: parseDecision(r['approval']), ...pending('settlePending'), ...hash('settleTx'), ...hash('withdrawTx'), ...hash('burnTx'), ...hash('receiveTx') };
  });
}

/** Why this approval may not run as a `kind`, or undefined when it is one signed by a listed approver. */
export function refusalOf(decision: Decision, approvers: readonly Approver[], kind: 'refund' | 'credit' = 'refund'): string | undefined {
  if (!approvers.some((a) => a.publicKey === decision.decidedBy)) return `${decision.decidedBy} is not on the approvers list, so its approval does not count.`;
  if (!verify(decision, decision.decidedBy)) return 'The signature does not match the approval, so it is not trusted.';
  if (decision.kind !== kind) return `This approval is for a ${decision.kind}, not a ${kind}.`;
  if (decision.asset !== USDC_ASSET) return `The asset ${decision.asset} is not the USDC the treasury holds.`;
  if (kind === 'credit') return decision.customerId === null ? 'The credit names no customer.' : undefined;
  return refundRefusal(decision.sourceChain, decision.refundTo, decision.amount);
}

/** Why the approval does not describe the deposit it settles, or undefined when it does. The deposit must also name the CCTP arrival the treasury holds. */
export function depositRefusal(decision: Decision, deposits: readonly Deposit[]): string | undefined {
  const deposit = deposits.find((d) => d.txHash === decision.txHash);
  if (deposit === undefined) return `Stray ${decision.txHash} is not in the deposits file, so there is nothing to check the approval against.`;
  const sender = decision.kind !== 'refund' || deposit.sender.toLowerCase() === (decision.refundTo ?? '').toLowerCase();
  if (!(sender && deposit.amount === decision.amount && deposit.asset === decision.asset && deposit.sourceChain === decision.sourceChain)) {
    return 'The approval does not match the deposit: its amount, asset, source chain or refund address differs.';
  }
  return deposit.chain?.cctp === undefined ? 'The deposit carries no CCTP message from the chain, so the treasury holds no arrival to settle. Read it with scan.' : undefined;
}

/** What a settling command works on: a signed approval, the deposit it describes and the arrival that deposit names on chain. */
export interface Approved {
  readonly decision: Decision;
  readonly arrival: { readonly sourceDomain: number; readonly nonce: string };
}

/** Reads and checks the approval of one stray. A refusal comes back as the result to print. */
export function loadApproved(path: string, values: { stray: string; approvers: string; deposits: string }, read: (path: string) => string, kind: 'refund' | 'credit', factories: readonly Pick<DepositFactory, 'address' | 'initCodeHash'>[] = []): Approved | CliResult {
  const decision = newestApproval(parseApprovals(read(path)), values.stray);
  if (!decision) return { code: 1, out: `Refused: no approval for stray ${values.stray} in ${path}.` };
  const deposits = parseDeposits(read(values.deposits));
  const deposit = deposits.find((d) => d.txHash === decision.txHash);
  const loop = kind === 'refund' && deposit !== undefined && viaDepositAddress(deposit, factories) ? 'The deposit came through a deposit address, so a refund would go back to the deposit contract and be swept again to the same customer id. Credit it to its owner or hold it.' : undefined;
  const refusal = refusalOf(decision, parseApprovers(read(values.approvers)), kind) ?? depositRefusal(decision, deposits) ?? loop;
  const cctp = deposit?.chain?.cctp;
  return refusal === undefined && cctp !== undefined ? { decision, arrival: { sourceDomain: cctp.sourceDomain, nonce: cctp.nonce } } : { code: 1, out: `Refused: ${refusal ?? 'the deposit has no arrival.'}` };
}

/** Why this machine's stellar key cannot carry the approval out, or undefined when it is the approver's own. */
export function approverRefusal(decision: Decision, approver: string): string | undefined {
  return decision.decidedBy === approver ? undefined : `The approval was signed by ${decision.decidedBy}, but the stellar key in use is ${approver}. The treasury needs the approver itself to authorise the call, so run this with that key (STELLAR_IDENTITY).`;
}

export interface RefundIo {
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  say: (line: string) => void;
}

const DEFAULT_RECORD = 'refunds.json';
/** The record of the refund already run for the demo. */
const DEMO_RECORD = 'test/fixtures/demo/refunds.json';

/** The refunds in a record file, or none when the file does not exist yet. */
export function readRefunds(read: (path: string) => string, path: string): RefundRecord[] {
  try {
    return parseRefunds(read(path));
  } catch (error) {
    const code = (error as { code?: unknown; cause?: { code?: unknown } });
    if (code.code === 'ENOENT' || code.cause?.code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * Has the treasury burn the stray, then attests and receives, saving the record after every step.
 * The settle transaction is recorded as pending before it is sent. A rerun looks that hash up and never sends a second one while it is unknown.
 */
async function execute(earlier: RefundRecord, { decision, arrival }: Approved, client: RefundClient, save: (record: RefundRecord) => void): Promise<RefundRecord> {
  const { sourceChain } = decision;
  let record: RefundRecord = { ...earlier, approval: decision };
  const step = (next: Partial<RefundRecord>): void => {
    record = { ...record, ...next };
    save(record);
  };
  const pending = record.settlePending;
  const settledTx = (): string | undefined => record.settleTx;
  if (record.settleTx === undefined) {
    // A send Stellar rejected never lands, so its pending mark is dropped and a rerun sends that step again.
    const done = pending === undefined ? undefined : await client.settle(pending.hash, pending.expires);
    if (done === 'unknown') throw new Error(`Transaction ${pending?.hash ?? ''} was sent and its outcome is not known yet. Nothing is sent again until it is.`);
    if (done === 'success' && pending !== undefined) step({ settleTx: pending.hash });
    if (settledTx() === undefined) {
      try {
        step({ settleTx: await client.settleRefund(arrival.sourceDomain, arrival.nonce, (hash, expires) => { step({ settlePending: { hash, expires } }); }) });
      } catch (error) {
        if (error instanceof RejectedError) {
          record = Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'settlePending')) as unknown as RefundRecord;
          save(record);
        }
        throw error;
      }
    }
  }
  const attestation = await client.attest(record.settleTx ?? '');
  step({ receiveTx: await client.receive(chainOfDomain(sourceChain) ?? 'ethereum-sepolia', attestation) });
  return record;
}

export async function runRefund(args: string[], io: RefundIo, live: Live): Promise<CliResult> {
  let options;
  try {
    options = parse({ args, allowPositionals: true, options: { stray: { type: 'string' }, approvers: { type: 'string' }, deposits: { type: 'string' }, record: { type: 'string' } } });
  } catch (error) {
    return usageError(error, REFUND_USAGE);
  }
  const { values, positionals } = options;
  const [path] = positionals;
  if (path === undefined || positionals.length > 1 || values.stray === undefined || values.approvers === undefined || values.deposits === undefined) return { code: 2, out: `Usage: ${REFUND_USAGE}` };
  const state = { started: false };
  try {
    const approved = loadApproved(path, { stray: values.stray, approvers: values.approvers, deposits: values.deposits }, io.read, 'refund', depositFactoriesOf(live.deployments()));
    if ('code' in approved) return approved;
    const { decision } = approved;
    let approver: string;
    try {
      approver = live.preflight({ evm: true });
    } catch (error) {
      return notStarted(error);
    }
    const mismatch = approverRefusal(decision, approver);
    if (mismatch !== undefined) return { code: 1, out: `Refused: ${mismatch}` };
    const file = values.record ?? DEFAULT_RECORD;
    const files = [...new Set([file, DEFAULT_RECORD, DEMO_RECORD])];
    const known = new Map(files.map((name) => [name, readRefunds(io.read, name)]));
    const earlier = files.flatMap((name) => known.get(name) ?? []).find((r) => r.stray === decision.txHash);
    if (earlier?.receiveTx !== undefined) return { code: 1, out: `Refused: stray ${decision.txHash} was already refunded, receive ${earlier.receiveTx}.` };
    if (earlier !== undefined && earlier.approval.signature !== decision.signature) return { code: 1, out: `Refused: the record holds a different approval for stray ${decision.txHash} than the one given.` };
    const save = (record: RefundRecord): void => {
      state.started = true;
      for (const name of new Set([file, DEFAULT_RECORD])) io.write(name, json({ refunds: [...(known.get(name) ?? []).filter((r) => r.stray !== record.stray), record] }));
    };
    const done = await execute(earlier ?? { stray: decision.txHash, approval: decision }, approved, live.refundClient(), save);
    return { code: 0, out: summary(done, file) };
  } catch (error) {
    const reason = `Refund failed: ${plainSettleError(error)}`;
    return { code: 1, out: state.started ? `${reason}\nRun the same command again to carry on from the last saved step.` : `${reason}\nNothing was sent.` };
  }
}

function summary(record: RefundRecord, file: string): string {
  const { amount, refundTo, sourceChain } = record.approval;
  const chain = CHAINS[chainOfDomain(sourceChain) ?? 'ethereum-sepolia'];
  return [
    `Refunded ${formatAmount(amount)} USDC of stray ${record.stray} to ${refundTo ?? ''}.`,
    `  Burned by the treasury on Stellar: ${record.settleTx ?? ''} ${STELLAR_EXPLORER}${record.settleTx ?? ''}`,
    `  Receive on the source chain: ${record.receiveTx ?? ''} ${chain.explorer}${record.receiveTx ?? ''}`,
    `Record written to ${file}.`,
  ].join('\n');
}
