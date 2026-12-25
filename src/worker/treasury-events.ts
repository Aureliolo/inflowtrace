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
// One call looks at 10,000 ledgers at most, so this covers all the RPC keeps.
const READ_BUDGET = 14;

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

async function readOn(fetchFn: RpcFetch, rpcUrl: string, filter: object[], startLedger: number, requests: number) {
  const events: RawEvent[] = [];
  let cursor: string | undefined;
  for (let left = requests; ; left -= 1) {
    // The RPC refuses a start ledger together with a cursor.
    const page = (await rpcCall(fetchFn, rpcUrl, 'getEvents', {
      ...(cursor === undefined && { startLedger }),
      filters: filter,
      pagination: { limit: LIMIT, ...(cursor && { cursor }) },
    })) as { events: RawEvent[]; cursor: string; latestLedger: number };
    events.push(...page.events);
    const at = Number(BigInt(page.cursor.split('-')[0] ?? 0) >> 32n);
    const done = page.events.length < LIMIT && at >= page.latestLedger;
    if (done || left <= 1 || page.cursor === cursor)
      return { events, done, latestLedger: page.latestLedger, readTo: at };
    cursor = page.cursor;
  }
}

export async function treasuryEvents(
  config: WebConfig,
  notes: Notes,
  fetchFn: RpcFetch,
  rpcUrl: string,
  requests = READ_BUDGET,
): Promise<WebhookEvent[]> {
  const { deployments, customers, treasury } = config;
  const target = {
    rpcUrl,
    usdc: deployments.usdc,
    treasury: deployments.treasury.id,
    receiver: deployments.receiver.id,
  };
  const watchKey = `watch:${target.treasury}`;
  const watch = await recall<{ from: number; seen: number; until?: number }>(notes, watchKey);
  if (!watch) {
    const { latestLedger } = (await rpcCall(fetchFn, rpcUrl, 'getHealth')) as { latestLedger: number };
    await keep(notes, watchKey, { from: latestLedger, seen: latestLedger - 1 });
    return [];
  }
  let start = watch.from;
  const readFrom = () => readOn(fetchFn, rpcUrl, filters(target), start, requests);
  const read = await readFrom().catch(async (error: unknown) => {
    if (!(error instanceof Error && error.message.includes('ledger range'))) throw error;
    const { oldestLedger } = (await rpcCall(fetchFn, rpcUrl, 'getHealth')) as { oldestLedger: number };
    if (oldestLedger <= start) throw error;
    const unread = watch.until === undefined ? start : watch.until - STRAY_SCAN_LEDGERS + 1;
    if (oldestLedger > unread)
      console.log(
        `main treasury events: the RPC no longer holds ledgers ${String(unread)} to ${String(oldestLedger - 1)}, so any event in them that was not sent is lost.`,
      );
    start = oldestLedger;
    return readFrom();
  });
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
  const { done, latestLedger } = read;
  const paused = latestLedger - (watch.until ?? start + STRAY_SCAN_LEDGERS) > 2 * SLACK_LEDGERS;
  const held = watch.until !== undefined && latestLedger < watch.until ? watch.until : undefined;
  const until = done ? (paused ? latestLedger + STRAY_SCAN_LEDGERS : held) : undefined;
  let from = start;
  if (!done) from = Math.max(start, read.readTo);
  else if (until === undefined && latestLedger - start > STRAY_SCAN_LEDGERS + SLACK_LEDGERS)
    from = latestLedger - STRAY_SCAN_LEDGERS;
  if (from !== watch.from || seen !== watch.seen || until !== watch.until)
    await keep(notes, watchKey, { from, seen, until });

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
