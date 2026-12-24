import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { STELLAR_DOMAIN } from '../burn/chains.ts';
import { depositFactoriesOf } from '../deploy/record.ts';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import { formatUsdc } from '../recovery/usdc.ts';
import { parseCctpMessage, type CctpMessage } from '../scan/message.ts';
import { rpcCall, type RpcFetch } from '../scan/rpc.ts';
import { depositsFrom, filters, type RawEvent } from '../scan/scan.ts';
import type { WatchWiring } from '../watch/wiring.ts';
import type { WebConfig } from '../web/config.ts';
import { eventsOf, originOf, settlementEvents, type WebhookEvent } from '../webhook/events.ts';
import type { Gate } from './send-lock.ts';
import { STRAY_SCAN_LEDGERS } from './strays.ts';

export type Notes = Pick<Gate, 'pending' | 'remember'>;

// getEvents returns at most 10000 events in one call.
const LIMIT = 10_000;
const SLACK_LEDGERS = 720;

type Origin = Pick<CctpMessage, 'sender' | 'hookLength'> & { sourceTx?: string };

interface Arrived {
  txHash: string;
  sender: string;
}

const originKey = (sourceDomain: number, nonce: string): string => `origin:${String(sourceDomain)}:${nonce}`;

async function recall<T>(notes: Notes, key: string): Promise<T | undefined> {
  const found = await notes.pending(key);
  return found ? (JSON.parse(found) as T) : undefined;
}

const keep = (notes: Notes, key: string, value: unknown): Promise<void> => notes.remember(key, JSON.stringify(value));

export function noting<T extends Pick<WatchWiring, 'attestOnce' | 'receiveClient'>>(
  wiring: T,
  notes: Notes,
  receiver: string,
): T {
  const burns = new Map<string, string>();
  const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
  return {
    ...wiring,
    attestOnce: async (chain, burnTx) => {
      const attested = await wiring.attestOnce(chain, burnTx);
      for (const { message } of attested?.attestations ?? []) burns.set(message.slice(2).toLowerCase(), burnTx);
      return attested;
    },
    receiveClient: () => {
      const client = wiring.receiveClient();
      return {
        receive: async (message, attestation) => {
          const done = await client.receive(message, attestation);
          const parsed = parseCctpMessage(message, receiver);
          if (parsed) {
            const { sourceDomain, nonce, sender, hookLength } = parsed;
            const sourceTx = burns.get(hex(message));
            await keep(notes, originKey(sourceDomain, nonce), { sender, hookLength, sourceTx }).catch(
              (error: unknown) => {
                console.log(`origin: ${error instanceof Error ? error.name : 'Error'}`);
              },
            );
          }
          return done;
        },
      };
    },
  };
}

export async function traced(items: readonly DeskItem[], notes: Notes): Promise<DeskItem[]> {
  return Promise.all(
    items.map(async (item) => {
      const { chain } = item.deposit;
      if (item.status !== 'stray' || !chain?.cctp) return item;
      const origin = await recall<Origin>(notes, originKey(chain.cctp.sourceDomain, chain.cctp.nonce));
      if (origin?.sourceTx === undefined) return item;
      const cctp = { ...chain.cctp, burnTx: origin.sourceTx };
      return { ...item, deposit: { ...item.deposit, chain: { ...chain, cctp } } };
    }),
  );
}

function arrivalOf(event: RawEvent): { sourceDomain: number; nonce: string } {
  const data = scValToNative(xdr.ScVal.fromXdr(event.value, 'base64')) as { source_domain: number; nonce: Uint8Array };
  return { sourceDomain: data.source_domain, nonce: `0x${Buffer.from(data.nonce).toString('hex')}` };
}

