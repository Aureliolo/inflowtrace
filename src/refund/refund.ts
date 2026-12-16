import { CHAINS, STELLAR_EXPLORER, USDC_ASSET, chainOfDomain, type ChainName } from '../burn/chains.ts';
import { isValidSender } from '../recovery/address.ts';
import { json, newestApproval, parseApprovals, parseApprovers, parseDecision } from '../recovery/approve.ts';
import { verify, type Decision } from '../recovery/decide.ts';
import { fields, list, parseDeposits, text } from '../recovery/load.ts';
import { formatAmount } from '../recovery/format.ts';
import { RejectedError } from '../relayer/stellar.ts';
import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import type { Attestation } from '../relayer/attestation.ts';
import type { CliResult } from '../result.ts';
import type { Deposit } from '../recovery/types.ts';
import type { Approver } from '../demo/demo.ts';

export const REFUND_USAGE = 'inflowtrace refund <approvals.json> --stray <hash> --approvers <file> --deposits <file> [--record <file>] [--deployments <file>]';

/** Everything a refund reaches outside the process for. */
export interface RefundClient {
  /** Calls onSigned with the transaction hash before the transaction is sent. */
  withdraw: (amount: bigint, onSigned: (hash: string, expires: number) => void) => Promise<string>;
  burn: (amount: bigint, destinationDomain: number, recipient: string, onSigned: (hash: string, expires: number) => void) => Promise<string>;
  /** How a transaction signed earlier ended. Unknown means it may still land, which it cannot once its expiry has passed. */
  settle: (hash: string, expires: number) => Promise<'success' | 'failed' | 'unknown'>;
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
  readonly withdrawPending?: Pending;
  readonly burnPending?: Pending;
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
    return { stray: text(r['stray'], 'stray'), approval: parseDecision(r['approval']), ...pending('withdrawPending'), ...pending('burnPending'), ...hash('withdrawTx'), ...hash('burnTx'), ...hash('receiveTx') };
  });
}

/** Stellar USDC has more decimals than the burn keeps, so only multiples of this step go out whole. */
const CCTP_STEP = 10n;

/** Why this approval may not run, or undefined when it is a refund signed by a listed approver. */
export function refusalOf(decision: Decision, approvers: readonly Approver[]): string | undefined {
  if (!approvers.some((a) => a.publicKey === decision.decidedBy)) return `${decision.decidedBy} is not on the approvers list, so its approval does not count.`;
  if (!verify(decision, decision.decidedBy)) return 'The signature does not match the approval, so it is not trusted.';
  if (decision.kind !== 'refund') return `This approval is for a ${decision.kind}, not a refund.`;
  if (decision.asset !== USDC_ASSET) return `The asset ${decision.asset} is not the USDC the treasury holds.`;
  if (chainOfDomain(decision.sourceChain) === undefined || decision.refundTo === null || !isValidSender(decision.sourceChain, decision.refundTo)) {
    return 'The deposit did not come from a chain CCTP can refund to, or the refund address is not valid there.';
  }
  if (decision.amount <= 0n || decision.amount % CCTP_STEP !== 0n) return 'The amount is zero or has a seventh decimal that CCTP cannot carry.';
  return undefined;
}

