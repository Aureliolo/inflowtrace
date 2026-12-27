import {
  createPublicClient,
  createWalletClient,
  custom,
  type Address,
  type EIP1193Provider,
  type Hex,
  type Transport,
} from 'viem';
import { claimCode, claimFields, claimMessage, isCustomerId } from '../claim/claim.ts';
import { CHAINS, STELLAR_DOMAIN, chainOfDomain, type ChainName } from '../burn/chains.ts';
import { depositFactoriesOf, type Deployments } from '../deploy/record.ts';
import { deskItems, viaDepositAddress } from '../desk/items.ts';
import { attestationUrl, type FetchFn } from '../relayer/attestation.ts';
import { mergeDeposits } from '../recovery/load.ts';
import { contractOf } from '../recovery/address.ts';
import type { Deposit } from '../recovery/types.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { scan } from '../scan/scan.ts';
import { parseCctpMessage, readRoute } from '../scan/message.ts';
import { FORWARDERS } from '../guard/check.ts';
import { StrKey } from '@stellar/stellar-sdk/base';
import type { WebConfig } from './config.ts';
import { findPayment, findSweep, firstNode, paysDepositAddress, type OpenSource } from './deposit-address.ts';
import { irisLookup, pacedFetch, withBurn } from './iris.ts';
import { isStellarHash } from './shared.ts';
import { sourceTransport, sourceTransports } from './transit.ts';
import { connect } from './wallet.ts';
import { BURN_TO_STELLAR } from '../scan/message.ts';

export const EXAMPLE_TX = '0xc73cf0c66b836c017fd0a1e1f349087cce82ea0f6f920b869e8407f38612a7a8';

type TreasuryKind = 'main' | 'test';

export interface Target {
  kind: TreasuryKind;
  receiver: string;
  treasury: string;
  usdc: string;
  customerIds?: readonly string[] | undefined;
  past?: true;
}

export function targetsOf({ history = [], sandbox, ...current }: Deployments): Target[] {
  const target = (kind: TreasuryKind, d: Omit<Deployments, 'history' | 'sandbox'>, age: number): Target => ({
    kind,
    ...(age > 0 && { past: true }),
    receiver: d.receiver.id,
    treasury: d.treasury.id,
    usdc: d.usdc,
    customerIds: d.customerIds,
  });
  const test = sandbox ? [sandbox, ...(sandbox.history ?? [])] : [];
  return [...[current, ...history].map((d, i) => target('main', d, i)), ...test.map((d, i) => target('test', d, i))];
}

export interface Transfer {
  chain: ChainName;
  tx: string;
  complete: boolean;
  target?: Target;
  unbooked?: Target;
  forwarded: boolean;
  elsewhere: boolean;
  nonce?: string;
  amount?: bigint;
  customerId?: bigint;
  arrivedTx?: string;
  more?: boolean;
}

const HEX_BYTES = /^0x([0-9a-f]{2})+$/i;
const HEADER_AND_BODY = 376;
const FORWARDER = `0x${Buffer.from(StrKey.decodeContract(FORWARDERS.testnet)).toString('hex')}`;

interface IrisMessage {
  message?: unknown;
  status?: unknown;
  destinationMintTxHash?: unknown;
  decodedMessage?: {
    destinationDomain?: unknown;
    decodedMessageBody?: { amount?: unknown; hookData?: unknown } | null;
  } | null;
}

