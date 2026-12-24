import { STELLAR_DOMAIN } from '../burn/chains.ts';
import { depositFactoriesOf } from '../deploy/record.ts';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import { depositKey } from '../scan/decisions.ts';
import { formatUsdc } from '../recovery/usdc.ts';
import { parseCctpMessage, type CctpMessage } from '../scan/message.ts';
import { rpcCall, type RpcFetch } from '../scan/rpc.ts';
import { bookedArrivals, depositsFrom, filters, type RawEvent } from '../scan/scan.ts';
import type { WatchWiring } from '../watch/wiring.ts';
import type { WebConfig } from '../web/config.ts';
import { approvalEvents, eventsOf, originOf, settlementEvents, type WebhookEvent } from '../webhook/events.ts';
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
  amount?: string;
  eventId?: string;
}

const originKey = (sourceDomain: number, nonce: string): string => `origin:${String(sourceDomain)}:${nonce}`;

async function recall<T>(notes: Notes, key: string): Promise<T | undefined> {
  const found = await notes.pending(key);
  return found ? (JSON.parse(found) as T) : undefined;
}

const keep = (notes: Notes, key: string, value: unknown): Promise<void> => notes.remember(key, JSON.stringify(value));
const keepChanged = async (notes: Notes, key: string, value: unknown): Promise<void> => {
  if ((await notes.pending(key)) !== JSON.stringify(value)) await keep(notes, key, value);
};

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
          const parsed = parseCctpMessage(message, receiver);
          if (parsed) {
            const { sourceDomain, nonce, sender, hookLength } = parsed;
            const sourceTx = burns.get(hex(message));
            await keepChanged(notes, originKey(sourceDomain, nonce), { sender, hookLength, sourceTx }).catch(
              (error: unknown) => {
                console.log(`origin: ${error instanceof Error ? error.name : 'Error'}`);
              },
            );
          }
          return client.receive(message, attestation);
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
  const booked = bookedArrivals(read.events, target.receiver);
  const receivedBy = async (eventId: string): Promise<CctpMessage | undefined> => {
    const arrival = booked.get(eventId);
    if (!arrival || arrival.sourceDomain === STELLAR_DOMAIN) return undefined;
    const origin = await recall<Origin>(notes, originKey(arrival.sourceDomain, arrival.nonce));
    const message = { ...arrival, sender: origin?.sender ?? '', hookLength: origin?.hookLength };
    return message as CctpMessage;
  };
  const noFacts = () => Promise.resolve({ memo: null, message: undefined, source: '' });
  const { deposits, settlements, decisions } = await depositsFrom(read.events, target, noFacts, receivedBy);

  const inWindow = new Set<string>();
  let { seen } = watch;
  for (const deposit of deposits) {
    const { txHash, sender, chain } = deposit;
    const key = depositKey(deposit);
    inWindow.add(key);
    if (chain.ledger <= watch.seen) continue;
    const arrived = { txHash, sender, amount: formatUsdc(deposit.amount), eventId: chain.eventId };
    await keep(notes, `arrived:${key}`, arrived);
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
  const recalled = async (key: string) => {
    const [first = '', nonce] = key.split(':');
    const sourceDomain = nonce === undefined ? STELLAR_DOMAIN : Number(first);
    const arrived = await recall<Arrived>(notes, `arrived:${key}`);
    const origin = nonce === undefined ? undefined : await recall<Origin>(notes, originKey(sourceDomain, nonce));
    // A plain transfer is keyed by its own transaction, so its hash is known even without a note.
    const txHash = arrived?.txHash ?? (nonce === undefined ? key : undefined);
    const from = originOf({
      txHash,
      sender: [arrived?.sender, origin?.sender].find(Boolean) ?? '',
      sourceChain: sourceDomain,
    });
    return {
      arrived,
      base: { ...(txHash !== undefined && { txHash }), ...source },
      origin: { ...from, ...(origin?.sourceTx !== undefined && { sourceTx: origin.sourceTx }) },
    };
  };
  // A settlement or an approval can come days after its deposit, which by then has left the window.
  const late = await Promise.all([
    ...[...settlements]
      .filter(([key, settled]) => settled.kind !== 'payout' && !inWindow.has(key))
      .map(async ([key, settled]) => {
        const { base, origin } = await recalled(key);
        const amount = settled.amount !== undefined && { amount: formatUsdc(settled.amount) };
        return settlementEvents(settled, settled.at ?? 0, { ...base, ...amount }, origin, key);
      }),
    ...[...decisions]
      .filter(([key]) => !inWindow.has(key) && !settlements.has(key))
      .map(async ([key, list]) => {
        const { arrived, base, origin } = await recalled(key);
        const amount = arrived?.amount !== undefined && { amount: arrived.amount };
        const id = key.includes(':') ? key : (arrived?.eventId ?? key);
        return approvalEvents(list, 0, { ...base, ...amount }, origin, id);
      }),
  ]);
  return [...eventsOf(await traced(items, notes), source), ...late.flat()];
}
