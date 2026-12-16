import { CHAINS, STELLAR_EXPLORER, USDC_ASSET, chainOfDomain, type ChainName } from '../burn/chains.ts';
import { isValidSender } from '../recovery/address.ts';
import { json, parseApprovals, parseApprovers, parseDecision } from '../recovery/approve.ts';
import { verify, type Decision } from '../recovery/decide.ts';
import { fields, list, text } from '../recovery/load.ts';
import { formatAmount } from '../recovery/format.ts';
import { parse, usageError } from '../live/args.ts';
import type { Live } from '../live/live.ts';
import type { Attestation } from '../relayer/attestation.ts';
import type { CliResult } from '../result.ts';
import type { Approver } from '../demo/demo.ts';

export const REFUND_USAGE = 'inflowtrace refund <approvals.json> --stray <hash> --approvers <file> [--record <file>] [--deployments <file>]';

/** Everything a refund reaches outside the process for. */
export interface RefundClient {
  withdraw: (amount: bigint) => Promise<string>;
  burn: (amount: bigint, destinationDomain: number, recipient: string) => Promise<string>;
  /** Waits for Circle to attest the Stellar burn. */
  attest: (burnTx: string) => Promise<Attestation>;
  /** Completes the burn on the EVM chain and returns the receive hash. */
  receive: (chain: ChainName, attestation: Attestation) => Promise<string>;
}

/** What a refund has done so far. A record without a receive hash is a refund still under way. */
export interface RefundRecord {
  readonly stray: string;
  readonly approval: Decision;
  readonly withdrawTx?: string;
  readonly burnTx?: string;
  readonly receiveTx?: string;
}

function parseRefunds(source: string): RefundRecord[] {
  return list(fields(JSON.parse(source), 'The refund record')['refunds'], 'refunds').map((value) => {
    const r = fields(value, 'refund');
    const hash = (name: string): Record<string, string> => (r[name] === undefined ? {} : { [name]: text(r[name], name) });
    return { stray: text(r['stray'], 'stray'), approval: parseDecision(r['approval']), ...hash('withdrawTx'), ...hash('burnTx'), ...hash('receiveTx') };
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

export interface RefundIo {
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  say: (line: string) => void;
}

const DEFAULT_RECORD = 'refunds.json';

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
 * Run again on a record that stopped half way, it carries on from the last saved step and never repeats one.
 */
async function execute(earlier: RefundRecord, client: RefundClient, save: (record: RefundRecord) => void): Promise<RefundRecord> {
  const { amount, refundTo, sourceChain } = earlier.approval;
  let record = earlier;
  const step = (next: Partial<RefundRecord>): void => {
    record = { ...record, ...next };
    save(record);
  };
  if (record.withdrawTx === undefined) step({ withdrawTx: await client.withdraw(amount) });
  if (record.burnTx === undefined) step({ burnTx: await client.burn(amount, Number(sourceChain), refundTo ?? '') });
  const attestation = await client.attest(record.burnTx ?? '');
  step({ receiveTx: await client.receive(chainOfDomain(sourceChain) ?? 'ethereum-sepolia', attestation) });
  return record;
}

export async function runRefund(args: string[], io: RefundIo, live: Live): Promise<CliResult> {
  let options;
  try {
    options = parse({ args, allowPositionals: true, options: { stray: { type: 'string' }, approvers: { type: 'string' }, record: { type: 'string' } } });
  } catch (error) {
    return usageError(error, REFUND_USAGE);
  }
  const { values, positionals } = options;
  const [path] = positionals;
  if (path === undefined || positionals.length > 1 || values.stray === undefined || values.approvers === undefined) return { code: 2, out: `Usage: ${REFUND_USAGE}` };
  try {
    const decision = parseApprovals(io.read(path)).find((d) => d.txHash === values.stray);
    if (!decision) return { code: 1, out: `Refused: no approval for stray ${values.stray} in ${path}.` };
    const refusal = refusalOf(decision, parseApprovers(io.read(values.approvers)));
    if (refusal !== undefined) return { code: 1, out: `Refused: ${refusal}` };
    const file = values.record ?? DEFAULT_RECORD;
    const records = readRefunds(io.read, file);
    const earlier = records.find((r) => r.stray === decision.txHash);
    if (earlier?.receiveTx !== undefined) return { code: 1, out: `Refused: stray ${decision.txHash} was already refunded, receive ${earlier.receiveTx}.` };
    const save = (record: RefundRecord): void => {
      io.write(file, json({ refunds: [...records.filter((r) => r.stray !== record.stray), record] }));
    };
    const done = await execute(earlier ?? { stray: decision.txHash, approval: decision }, live.refundClient(), save);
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
