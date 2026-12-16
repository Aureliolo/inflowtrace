import { CHAINS, STELLAR_DOMAIN, chainOfDomain } from '../burn/chains.ts';
import { IRIS_SANDBOX, attestationUrl, type FetchFn } from '../relayer/attestation.ts';
import { chainLabel } from '../recovery/format.ts';
import type { ChainLink, DeskItem } from '../demo/demo.ts';

export type IrisQuery = { nonce: string } | { transactionHash: string };

export interface IrisHit {
  sourceTxHash?: string;
  destinationMintTxHash?: string;
  destinationDomain?: number;
}

export type IrisLookup = (domain: number, query: IrisQuery) => Promise<IrisHit | undefined>;

const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' && value !== '0x' ? value : undefined);

/**
 * Circle CCTP V2, "Get messages": GET /v2/messages/{sourceDomainId} with either transactionHash or nonce.
 * The body holds a top-level sourceTxHash and messages[] with destinationMintTxHash and decodedMessage.destinationDomain.
 * Iris sends CORS headers, so the page calls it directly. Any failure reads as "not found yet".
 */
export function irisLookup(fetchFn: FetchFn, baseUrl: string = IRIS_SANDBOX): IrisLookup {
  return async (domain, query) => {
    try {
      const url = 'nonce' in query ? `${baseUrl}/v2/messages/${String(domain)}?nonce=${query.nonce}` : attestationUrl(domain, query.transactionHash, baseUrl);
      const response = await fetchFn(url);
      if (!response.ok) return undefined;
      const body = (await response.json()) as { sourceTxHash?: unknown; messages?: unknown } | null;
      const first = (Array.isArray(body?.messages) ? body.messages[0] : undefined) as { destinationMintTxHash?: unknown; decodedMessage?: { destinationDomain?: unknown } | null } | undefined;
      const destination = Number(first?.decodedMessage?.destinationDomain);
      const hit: IrisHit = {};
      const source = str(body?.sourceTxHash);
      const mint = str(first?.destinationMintTxHash);
      if (source) hit.sourceTxHash = source;
      if (mint) hit.destinationMintTxHash = mint;
      if (Number.isInteger(destination)) hit.destinationDomain = destination;
      return source || mint ? hit : undefined;
    } catch {
      return undefined;
    }
  };
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Remembers answers that cannot change, so a refresh asks Iris only about what it has not seen. A burn is final once found. A refund waits for its mint. */
export function cachedLookup(inner: IrisLookup, store: KeyValueStore): IrisLookup {
  return async (domain, query) => {
    const key = `iris:${String(domain)}:${JSON.stringify(query)}`;
    const kept = store.getItem(key);
    if (kept !== null) return JSON.parse(kept) as IrisHit;
    const hit = await inner(domain, query);
    if (hit && ('nonce' in query || hit.destinationMintTxHash !== undefined)) store.setItem(key, JSON.stringify(hit));
    return hit;
  };
}

const NOT_FOUND = 'not found yet';

/** Adds the source burn of each arrival and the receive of each refund on the source chain, as far as Iris knows them. */
export async function addSourceLinks(items: readonly DeskItem[], lookup: IrisLookup): Promise<DeskItem[]> {
  return Promise.all(
    items.map(async (item): Promise<DeskItem> => {
      const { chain } = item.deposit;
      const cctp = chain?.cctp;
      if (!cctp || item.links.length === 0) return item;
      const front: ChainLink[] = [];
      const back: ChainLink[] = [];
      if (cctp.burnTx === undefined) {
        const hit = await lookup(cctp.sourceDomain, { nonce: cctp.nonce });
        const source = chainOfDomain(cctp.sourceDomain);
        const burn = hit?.sourceTxHash;
        front.push(burn === undefined ? { label: 'Source burn', value: NOT_FOUND } : { label: `Burn on ${chainLabel(cctp.sourceDomain)}`, value: burn, ...(source !== undefined && { url: CHAINS[source].explorer + burn }) });
      }
      if (chain.settled?.kind === 'refund') {
        const hit = await lookup(STELLAR_DOMAIN, { transactionHash: chain.settled.txHash });
        const mint = hit?.destinationMintTxHash;
        const target = chainOfDomain(hit?.destinationDomain ?? cctp.sourceDomain);
        back.push(mint === undefined ? { label: 'Refund receive', value: NOT_FOUND } : { label: `Refund receive on ${chainLabel(hit?.destinationDomain ?? cctp.sourceDomain)}`, value: mint, ...(target !== undefined && { url: CHAINS[target].explorer + mint }) });
      }
      return { ...item, links: [...front, ...item.links, ...back] };
    }),
  );
}
