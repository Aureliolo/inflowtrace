import {
  TransactionReceiptNotFoundError,
  createPublicClient,
  erc20Abi,
  getAbiItem,
  isAddressEqual,
  parseAbiItem,
  parseEventLogs,
  zeroAddress,
  type Address,
  type Hex,
  type Log,
  type Transport,
} from 'viem';
import { CHAINS, STELLAR_DOMAIN, type ChainName } from '../burn/chains.ts';
import type { Deployments } from '../deploy/record.ts';
import { MIN_SWEEP } from '../deposit/sweep.ts';
import { DEPOSIT_FOR_BURN } from '../watch/reader.ts';
import type { WebConfig } from './config.ts';
import { depositAddressOf } from './pay-model.ts';
import { sourceTransports } from './transit.ts';

const SWEEP_WINDOWS = 10;

export const MESSAGE_RECEIVED = parseAbiItem(
  'event MessageReceived(address indexed caller, uint32 sourceDomain, bytes32 indexed nonce, bytes32 sender, uint32 indexed finalityThresholdExecuted, bytes messageBody)',
);

interface Spot {
  block: bigint;
  index: number;
}

export interface SourceTx {
  block: bigint;
  logs: Log[];
  head(): Promise<bigint>;
  sent(from: Address, fromBlock: bigint, toBlock: bigint): Promise<(Spot & { tx: Hex })[]>;
  balance(address: Address): Promise<bigint>;
}

export type OpenSource = (chain: ChainName, tx: Hex) => Promise<SourceTx | undefined>;

async function openOn(chain: ChainName, tx: Hex, transport: Transport): Promise<SourceTx | undefined> {
  const { viemChain, usdc } = CHAINS[chain];
  const client = createPublicClient({ chain: viemChain, transport });
  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash: tx });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return undefined;
    throw error;
  }
  return {
    block: receipt.blockNumber,
    logs: receipt.logs,
    head: () => client.getBlockNumber(),
    sent: async (from, fromBlock, toBlock) => {
      const event = getAbiItem({ abi: erc20Abi, name: 'Transfer' });
      const logs = await client.getLogs({ address: usdc, event, args: { from }, fromBlock, toBlock });
      return logs.map((l) => ({ tx: l.transactionHash, block: l.blockNumber, index: l.logIndex }));
    },
    balance: (address) =>
      client.readContract({ address: usdc, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
  };
}

// A pruned node answers null for an old receipt, which viem's fallback transport does not retry.
export async function firstNode<T>(
  transports: readonly Transport[],
  read: (transport: Transport) => Promise<T | undefined>,
): Promise<T | undefined> {
  let failure: Error | undefined;
  for (const transport of transports) {
    try {
      const found = await read(transport);
      if (found !== undefined) return found;
    } catch (error) {
      failure = error as Error;
    }
  }
  if (failure) throw failure;
  return undefined;
}

export const openSource = (
  chain: ChainName,
  tx: Hex,
  transports: readonly Transport[] = sourceTransports(chain),
): Promise<SourceTx | undefined> => firstNode(transports, (transport) => openOn(chain, tx, transport));

function depositAddresses({ deployments, customers }: WebConfig, chain: ChainName): Address[] {
  const { history = [], sandbox, ...current } = deployments;
  const test = sandbox ? [sandbox, ...(sandbox.history ?? [])] : [];
  return [current, ...history, ...test].flatMap((record: Deployments) =>
    (record.customerIds ?? customers.map((c) => String(c.id))).flatMap(
      (id) => depositAddressOf(record, chain, BigInt(id)) ?? [],
    ),
  );
}

export interface Payment extends Spot {
  chain: ChainName;
  tx: Hex;
  to: Address;
  amount: bigint;
  source: SourceTx;
  more: boolean;
}

type Other = 'foreign' | 'no-usdc' | 'minted';

function usdcTransfers(config: WebConfig, chain: ChainName, logs: Log[]) {
  const { usdc } = CHAINS[chain];
  const all = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs }).filter((l) =>
    isAddressEqual(l.address, usdc),
  );
  const ours = depositAddresses(config, chain);
  return { all, ours: all.filter((l) => ours.some((address) => isAddressEqual(address, l.args.to))) };
}

export async function paysDepositAddress(
  open: OpenSource,
  config: WebConfig,
  chain: ChainName,
  tx: Hex,
): Promise<boolean> {
  const source = await open(chain, tx);
  return source !== undefined && usdcTransfers(config, chain, source.logs).ours.length > 0;
}

function paymentIn(config: WebConfig, chain: ChainName, tx: Hex, source: SourceTx): Payment | Other | undefined {
  const { tokenMessenger } = CHAINS[chain];
  const burns = parseEventLogs({ abi: [DEPOSIT_FOR_BURN], logs: source.logs });
  if (burns.some((l) => isAddressEqual(l.address, tokenMessenger))) return undefined;
  const { all, ours } = usdcTransfers(config, chain, source.logs);
  const [paid, ...rest] = ours;
  if (!paid) {
    if (all.length === 0) return 'no-usdc';
    return all.every((l) => isAddressEqual(l.args.from, zeroAddress)) ? 'minted' : 'foreign';
  }
  const { to, value } = paid.args;
  return { chain, tx, to, amount: value, block: source.block, index: paid.logIndex, source, more: rest.length > 0 };
}

function fromStellar(chain: ChainName, logs: Log[]): Hex | undefined {
  return parseEventLogs({ abi: [MESSAGE_RECEIVED], logs }).find(
    (l) => isAddressEqual(l.address, CHAINS[chain].messageTransmitter) && l.args.sourceDomain === STELLAR_DOMAIN,
  )?.args.nonce;
}

export async function findPayment(
  open: OpenSource,
  config: WebConfig,
  tx: Hex,
): Promise<Payment | { chain: ChainName; tx: Hex; other: Other; nonce?: Hex | undefined } | undefined> {
  const reads = await Promise.allSettled(
    (Object.keys(CHAINS) as ChainName[]).map(async (chain) => ({ chain, source: await open(chain, tx) })),
  );
  for (const read of reads) {
    if (read.status !== 'fulfilled' || !read.value.source) continue;
    const { chain, source } = read.value;
    const paid = paymentIn(config, chain, tx, source);
    if (typeof paid !== 'string') return paid;
    return { chain, tx, other: paid, ...(paid === 'minted' && { nonce: fromStellar(chain, source.logs) }) };
  }
  const failed = reads.find((read) => read.status === 'rejected');
  if (failed) throw failed.reason;
  return undefined;
}

export type Sweep = { kind: 'swept'; tx: Hex } | { kind: 'waiting'; low: boolean; unread?: true } | { kind: 'unknown' };

export async function findSweep({ chain, source, to, amount, block, index }: Payment): Promise<Sweep> {
  const { logRange } = CHAINS[chain];
  const head = await source.head();
  const windows = chain === 'avalanche-fuji' ? 50 : SWEEP_WINDOWS;
  let from = block;
  for (let window = 0; window < windows && from <= head; window += 1) {
    const end = from + logRange - 1n < head ? from + logRange - 1n : head;
    const out = (await source.sent(to, from, end)).find((l) => l.block > block || l.index > index);
    if (out) return { kind: 'swept', tx: out.tx };
    from = end + 1n;
  }
  const held = await source.balance(to);
  const low = held < MIN_SWEEP;
  // Under the sweep minimum a payment can wait for longer than the search reaches.
  const unread = from <= head;
  if (held < amount || (unread && !low)) return { kind: 'unknown' };
  return { kind: 'waiting', low, ...(unread && { unread }) };
}
