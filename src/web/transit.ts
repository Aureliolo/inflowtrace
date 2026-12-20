import { fallback, http, type Hex, type Transport } from 'viem';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import type { TimedReader } from '../watch/reader.ts';

export interface TransitBurn {
  tx: Hex;
  domain: number;
  amount: bigint;
  customerId?: bigint;
  time: number;
}

export interface Transit {
  burns: readonly TransitBurn[];
  failed: readonly number[];
}

export const DELAYED_AFTER = 30 * 60;
const WINDOW: Record<ChainName, bigint> = { 'ethereum-sepolia': 3600n, 'base-sepolia': 12_000n };
export const BASE_WINDOW_MINUTES = 40;
const PARALLEL_READS = 2;
const RETRY_WAIT_MS = 400;
const PUBLIC_RPC: Record<ChainName, string> = { 'ethereum-sepolia': 'https://ethereum-sepolia-rpc.publicnode.com', 'base-sepolia': 'https://base-sepolia-rpc.publicnode.com' };

// viem sleeps for a server's Retry-After, which can be hours, so the header is dropped and its own backoff applies.
const withoutRetryAfter = (base: typeof fetch | undefined): typeof fetch => async (input, init) => {
  const response = await (base ?? fetch)(input, init);
  if (!response.headers.has('Retry-After')) return response;
  const headers = new Headers(response.headers);
  headers.delete('Retry-After');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

export const sourceTransport = (name: ChainName, tuning: { fetchFn?: typeof fetch; retryDelay?: number } = {}): Transport => {
  const options = { timeout: 4000, retryCount: 1, retryDelay: tuning.retryDelay ?? RETRY_WAIT_MS, fetchFn: withoutRetryAfter(tuning.fetchFn) };
  return fallback([http(PUBLIC_RPC[name], options), http(undefined, options)], { retryCount: 0 });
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

async function inBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += PARALLEL_READS) out.push(...(await Promise.all(items.slice(i, i + PARALLEL_READS).map(run))));
  return out;
}

async function unarrived(name: ChainName, reader: TimedReader, arrived: (domain: number, tx: Hex) => Promise<boolean>): Promise<TransitBurn[]> {
  const { domain, logRange } = CHAINS[name];
  const head = await reader.head();
  const start = head > WINDOW[name] ? head - WINDOW[name] : 0n;
  const ranges: [bigint, bigint][] = [];
  for (let from = start; from <= head; from += logRange) ranges.push([from, from + logRange - 1n < head ? from + logRange - 1n : head]);
  const burns = (await inBatches(ranges, ([from, to]) => retryOnce(() => reader.burns(from, to)))).flat();
  const waiting = (await Promise.all(burns.map(async (burn) => ((await arrived(domain, burn.tx)) ? undefined : burn)))).filter((burn) => burn !== undefined);
  return Promise.all(waiting.map(async ({ tx, amount, block, customerId }) => ({ tx, domain, amount, time: await reader.time(block), ...(customerId !== undefined && { customerId }) })));
}

export async function readTransit(readers: Record<ChainName, TimedReader>, arrived: (domain: number, tx: Hex) => Promise<boolean>): Promise<Transit> {
  const names = Object.keys(readers) as ChainName[];
  const results = await Promise.allSettled(names.map((name) => unarrived(name, readers[name], arrived)));
  return {
    burns: results.flatMap((result) => (result.status === 'fulfilled' ? result.value : [])),
    failed: results.flatMap((result, i) => (result.status === 'rejected' ? [CHAINS[names[i] ?? 'ethereum-sepolia'].domain] : [])),
  };
}
