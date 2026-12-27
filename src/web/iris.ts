import { CHAINS, STELLAR_DOMAIN, chainOfDomain } from '../burn/chains.ts';
import { IRIS_SANDBOX, attestationUrl, type FetchFn } from '../relayer/attestation.ts';
import { chainLabel } from '../recovery/format.ts';
import type { ChainLink, DeskItem } from '../desk/items.ts';
import { cachePut } from './cache.ts';
import { wait } from './retry.ts';
import type { Deposit } from '../recovery/types.ts';

type IrisQuery = { nonce: string } | { transactionHash: string };

interface IrisHit {
  sourceTxHash?: string;
  destinationMintTxHash?: string;
  destinationDomain?: number;
  nonce?: string;
}

export type IrisLookup = (domain: number, query: IrisQuery) => Promise<IrisHit | undefined>;

export class IrisUnavailable extends Error {
  override name = 'IrisUnavailable';
}

const BACKOFF_MS = [600, 1800];
const PARALLEL_LOOKUPS = 3;

const isTimeout = (error: unknown): boolean => error instanceof Error && error.name === 'TimeoutError';

function slotQueue(limit = PARALLEL_LOOKUPS): <T>(run: () => Promise<T>) => Promise<T> {
  let open = 0;
  const queue: (() => void)[] = [];
  return async (run) => {
    if (open >= limit) await new Promise<void>((resolve) => queue.push(resolve));
    open += 1;
    try {
      return await run();
    } finally {
      open -= 1;
      queue.shift()?.();
    }
  };
}

// A rate-limited Iris answers 429 without CORS headers, so the browser reports a thrown fetch and no status.
export function pacedFetch<A extends unknown[], R extends { status: number }>(
  fetchFn: (...args: A) => Promise<R>,
  {
    limit = PARALLEL_LOOKUPS,
    waits = BACKOFF_MS,
    retryTimeouts = true,
    stopped = () => false,
    queue = slotQueue(limit),
  }: {
    limit?: number;
    waits?: readonly number[];
    retryTimeouts?: boolean | 'once';
    stopped?: () => boolean;
    queue?: ReturnType<typeof slotQueue>;
  } = {},
): (...args: A) => Promise<R> {
  const timeoutEnds = (attempt: number): boolean =>
    retryTimeouts === false || (retryTimeouts === 'once' && attempt > 0);
  return (...args) =>
    queue(async () => {
      for (let attempt = 0; ; attempt += 1) {
        if (stopped()) throw new IrisUnavailable('Circle has not answered');
        const delay = waits[attempt];
        try {
          const response = await fetchFn(...args);
          if (response.status !== 429 || delay === undefined) return response;
        } catch (error) {
          if (delay === undefined || stopped() || (timeoutEnds(attempt) && isTimeout(error))) throw error;
        }
        await wait(delay);
      }
    });
}

export interface Circle {
  silent: () => boolean;
  renew: () => void;
}

const GIVE_UP_AFTER = 3;

export function circleLine(): { queue: ReturnType<typeof slotQueue>; unanswered: number; failures: number } {
  return { queue: slotQueue(), unanswered: 0, failures: 0 };
}