export async function treasuryEvents(
  config: WebConfig,
  notes: Notes,
  fetchFn: RpcFetch,
  rpcUrl: string,
): Promise<WebhookEvent[]> {
  const { deployments, customers, treasury } = config;
  const target = {
    rpcUrl,
    usdc: deployments.usdc,
    treasury: deployments.treasury.id,
    receiver: deployments.receiver.id,
  };
  const watchKey = `watch:${target.treasury}`;
  const watch = await recall<{ from: number; seen: number }>(notes, watchKey);
  if (!watch) {
    const { latestLedger } = (await rpcCall(fetchFn, rpcUrl, 'getHealth')) as { latestLedger: number };
    await keep(notes, watchKey, { from: latestLedger, seen: latestLedger - 1 });
    return [];
  }
  let read: { events: RawEvent[]; latestLedger: number };
  try {
    read = (await rpcCall(fetchFn, rpcUrl, 'getEvents', {
      startLedger: watch.from,
      filters: filters(target),
      pagination: { limit: LIMIT },
    })) as typeof read;
  } catch (error) {
    // The RPC drops old ledgers, so after a long stop the watch starts again from the newest one.
    if (error instanceof Error && error.message.includes('ledger range')) await notes.remember(watchKey, '');
    throw error;
  }
  const arrivals = new Map(
    read.events
      .filter((event) => event.contractId === target.receiver)
      .map((event) => [event.txHash, arrivalOf(event)]),
  );
  const { deposits, settlements } = await depositsFrom(read.events, target, async (hash) => {
    const arrival = arrivals.get(hash);
    if (!arrival || arrival.sourceDomain === STELLAR_DOMAIN) return { memo: null, message: undefined, source: '' };
    const origin = await recall<Origin>(notes, originKey(arrival.sourceDomain, arrival.nonce));
    const message = { ...arrival, sender: origin?.sender ?? '', hookLength: origin?.hookLength };
    return { memo: null, message: message as CctpMessage, source: '' };
  });

  const inWindow = new Set<string>();
  let { seen } = watch;
  for (const { txHash, sender, chain } of deposits) {
    if (!chain.cctp) continue;
    const key = `${String(chain.cctp.sourceDomain)}:${chain.cctp.nonce}`;
    inWindow.add(key);
    if (chain.ledger <= watch.seen) continue;
    await keep(notes, `arrived:${key}`, { txHash, sender });
    seen = Math.max(seen, chain.ledger);
  }
  const from =
    read.latestLedger - watch.from > STRAY_SCAN_LEDGERS + SLACK_LEDGERS
      ? read.latestLedger - STRAY_SCAN_LEDGERS
      : watch.from;
  if (from !== watch.from || seen !== watch.seen) await keep(notes, watchKey, { from, seen });

  const source = { treasury: target.treasury, network: deployments.network };
  const items = deskItems({
    deposits,
    records: [],
    customers,
    treasury,
    depositFactories: depositFactoriesOf(deployments),
  });
  // A settlement can come days after its deposit, which by then has left the window.
  const late = await Promise.all(
    [...settlements]
      .filter(([key, settled]) => settled.kind !== 'payout' && !inWindow.has(key))
      .map(async ([key, settled]) => {
        const [domain = '', nonce = ''] = key.split(':');
        const sourceDomain = Number(domain);
        const arrived = await recall<Arrived>(notes, `arrived:${key}`);
        const origin = await recall<Origin>(notes, originKey(sourceDomain, nonce));
        const known = arrived && { ...arrived, sender: arrived.sender || (origin?.sender ?? '') };
        const base = {
          ...(known && { txHash: known.txHash }),
          ...(settled.amount !== undefined && { amount: formatUsdc(settled.amount) }),
          ...source,
        };
        const from = originOf({
          txHash: known?.txHash,
          sender: known?.sender ?? origin?.sender ?? '',
          sourceChain: sourceDomain,
        });
        return settlementEvents(settled, settled.at ?? 0, base, {
          ...from,
          ...(origin?.sourceTx !== undefined && { sourceTx: origin.sourceTx }),
        });
      }),
  );
  return [...eventsOf(await traced(items, notes), source), ...late.flat()];
}