function transferOf(chain: ChainName, tx: string, item: IrisMessage, targets: readonly Target[]): Transfer {
  const raw = item.message;
  const bytes = typeof raw === 'string' && HEX_BYTES.test(raw) ? Buffer.from(raw.slice(2), 'hex') : undefined;
  const readable = bytes !== undefined && bytes.length >= HEADER_AND_BODY;
  const found = readable
    ? targets.flatMap((target) => {
        const parsed = parseCctpMessage(bytes, target.receiver);
        return parsed ? [{ target, parsed }] : [];
      })[0]
    : undefined;
  const unbooked = readable && !found ? targets.find((target) => parseCctpMessage(bytes, target.treasury)) : undefined;
  const forwarded = readable && readRoute(bytes)?.mintRecipient === FORWARDER;
  const destination = item.decodedMessage?.destinationDomain;
  const body = item.decodedMessage?.decodedMessageBody;
  const amount = typeof body?.amount === 'string' && /^\d+$/.test(body.amount) ? BigInt(body.amount) : undefined;
  const hook =
    typeof body?.hookData === 'string' && /^0x[0-9a-f]{16}$/i.test(body.hookData) ? body.hookData : undefined;
  const mint = typeof item.destinationMintTxHash === 'string' ? item.destinationMintTxHash : '';
  return {
    chain,
    tx,
    complete: item.status === 'complete',
    forwarded,
    elsewhere:
      !found &&
      !unbooked &&
      !forwarded &&
      (readable || (destination !== undefined && Number(destination) !== STELLAR_DOMAIN)),
    ...(unbooked && { unbooked }),
    ...(found && { target: found.target, nonce: found.parsed.nonce }),
    ...(amount !== undefined && { amount: amount * BURN_TO_STELLAR }),
    ...(hook !== undefined && { customerId: BigInt(hook) }),
    ...(mint !== '' && mint !== '0x' && { arrivedTx: mint.replace(/^0x/, '') }),
  };
}

export type Failure = 'iris-down' | 'rate-limited' | 'rpc-down' | 'source-down';

export class LookupFailed extends Error {
  override name = 'LookupFailed';
  readonly failure: Failure;

  constructor(failure: Failure) {
    super(failure);
    this.failure = failure;
  }
}

export async function findTransfer(
  fetchFn: FetchFn,
  tx: string,
  targets: readonly Target[],
): Promise<Transfer | undefined> {
  const failures: Failure[] = [];
  const answers = await Promise.all(
    (Object.keys(CHAINS) as ChainName[]).map(async (chain) => {
      try {
        const response = await fetchFn(attestationUrl(CHAINS[chain].domain, tx));
        if (response.status === 404) return [];
        if (!response.ok) {
          failures.push(response.status === 429 ? 'rate-limited' : 'iris-down');
          return [];
        }
        const { messages } = (await response.json()) as { messages?: unknown };
        return (Array.isArray(messages) ? (messages as IrisMessage[]) : []).map((m) =>
          transferOf(chain, tx, m, targets),
        );
      } catch {
        failures.push('iris-down');
        return [];
      }
    }),
  );
  const found = answers.flat();
  const ours = found.filter((t) => t.target ?? t.unbooked);
  const best = ours[0] ?? found[0];
  const [failure] = failures;
  if (!best && failure) throw new LookupFailed(failure);
  return best && ours.length > 1 ? { ...best, more: true } : best;
}

export type State =
  | {
      kind:
        | 'not-found'
        | 'elsewhere'
        | 'forwarded'
        | 'no-usdc'
        | 'confirming'
        | 'on-the-way'
        | 'arrived'
        | 'foreign'
        | 'swept'
        | 'received'
        | 'stellar-unknown';
    }
  | { kind: 'paid-out'; tx: string; amount?: bigint }
  | { kind: 'waiting'; low: boolean; unread?: true }
  | { kind: 'credited' | 'by-hand'; customerId: string }
  | { kind: 'minted'; of?: string }
  | { kind: 'held'; badId?: bigint | null }
  | {
      kind: 'refunded';
      refund?: { tx: string; url: string; chain: ChainName; at?: number | 'reading' | undefined };
      unread?: true;
    };

export interface Found {
  state: State;
  transfer?: Transfer;
  deposit?: Deposit;
  settled?: Settlement;
  burnAt?: number | 'reading' | undefined;
  payer?: SenderKind | 'unchecked';
  payment?: { chain: ChainName; tx: string; amount?: bigint; more?: boolean };
  into?: Target;
}

