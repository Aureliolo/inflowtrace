import { fallback, http, numberToHex, type Hex, type Transport } from 'viem';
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
const restUntil = new Map<string, number>();
if (typeof window !== 'undefined')
  window.addEventListener('online', () => {
    restUntil.clear();
  });
const resting = (url: string): number => Number(Date.now() < (restUntil.get(url) ?? 0));

// A browser reports an unresolved name or a refused connection as a TypeError, and a timeout aborts the signal.
const restingOnFailure =
  (url: string, base: typeof fetch): typeof fetch =>
  async (input, init) => {
    try {
      const response = await base(input, init);
      restUntil.delete(url);
      return response;
    } catch (error) {
      if (error instanceof TypeError || init?.signal?.aborted) restUntil.set(url, Date.now() + DEAD_FOR_MS);
      throw error;
    }
  };

const MAX_SPANS = 20;
const PARALLEL_SPANS = 4;
const inSpans =
  (transport: Transport, span: bigint): Transport =>
  (args) => {
    const inner = transport(args);
    const request: typeof inner.request = async (body, options) => {
      const call = body as { method: string; params: [{ fromBlock: Hex; toBlock: Hex }] };
      if (call.method !== 'eth_getLogs') return inner.request(body, options);
      const [filter] = call.params;
      const last = BigInt(filter.toBlock);
      const spans: [bigint, bigint][] = [];
      for (let from = BigInt(filter.fromBlock); from <= last; from += span) {
        if (spans.length === MAX_SPANS) throw new Error('block range too wide for this address');
        spans.push([from, from + span - 1n < last ? from + span - 1n : last]);
      }
      const pages = await inBatches(spans, PARALLEL_SPANS, async ([from, to]): Promise<unknown> => {
        const params = [{ ...filter, fromBlock: numberToHex(from), toBlock: numberToHex(to) }];
        return inner.request({ method: call.method, params }, options);
      });
      return (pages as unknown[][]).flat() as never;
    };
    return { ...inner, request };
  };

// Addresses that failed lately go last, so they are asked only when every other one has failed.
export const sourceTransports = (
  name: ChainName,
  tuning: { fetchFn?: typeof fetch; retryDelay?: number; timeout?: number } = {},
): Transport[] => {
  const chain: { rpc: string; backup?: string; defaultLogRange?: bigint } = CHAINS[name];
  const fallbackUrl = CHAINS[name].viemChain.rpcUrls.default.http[0];
  const options = {
    timeout: tuning.timeout ?? 4000,
    retryCount: 1,
    retryDelay: tuning.retryDelay ?? RETRY_WAIT_MS,
  };
  const fetchFn = withoutRetryAfter(tuning.fetchFn);
  return [chain.rpc, ...(chain.backup ? [chain.backup] : []), fallbackUrl]
    .toSorted((a, b) => resting(a) - resting(b))
    .map((url) => {
      const transport = http(url, { ...options, fetchFn: restingOnFailure(url, fetchFn) });
      return url === fallbackUrl && chain.defaultLogRange ? inSpans(transport, chain.defaultLogRange) : transport;
    });
};

export const sourceTransport =
  (name: ChainName, tuning?: Parameters<typeof sourceTransports>[1]): Transport =>
  (args) => {
    const ordered = () => fallback(sourceTransports(name, tuning), { retryCount: 0 })(args);
    return { ...ordered(), request: (...call) => ordered().request(...call) };
  };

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