// Circle is given up after three failures with no answer between them, and the reads still queued are not sent.
export function circleFetch<R extends { status: number }>(
  fetchFn: (url: string) => Promise<R>,
  waits?: readonly number[],
  line = circleLine(),
): Circle & { fetch: (url: string) => Promise<R> } {
  let silent = false;
  let renewedAt = line.failures;
  const failed = (): void => {
    line.unanswered += 1;
    line.failures += 1;
  };
  const heard = async (url: string): Promise<R> => {
    try {
      const response = await fetchFn(url);
      if (response.status !== 429) line.unanswered = 0;
      return response;
    } catch (error) {
      if (isTimeout(error)) failed();
      throw error;
    }
  };
  const paced = pacedFetch(heard, {
    retryTimeouts: 'once',
    stopped: () => {
      silent ||= line.unanswered >= GIVE_UP_AFTER && line.failures > renewedAt;
      return silent;
    },
    queue: line.queue,
    ...(waits && { waits }),
  });
  return {
    fetch: async (url) => {
      try {
        const response = await paced(url);
        if (response.status === 429) {
          failed();
          line.unanswered = Math.max(line.unanswered, GIVE_UP_AFTER);
          silent = true;
        }
        return response;
      } catch (error) {
        if (!isTimeout(error) && !(error instanceof IrisUnavailable)) failed();
        silent ||= line.unanswered >= GIVE_UP_AFTER;
        throw error;
      }
    },
    silent: () => silent,
    renew: () => {
      silent = false;
      renewedAt = line.failures;
    },
  };
}

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' && value !== '0x' ? value : undefined;

// Circle CCTP V2 "Get messages": GET /v2/messages/{sourceDomainId} by transactionHash or nonce. Iris sends CORS headers.
export function irisLookup(fetchFn: FetchFn, baseUrl: string = IRIS_SANDBOX): IrisLookup {
  return async (domain, query) => {
    try {
      const url =
        'nonce' in query
          ? `${baseUrl}/v2/messages/${String(domain)}?nonce=${query.nonce}`
          : attestationUrl(domain, query.transactionHash, baseUrl);
      const response = await fetchFn(url);
      if (response.status === 404) return undefined;
      if (!response.ok) throw new IrisUnavailable(`Iris answered ${String(response.status)}`);
      const body = (await response.json()) as { sourceTxHash?: unknown; messages?: unknown } | null;
      const first = (Array.isArray(body?.messages) ? body.messages[0] : undefined) as
        | {
            eventNonce?: unknown;
            destinationMintTxHash?: unknown;
            decodedMessage?: { destinationDomain?: unknown } | null;
          }
        | undefined;
      const destination = Number(first?.decodedMessage?.destinationDomain);
      const hit: IrisHit = {};
      const source = str(body?.sourceTxHash);
      const mint = str(first?.destinationMintTxHash);
      if (source) hit.sourceTxHash = source;
      if (mint) hit.destinationMintTxHash = mint;
      if (Number.isInteger(destination)) hit.destinationDomain = destination;
      const nonce = 'transactionHash' in query ? str(first?.eventNonce) : undefined;
      if (nonce) hit.nonce = nonce;
      return source || mint || nonce ? hit : undefined;
    } catch (error) {
      throw error instanceof IrisUnavailable
        ? error
        : new IrisUnavailable(error instanceof Error ? error.message : 'Iris did not answer');
    }
  };
}