type SenderKind = 'wallet' | 'contract';

type ReadCode = (chain: ChainName, address: Address) => Promise<Hex | undefined>;

export interface Reads {
  iris: FetchFn;
  rpc: RpcFetch;
  sourceTime(chain: ChainName, tx: string): Promise<number | undefined>;
  code: ReadCode;
  open: OpenSource;
}

type Settlement = NonNullable<Deposit['chain']>['settled'];

function transferKeys(transfer: Transfer): [(d: Deposit) => boolean, () => string] {
  const domain = CHAINS[transfer.chain].domain;
  const nonce = transfer.nonce?.toLowerCase();
  // A direct mint has no arrival record, so only its Stellar transaction names it.
  const same = (d: Deposit): boolean =>
    nonce === undefined
      ? d.txHash === transfer.arrivedTx
      : d.chain?.cctp?.sourceDomain === domain && d.chain.cctp.nonce.toLowerCase() === nonce;
  return [same, () => (nonce === undefined ? String(transfer.arrivedTx) : `${String(domain)}:${nonce}`)];
}

const settlementKey = ({ txHash, chain }: Deposit): string =>
  chain?.cctp ? `${String(chain.cctp.sourceDomain)}:${chain.cctp.nonce.toLowerCase()}` : txHash;

async function depositOf(
  reads: Reads,
  [same, keyOf]: [(d: Deposit) => boolean, (d: Deposit | undefined) => string],
  target: Target,
  snapshot: readonly Deposit[],
): Promise<{ deposit: Deposit | undefined; settled: Settlement }> {
  const saved = snapshot.find(same);
  if (saved?.chain?.settled) return { deposit: saved, settled: saved.chain.settled };
  try {
    const { deposits, settlements } = await scan(reads.rpc, { rpcUrl: TESTNET_RPC, ...target });
    const deposit = mergeDeposits(saved ? [saved] : [], deposits).find(same);
    // The scan sets no settlement on a saved arrival the RPC has already dropped.
    const settled = settlements.get(keyOf(deposit));
    return {
      deposit: deposit?.chain && settled ? { ...deposit, chain: { ...deposit.chain, settled } } : deposit,
      settled,
    };
  } catch {
    throw new LookupFailed('rpc-down');
  }
}

function withSource(deposit: Deposit, tx: string): Deposit {
  const { chain } = deposit;
  return chain?.cctp ? { ...deposit, chain: { ...chain, cctp: { ...chain.cctp, burnTx: tx } } } : deposit;
}

async function refundOf(
  reads: Reads,
  chain: ChainName | undefined,
  txHash: string,
): Promise<Pick<Extract<State, { kind: 'refunded' }>, 'refund' | 'unread'>> {
  try {
    const hit = await irisLookup(reads.iris)(STELLAR_DOMAIN, { transactionHash: txHash });
    const tx = hit?.destinationMintTxHash;
    const back = chainOfDomain(hit?.destinationDomain) ?? chain;
    return tx === undefined || back === undefined
      ? {}
      : { refund: { tx, url: CHAINS[back].explorer + tx, chain: back, at: 'reading' } };
  } catch {
    return { unread: true };
  }
}

async function settledState(
  reads: Reads,
  chain: ChainName | undefined,
  settled: Settlement,
): Promise<State | undefined> {
  if (settled?.kind === 'payout')
    return { kind: 'paid-out', tx: settled.txHash, ...(settled.amount !== undefined && { amount: settled.amount }) };
  if (settled?.kind === 'refund') {
    return { kind: 'refunded', ...(await refundOf(reads, chain, settled.txHash)) };
  }
  if (settled?.kind === 'release' && settled.creditTx === undefined && settled.customerId !== undefined)
    return { kind: 'credited', customerId: settled.customerId };
  return settled?.customerId === undefined ? undefined : { kind: 'by-hand', customerId: settled.customerId };
}

