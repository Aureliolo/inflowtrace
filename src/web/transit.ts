import { fallback, http, type Hex, type Transport } from 'viem';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { inBatches } from '../in-batches.ts';
import type { Burn, TimedReader } from '../watch/reader.ts';
import { cachePut } from './cache.ts';

export interface TransitBurn {
  tx: Hex;
  domain: number;
  amount: bigint;
  customerId?: bigint;
  time: number;
}

export type Arrived = (domain: number, tx: Hex) => Promise<boolean | undefined>;

export interface RangeStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface Transit {
  burns: readonly TransitBurn[];
  failed: readonly number[];
  at?: number;
}

export const DELAYED_AFTER = 30 * 60;
const WINDOW: Record<ChainName, bigint> = {
  'ethereum-sepolia': 3600n,
  'base-sepolia': 12_000n,
  'arbitrum-sepolia': 40_000n,
  'op-sepolia': 12_000n,
  'avalanche-fuji': 12_000n,
};
const PARALLEL_READS = 2;
const RETRY_WAIT_MS = 400;

// viem sleeps for a server's Retry-After, which can be hours, so the header is dropped and its own backoff applies.
const withoutRetryAfter =
  (base: typeof fetch | undefined): typeof fetch =>
  async (input, init) => {
    const response = await (base ?? fetch)(input, init);
    if (!response.headers.has('Retry-After')) return response;
    const headers = new Headers(response.headers);
    headers.delete('Retry-After');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };

const DEAD_FOR_MS = 5 * 60 * 1000;
const deadUntil = new Map<string, number>();

// A browser reports an unresolved name or a refused connection as a TypeError.
const skippingDead =
  (url: string, base: typeof fetch): typeof fetch =>
  async (input, init) => {
    if (Date.now() < (deadUntil.get(url) ?? 0)) throw new TypeError('address skipped after it failed');
    try {
      return await base(input, init);
    } catch (error) {
      if (error instanceof TypeError) deadUntil.set(url, Date.now() + DEAD_FOR_MS);
      throw error;
    }
  };

export const sourceTransports = (
  name: ChainName,
  tuning: { fetchFn?: typeof fetch; retryDelay?: number } = {},
): Transport[] => {
  const { rpc, backup }: { rpc: string; backup?: string } = CHAINS[name];
  const options = {
    timeout: 4000,
    retryCount: 1,
    retryDelay: tuning.retryDelay ?? RETRY_WAIT_MS,
    fetchFn: withoutRetryAfter(tuning.fetchFn),
  };
  const skipped = (url: string): Transport => http(url, { ...options, fetchFn: skippingDead(url, options.fetchFn) });
  // The last address is never skipped, so a page that was offline can still read at once.
  return [...[rpc, ...(backup ? [backup] : [])].map(skipped), http(undefined, options)];
};

export const sourceTransport = (name: ChainName, tuning?: Parameters<typeof sourceTransports>[1]): Transport =>
  fallback(sourceTransports(name, tuning), { retryCount: 0 });

export const isDelayed = (burn: TransitBurn, now: number): boolean => now - burn.time > DELAYED_AFTER;

const rateLimited = (error: unknown): boolean => error instanceof Error && /429|rate limit/i.test(error.message);

async function retryOnce<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!rateLimited(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, RETRY_WAIT_MS));
    return read();
  }
}

const SETTLED_BLOCKS = 12n;

interface StoredBurn {
  tx: Hex;
  block: string;
  amount: string;
  customerId?: string;
}

const keep = (burns: readonly Burn[]): string =>
  JSON.stringify(
    burns.map(({ tx, block, amount, customerId }): StoredBurn => ({
      tx,
      block: String(block),
      amount: String(amount),
      ...(customerId !== undefined && { customerId: String(customerId) }),
    })),
  );
const restore = (text: string): Burn[] =>
  (JSON.parse(text) as StoredBurn[]).map(({ tx, block, amount, customerId }) => ({
    tx,
    block: BigInt(block),
    amount: BigInt(amount),
    ...(customerId !== undefined && { customerId: BigInt(customerId) }),
  }));

async function readRange(
  name: ChainName,
  reader: TimedReader,
  [from, to]: [bigint, bigint],
  head: bigint,
  store: RangeStore | undefined,
): Promise<Burn[]> {
  const key = `logs:${name}:${String(from)}:${String(to)}`;
  const settled = to + SETTLED_BLOCKS < head;
  const kept = settled ? store?.getItem(key) : null;
  if (kept !== null && kept !== undefined) return restore(kept);
  const burns = await retryOnce(() => reader.burns(from, to));
  if (settled && store) cachePut(store, key, keep(burns));
  return burns;
}

async function unarrived(
  name: ChainName,
  reader: TimedReader,
  arrived: Arrived,
  store: RangeStore | undefined,
): Promise<TransitBurn[]> {
  const { domain, logRange } = CHAINS[name];
  const head = await reader.head();
  const first = head > WINDOW[name] ? head - WINDOW[name] : 0n;
  const ranges: [bigint, bigint][] = [];
  for (let from = first - (first % logRange); from <= head; from += logRange)
    ranges.push([from, from + logRange - 1n < head ? from + logRange - 1n : head]);
  const burns = (
    await inBatches(ranges, PARALLEL_READS, (range) => readRange(name, reader, range, head, store))
  ).flat();
  const answers = await Promise.all(burns.map(async (burn) => ({ burn, arrived: await arrived(domain, burn.tx) })));
  if (answers.some(({ arrived: answer }) => answer === undefined)) throw new Error('arrival unknown');
  const waiting = answers.flatMap(({ burn, arrived: answer }) => (answer === false ? [burn] : []));
  return Promise.all(
    waiting.map(async ({ tx, amount, block, customerId }) => ({
      tx,
      domain,
      amount,
      time: await reader.time(block),
      ...(customerId !== undefined && { customerId }),
    })),
  );
}

export async function readTransit(
  readers: Record<ChainName, TimedReader>,
  arrived: Arrived,
  store?: RangeStore,
): Promise<Transit> {
  const names = Object.keys(readers) as ChainName[];
  const results = await Promise.allSettled(names.map((name) => unarrived(name, readers[name], arrived, store)));
  return {
    burns: results.flatMap((result) => (result.status === 'fulfilled' ? result.value : [])),
    failed: results.flatMap((result, i) =>
      result.status === 'rejected' ? [CHAINS[names[i] ?? 'ethereum-sepolia'].domain] : [],
    ),
  };
}