export async function withBurn(deposit: Deposit, lookup: IrisLookup): Promise<Deposit> {
  const { chain } = deposit;
  const cctp = chain?.cctp;
  if (!cctp || cctp.burnTx !== undefined) return deposit;
  const hit = await lookup(cctp.sourceDomain, { nonce: cctp.nonce }).catch(() => undefined);
  const burnTx = hit?.sourceTxHash;
  return burnTx === undefined ? deposit : { ...deposit, chain: { ...chain, cctp: { ...cctp, burnTx } } };
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function cachedLookup(inner: IrisLookup, store: KeyValueStore): IrisLookup {
  const asking = new Map<string, Promise<IrisHit | undefined>>();
  return (domain, query) => {
    const key = `iris:${String(domain)}:${JSON.stringify(query)}`;
    const kept = store.getItem(key);
    if (kept !== null) return Promise.resolve(JSON.parse(kept) as IrisHit);
    const running =
      asking.get(key) ??
      inner(domain, query)
        .then((hit) => {
          if (hit && ('nonce' in query || hit.destinationMintTxHash !== undefined))
            cachePut(store, key, JSON.stringify(hit));
          return hit;
        })
        .finally(() => asking.delete(key));
    asking.set(key, running);
    return running;
  };
}

type Known = { hit: IrisHit | undefined } | undefined;

const attempt = async (lookup: IrisLookup, domain: number, query: IrisQuery): Promise<Known> => {
  try {
    return { hit: await lookup(domain, query) };
  } catch {
    return undefined;
  }
};

const burnsKnown = (items: readonly DeskItem[]): Set<string> =>
  new Set(
    items.flatMap((item) =>
      item.links.flatMap((link) => (link.label.startsWith('Sent from ') ? link.value.toLowerCase() : [])),
    ),
  );

const messageKey = (domain: number, nonce: string): string => `${String(domain)}:${nonce.toLowerCase()}`;

const bare = (tx: string): string => tx.toLowerCase().replace(/^0x/, '');

const keysOfBurns = new WeakMap<IrisLookup, Map<string, string>>();

export function arrivedVia(
  items: readonly DeskItem[],
  lookup: IrisLookup,
): (domain: number, tx: string) => Promise<boolean | undefined> {
  const known = burnsKnown(items);
  const booked = new Set(
    items.flatMap(({ deposit }) => {
      const cctp = deposit.chain?.cctp;
      return [bare(deposit.txHash), ...(cctp ? [messageKey(cctp.sourceDomain, cctp.nonce)] : [])];
    }),
  );
  const keys = keysOfBurns.get(lookup) ?? new Map<string, string>();
  keysOfBurns.set(lookup, keys);
  return async (domain, tx) => {
    const burn = tx.toLowerCase();
    if (known.has(burn) || booked.has(keys.get(burn) ?? '')) return true;
    const answer = await attempt(lookup, domain, { transactionHash: tx });
    if (answer === undefined) return undefined;
    const nonce = answer.hit?.nonce;
    if (nonce !== undefined) keys.set(burn, messageKey(domain, nonce));
    return booked.has(keys.get(burn) ?? '') || booked.has(bare(answer.hit?.destinationMintTxHash ?? ''));
  };
}

const NOT_FOUND = 'not found yet';

export async function addSourceLinks(items: readonly DeskItem[], lookup: IrisLookup): Promise<DeskItem[]> {
  return Promise.all(
    items.map(async (item): Promise<DeskItem> => {
      const { chain } = item.deposit;
      const cctp = chain?.cctp;
      if (!cctp || cctp.sourceDomain === STELLAR_DOMAIN || item.links.length === 0) return item;
      const front: ChainLink[] = [];
      const back: ChainLink[] = [];
      if (cctp.burnTx === undefined) {
        const answer = await attempt(lookup, cctp.sourceDomain, { nonce: cctp.nonce });
        const source = chainOfDomain(cctp.sourceDomain);
        const burn = answer?.hit?.sourceTxHash;
        if (answer)
          front.push(
            burn === undefined
              ? { label: 'Sending transaction', value: NOT_FOUND }
              : {
                  label: `Sent from ${chainLabel(cctp.sourceDomain)}`,
                  value: burn,
                  ...(source !== undefined && { url: CHAINS[source].explorer + burn }),
                },
          );
      }
      if (chain.settled?.kind === 'refund') {
        const answer = await attempt(lookup, STELLAR_DOMAIN, { transactionHash: chain.settled.txHash });
        const hit = answer?.hit;
        const mint = hit?.destinationMintTxHash;
        const target = chainOfDomain(hit?.destinationDomain ?? cctp.sourceDomain);
        if (answer)
          back.push(
            mint === undefined
              ? { label: 'Refund receive', value: NOT_FOUND }
              : {
                  label: `Refund receive on ${chainLabel(hit?.destinationDomain ?? cctp.sourceDomain)}`,
                  value: mint,
                  ...(target !== undefined && { url: CHAINS[target].explorer + mint }),
                },
          );
      }
      return { ...item, links: [...front, ...item.links, ...back] };
    }),
  );
}