async function stateOf(
  reads: Reads,
  config: WebConfig,
  chain: ChainName | undefined,
  deposit: Deposit,
  target: Target,
): Promise<State> {
  const settled = await settledState(reads, chain, deposit.chain?.settled);
  if (settled) return settled;
  const customers = config.customers.filter((c) => target.customerIds?.includes(String(c.id)) ?? true);
  const [item] = deskItems({
    deposits: [deposit],
    records: [],
    customers,
    treasury: config.treasury,
    depositFactories: depositFactoriesOf(config.deployments),
  });
  if (item?.status === 'paid') return { kind: 'credited', customerId: String(item.customerId) };
  const known = customers.some((c) => c.id === deposit.hookCustomerId);
  return { kind: 'held', ...(!known && { badId: deposit.hookCustomerId }) };
}

// The most requests at once the public RPC has taken here without answering 429.
const PARALLEL_READS = 4;

async function firstOf<T>(
  reads: Reads,
  targets: readonly Target[],
  read: (target: Target, shared: Reads) => Promise<T | undefined>,
): Promise<T | undefined> {
  const shared = { ...reads, rpc: pacedFetch(reads.rpc, { limit: PARALLEL_READS, waits: [] }) };
  for (const wave of [targets.filter((t) => !t.past), targets.filter((t) => t.past)]) {
    const answers = wave.map((target) => read(target, shared));
    void Promise.allSettled(answers);
    for (const answer of answers) {
      const found = await answer;
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

async function refundedDeposit(
  reads: Reads,
  config: WebConfig,
  nonce: Hex,
  snapshot: readonly Deposit[],
): Promise<string | undefined> {
  let sent: string | undefined;
  try {
    sent = (await irisLookup(reads.iris)(STELLAR_DOMAIN, { nonce }))?.sourceTxHash;
  } catch {
    throw new LookupFailed('iris-down');
  }
  if (sent === undefined) return undefined;
  const hash = sent.replace(/^0x/, '').toLowerCase();
  const refunds = (settled: Settlement): boolean => settled?.kind === 'refund' && settled.txHash === hash;
  const saved = snapshot.find((d) => refunds(d.chain?.settled));
  if (saved) return saved.txHash;
  return firstOf(reads, targetsOf(config.deployments), async (target, { rpc }) => {
    const { deposits, settlements } = await scan(rpc, { rpcUrl: TESTNET_RPC, ...target }).catch(() => {
      throw new LookupFailed('rpc-down');
    });
    const key = [...settlements].find(([, settled]) => refunds(settled))?.[0];
    return [...snapshot, ...deposits].find((d) => settlementKey(d) === key)?.txHash;
  });
}

const sourced = <T>(read: Promise<T>): Promise<T> =>
  read.catch(() => {
    throw new LookupFailed('source-down');
  });

async function fromAddress(reads: Reads, config: WebConfig, tx: string, snapshot: readonly Deposit[]): Promise<Found> {
  const paid = await sourced(findPayment(reads.open, config, tx as Hex));
  if (!paid) return { state: { kind: 'not-found' } };
  if ('other' in paid) {
    if (paid.other !== 'minted') return { state: { kind: paid.other }, payment: { chain: paid.chain, tx } };
    const of = paid.nonce && (await refundedDeposit(reads, config, paid.nonce, snapshot));
    return { state: { kind: 'minted', ...(of !== undefined && { of }) } };
  }
  const sweep = await sourced(findSweep(paid));
  const { chain, amount, more } = paid;
  const payment = { chain, tx, amount: amount * BURN_TO_STELLAR, ...(more && { more }) };
  if (sweep.kind === 'unknown') return { state: { kind: 'received' }, payment };
  if (sweep.kind === 'waiting') return { state: sweep, payment };
  const burn = await findTransfer(reads.iris, sweep.tx, targetsOf(config.deployments));
  if (!burn) return { state: { kind: 'swept' }, payment };
  return { ...(await follow(reads, config, burn, snapshot)), payment };
}

async function fromArrival(reads: Reads, config: WebConfig, tx: string, snapshot: readonly Deposit[]): Promise<Found> {
  const targets = targetsOf(config.deployments);
  const saved = snapshot.find((d) => d.txHash === tx);
  const paidTo = saved && targets.find((t) => t.treasury === contractOf(saved.destination));
  const held = await firstOf(reads, paidTo ? [paidTo] : targets, async (target, shared) => {
    const { deposit, settled } = await depositOf(
      shared,
      [(d) => d.txHash === tx, (d) => (d ? settlementKey(d) : tx)],
      target,
      snapshot,
    );
    return deposit && { deposit, settled, target };
  });
  if (!held) return { state: { kind: 'stellar-unknown' } };
  const { deposit, settled, target } = held;
  const chain = chainOfDomain(deposit.chain?.cctp?.sourceDomain ?? deposit.sourceChain);
  const state = (await settledState(reads, chain, settled)) ?? (await stateOf(reads, config, chain, deposit, target));
  const payer =
    chain && state.kind === 'held' && target.kind === 'main'
      ? ((await senderKind(config, deposit, reads.code)) ?? 'unchecked')
      : undefined;
  const burnAt = chain && deposit.chain?.cctp ? ('reading' as const) : undefined;
  return { state, deposit, into: target, burnAt, settled, ...(payer && { payer }) };
}

export async function lookUp(
  reads: Reads,
  config: WebConfig,
  tx: string,
  snapshot: readonly Deposit[],
): Promise<Found> {
  if (isStellarHash(tx)) return fromArrival(reads, config, tx, snapshot);
  const transfer = await findTransfer(reads.iris, tx, targetsOf(config.deployments));
  if (!transfer) return fromAddress(reads, config, tx, snapshot);
  const [found, alsoPlain] = await Promise.all([
    follow(reads, config, transfer, snapshot),
    (transfer.target ?? transfer.unbooked) &&
      paysDepositAddress(reads.open, config, transfer.chain, tx as Hex).catch(() => false),
  ]);
  return alsoPlain ? { ...found, transfer: { ...transfer, more: true } } : found;
}

async function follow(
  reads: Reads,
  config: WebConfig,
  transfer: Transfer,
  snapshot: readonly Deposit[],
): Promise<Found> {
  const { tx } = transfer;
  const paidTo = transfer.target ?? transfer.unbooked;
  const [held, sent] = await Promise.all([
    paidTo && transfer.complete ? depositOf(reads, transferKeys(transfer), paidTo, snapshot) : undefined,
    reads.sourceTime(transfer.chain, tx).catch(() => undefined),
  ]);
  const deposit = held?.deposit && withSource(held.deposit, tx);
  const state: State = transfer.elsewhere
    ? { kind: 'elsewhere' }
    : transfer.forwarded
      ? { kind: 'forwarded' }
      : deposit && transfer.target
        ? await stateOf(reads, config, transfer.chain, deposit, transfer.target)
        : ((await settledState(reads, transfer.chain, held?.settled)) ??
          unmatchedState(transfer, deposit !== undefined));
  const claimable = state.kind === 'held' && transfer.target?.kind === 'main';
  const payer = claimable && deposit ? ((await senderKind(config, deposit, reads.code)) ?? 'unchecked') : undefined;
  return {
    state,
    transfer,
    burnAt: sent,
    settled: held?.settled,
    ...(deposit && { deposit }),
    ...(payer && { payer }),
  };
}

const timeOf = (reads: Reads, chain: ChainName, tx: string): Promise<number | undefined> =>
  reads.sourceTime(chain, tx).catch(() => undefined);

async function burnOf(reads: Reads, found: Found): Promise<Found> {
  if (found.burnAt !== 'reading' || !found.deposit) return found;
  const deposit = await withBurn(found.deposit, irisLookup(reads.iris));
  const cctp = deposit.chain?.cctp;
  const chain = chainOfDomain(cctp?.sourceDomain);
  const burnAt = chain && cctp?.burnTx !== undefined ? await timeOf(reads, chain, cctp.burnTx) : undefined;
  return { ...found, deposit, burnAt };
}

export async function readLate(reads: Reads, found: Found): Promise<Found | undefined> {
  const { state, burnAt } = found;
  const refund = state.kind === 'refunded' ? state.refund : undefined;
  if (burnAt !== 'reading' && !refund) return undefined;
  const [read, at] = await Promise.all([burnOf(reads, found), refund && timeOf(reads, refund.chain, refund.tx)]);
  return { ...read, ...(refund && { state: { kind: 'refunded' as const, refund: { ...refund, at } } }) };
}

function unmatchedState({ complete, arrivedTx, unbooked }: Transfer, read: boolean): State {
  if (!complete) return { kind: 'confirming' };
  if (arrivedTx === undefined) return { kind: 'on-the-way' };
  return unbooked && read ? { kind: 'held' } : { kind: 'arrived' };
}

const sourceClient = (chain: ChainName) =>
  createPublicClient({ chain: CHAINS[chain].viemChain, transport: sourceTransport(chain) });

export async function sourceTime(
  chain: ChainName,
  tx: string,
  transports: readonly Transport[] = sourceTransports(chain),
): Promise<number> {
  const time = await firstNode(transports, async (transport) => {
    const client = createPublicClient({ chain: CHAINS[chain].viemChain, transport });
    const { blockNumber } = await client.getTransactionReceipt({ hash: tx as Hex });
    return Number((await client.getBlock({ blockNumber })).timestamp);
  });
  if (time === undefined) throw new Error('No node to ask.');
  return time;
}

export const codeOf: ReadCode = (chain, address) => sourceClient(chain).getCode({ address });

// A delegating account keeps its own key. Its code is 0xef0100 followed by the delegate's address.
const DELEGATED = /^0xef0100[0-9a-f]{40}$/i;

const isContract = (code: Hex | undefined): boolean => code !== undefined && code !== '0x' && !DELEGATED.test(code);

export const holdsCode = async (chain: ChainName, address: string, read: ReadCode = codeOf): Promise<boolean> =>
  isContract(await read(chain, address as Address));

async function senderKind(
  { deployments }: WebConfig,
  deposit: Deposit,
  code: ReadCode,
): Promise<SenderKind | undefined> {
  if (viaDepositAddress(deposit, depositFactoriesOf(deployments))) return 'contract';
  const chain = chainOfDomain(deposit.sourceChain);
  if (!chain) return undefined;
  try {
    const found = await code(chain, deposit.sender as Address);
    return isContract(found) ? 'contract' : 'wallet';
  } catch {
    return undefined;
  }
}

export type Signed = { code: string } | { wrongWallet: Address } | { badId: true };

export async function signClaim(
  provider: EIP1193Provider,
  deposit: Deposit,
  customerId: string,
  iris: Reads['iris'],
): Promise<Signed> {
  if (!isCustomerId(customerId)) return { badId: true };
  const account = await connect(provider);
  if (account.toLowerCase() !== deposit.sender.toLowerCase()) return { wrongWallet: account };
  const fields = claimFields(await withBurn(deposit, irisLookup(iris)), customerId);
  if (!fields) throw new Error('The deposit cannot be claimed.');
  const signature = await createWalletClient({ account, transport: custom(provider) }).signMessage({
    message: claimMessage(fields),
  });
  return { code: claimCode({ ...fields, sourceDomain: Number(fields.sourceDomain), signer: account, signature }) };
}