/** Why the approval does not describe the deposit it refunds, or undefined when it does. */
export function depositRefusal(decision: Decision, deposits: readonly Deposit[]): string | undefined {
  const deposit = deposits.find((d) => d.txHash === decision.txHash);
  if (deposit === undefined) return `Stray ${decision.txHash} is not in the deposits file, so there is nothing to check the approval against.`;
  const same = deposit.amount === decision.amount && deposit.asset === decision.asset && deposit.sourceChain === decision.sourceChain && deposit.sender.toLowerCase() === (decision.refundTo ?? '').toLowerCase();
  return same ? undefined : 'The approval does not match the deposit: its amount, asset, source chain or refund address differs.';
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
    if ((error as { code?: unknown }).code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * Withdraws, burns, attests and receives, saving the record after every step.
 * A transaction is recorded as pending before it is sent. A rerun looks that hash up and never sends a second one while it is unknown.
 */
async function execute(earlier: RefundRecord, approval: Decision, client: RefundClient, save: (record: RefundRecord) => void): Promise<RefundRecord> {
  const { amount, refundTo, sourceChain } = approval;
  let record: RefundRecord = { ...earlier, approval };
  const step = (next: Partial<RefundRecord>): void => {
    record = { ...record, ...next };
    save(record);
  };
  const settled = async (pending: Pending | undefined): Promise<string | undefined> => {
    if (pending === undefined) return undefined;
    const outcome = await client.settle(pending.hash, pending.expires);
    if (outcome === 'unknown') throw new Error(`Transaction ${pending.hash} was sent and its outcome is not known yet. Nothing is sent again until it is.`);
    return outcome === 'success' ? pending.hash : undefined;
  };
  // A send Stellar rejected never lands, so its pending mark is dropped and a rerun sends that step again.
  const sent = async (name: 'withdrawPending' | 'burnPending', send: (onSigned: (hash: string, expires: number) => void) => Promise<string>): Promise<string> => {
    try {
      return await send((hash, expires) => { step({ [name]: { hash, expires } }); });
    } catch (error) {
      if (error instanceof RejectedError) {
        record = Object.fromEntries(Object.entries(record).filter(([key]) => key !== name)) as unknown as RefundRecord;
        save(record);
      }
      throw error;
    }
  };
  save(record);
  if (record.withdrawTx === undefined) {
    const done = await settled(record.withdrawPending);
    step({ withdrawTx: done ?? (await sent('withdrawPending', (onSigned) => client.withdraw(amount, onSigned))) });
  }
  if (record.burnTx === undefined) {
    const done = await settled(record.burnPending);
    step({ burnTx: done ?? (await sent('burnPending', (onSigned) => client.burn(amount, Number(sourceChain), refundTo ?? '', onSigned))) });
  }
  const attestation = await client.attest(record.burnTx ?? '');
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
  try {
    const decision = newestApproval(parseApprovals(io.read(path)), values.stray);
    if (!decision) return { code: 1, out: `Refused: no approval for stray ${values.stray} in ${path}.` };
    const refusal = refusalOf(decision, parseApprovers(io.read(values.approvers))) ?? depositRefusal(decision, parseDeposits(io.read(values.deposits)));
    if (refusal !== undefined) return { code: 1, out: `Refused: ${refusal}` };
    const file = values.record ?? DEFAULT_RECORD;
    const files = [...new Set([file, DEFAULT_RECORD, DEMO_RECORD])];
    const known = new Map(files.map((name) => [name, readRefunds(io.read, name)]));
    const earlier = files.flatMap((name) => known.get(name) ?? []).find((r) => r.stray === decision.txHash);
    if (earlier?.receiveTx !== undefined) return { code: 1, out: `Refused: stray ${decision.txHash} was already refunded, receive ${earlier.receiveTx}.` };
    if (earlier !== undefined && earlier.approval.signature !== decision.signature) return { code: 1, out: `Refused: the record holds a different approval for stray ${decision.txHash} than the one given.` };
    const save = (record: RefundRecord): void => {
      for (const name of new Set([file, DEFAULT_RECORD])) io.write(name, json({ refunds: [...(known.get(name) ?? []).filter((r) => r.stray !== record.stray), record] }));
    };
    const done = await execute(earlier ?? { stray: decision.txHash, approval: decision }, decision, live.refundClient(), save);
    return { code: 0, out: summary(done, file) };
  } catch (error) {
    return { code: 1, out: `Refund failed: ${error instanceof Error ? error.message : String(error)}\nRun the same command again to carry on from the last saved step.` };
  }
}

function summary(record: RefundRecord, file: string): string {
  const { amount, refundTo, sourceChain } = record.approval;
  const chain = CHAINS[chainOfDomain(sourceChain) ?? 'ethereum-sepolia'];
  return [
    `Refunded ${formatAmount(amount)} USDC of stray ${record.stray} to ${refundTo ?? ''}.`,
    `  Withdrawn from the treasury: ${record.withdrawTx ?? ''} ${STELLAR_EXPLORER}${record.withdrawTx ?? ''}`,
    `  Burn on Stellar: ${record.burnTx ?? ''} ${STELLAR_EXPLORER}${record.burnTx ?? ''}`,
    `  Receive on the source chain: ${record.receiveTx ?? ''} ${chain.explorer}${record.receiveTx ?? ''}`,
    `Record written to ${file}.`,
  ].join('\n');
}
