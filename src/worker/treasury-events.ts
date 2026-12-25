import { STELLAR_DOMAIN } from '../burn/chains.ts';
import { depositFactoriesOf } from '../deploy/record.ts';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import { formatUsdc } from '../recovery/usdc.ts';
import { parseCctpMessage, type CctpMessage } from '../scan/message.ts';
import { rpcCall, type RpcFetch } from '../scan/rpc.ts';
import { bookedArrivals, depositsFrom, filters, RETENTION_MARGIN, type RawEvent } from '../scan/scan.ts';
import type { WatchWiring } from '../watch/wiring.ts';
import type { WebConfig } from '../web/config.ts';
import { eventsOf, originOf, settlementEvents, type WebhookEvent } from '../webhook/events.ts';
import type { Gate } from './send-lock.ts';
import { STRAY_SCAN_LEDGERS } from './strays.ts';

export type Notes = Pick<Gate, 'pending' | 'remember' | 'pendingAll' | 'rememberAll'>;

// getEvents returns at most 10000 events in one call.
const LIMIT = 10_000;
const SLACK_LEDGERS = 720;
// One call looks at 10,000 ledgers at most, so this covers all the RPC keeps.
const READ_BUDGET = 14;

type Origin = Pick<CctpMessage, 'sender' | 'hookLength'> & { sourceTx?: string };

interface Arrived {
  txHash: string;
  sender: string;
}

const originKey = (sourceDomain: number, nonce: string): string => `origin:${String(sourceDomain)}:${nonce}`;

type Note = Pick<Notes, 'pending' | 'remember'>;

const parsed = (found: string | undefined): unknown => (found ? JSON.parse(found) : undefined);

// One call for any number of notes, since a Worker may make only so many in a run.
async function recallAll(notes: Notes, keys: readonly string[]): Promise<Map<string, string | undefined>> {
  const found = keys.length > 0 ? await notes.pendingAll(keys) : [];
  return new Map(keys.map((key, i) => [key, found[i]]));
}

const keep = (notes: Note, key: string, value: unknown): Promise<void> => notes.remember(key, JSON.stringify(value));
const keepChanged = async (notes: Note, key: string, value: unknown): Promise<void> => {
  if ((await notes.pending(key)) !== JSON.stringify(value)) await keep(notes, key, value);
};

export function noting<T extends Pick<WatchWiring, 'attestOnce' | 'receiveClient'>>(
  wiring: T,
  notes: Note,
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
          const sent = parseCctpMessage(message, receiver);
          if (sent) {
            const { sourceDomain, nonce, sender, hookLength } = sent;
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
  const keyOf = ({ status, deposit: { chain } }: DeskItem): string | undefined =>
    status === 'stray' && chain?.cctp ? originKey(chain.cctp.sourceDomain, chain.cctp.nonce) : undefined;
  const notesOf = await recallAll(
    notes,
    items.flatMap((item) => keyOf(item) ?? []),
  );
  return items.map((item) => {
    const { chain } = item.deposit;
    const key = keyOf(item);
    const sourceTx = key === undefined ? undefined : (parsed(notesOf.get(key)) as Origin | undefined)?.sourceTx;
    if (sourceTx === undefined || !chain?.cctp) return item;
    const cctp = { ...chain.cctp, burnTx: sourceTx };
    return { ...item, deposit: { ...item.deposit, chain: { ...chain, cctp } } };
  });
}

async function readOn(fetchFn: RpcFetch, rpcUrl: string, filter: object[], startLedger: number) {
  const events: RawEvent[] = [];
  let cursor: string | undefined;
  for (let left = READ_BUDGET; ; left -= 1) {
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
): Promise<WebhookEvent[]> {
  const { deployments, customers, treasury } = config;
  const target = {
    rpcUrl,
    usdc: deployments.usdc,
    treasury: deployments.treasury.id,
    receiver: deployments.receiver.id,
  };
  const watchKey = `watch:${target.treasury}`;
  const watch = parsed(await notes.pending(watchKey)) as
    { from: number; seen: number; until?: number; mark?: number } | undefined;
  const health = async () =>
    (await rpcCall(fetchFn, rpcUrl, 'getHealth')) as { latestLedger: number; oldestLedger: number };
  const startOver = async (latest: number): Promise<WebhookEvent[]> => {
    await keep(notes, watchKey, { from: latest, seen: latest - 1, mark: latest });
    return [];
  };
  if (!watch) return startOver((await health()).latestLedger);
  let start = watch.from;
  const readFrom = () => readOn(fetchFn, rpcUrl, filters(target), start);
  const read = await readFrom().catch(async (error: unknown) => {
    if (!(error instanceof Error && error.message.includes('ledger range'))) throw error;
    const { oldestLedger, latestLedger } = await health();
    if (latestLedger < start) return latestLedger;
    if (oldestLedger <= start) throw error;
    // The oldest ledger moves on between two calls.
    const next = oldestLedger + RETENTION_MARGIN;
    console.log(
      `main treasury events: the RPC no longer holds ledgers ${String(start)} to ${String(next - 1)}, so any event in them that was not sent is lost.`,
    );
    start = next;
    return readFrom();
  });
  if (typeof read === 'number') return startOver(read);
  const booked = bookedArrivals(read.events, target.receiver);
  const origins = await recallAll(
    notes,
    [...booked.values()]
      .filter(({ sourceDomain }) => sourceDomain !== STELLAR_DOMAIN)
      .map(({ sourceDomain, nonce }) => originKey(sourceDomain, nonce)),
  );
  const receivedBy = (eventId: string): Promise<CctpMessage | undefined> => {
    const arrival = booked.get(eventId);
    if (!arrival || arrival.sourceDomain === STELLAR_DOMAIN) return Promise.resolve(undefined);
    const origin = parsed(origins.get(originKey(arrival.sourceDomain, arrival.nonce))) as Origin | undefined;
    const message = { ...arrival, sender: origin?.sender ?? '', hookLength: origin?.hookLength };
    return Promise.resolve(message as CctpMessage);
  };
  const noFacts = () => Promise.resolve({ memo: null, message: undefined, source: '' });
  const { deposits, settlements } = await depositsFrom(read.events, target, noFacts, receivedBy);

  const inWindow = new Set<string>();
  const arrivals: [string, string][] = [];
  let { seen } = watch;
  for (const { txHash, sender, chain } of deposits) {
    if (!chain.cctp) continue;
    const key = `${String(chain.cctp.sourceDomain)}:${chain.cctp.nonce}`;
    inWindow.add(key);
    if (chain.ledger <= watch.seen) continue;
    arrivals.push([`arrived:${key}`, JSON.stringify({ txHash, sender })]);
    seen = Math.max(seen, chain.ledger);
  }
  if (arrivals.length > 0) await notes.rememberAll(arrivals);
  const { done, latestLedger } = read;
  const last = watch.mark ?? Math.min(latestLedger, start + STRAY_SCAN_LEDGERS);
  const paused = latestLedger - last > 2 * SLACK_LEDGERS;
  const marking = watch.mark === undefined || latestLedger - last >= SLACK_LEDGERS;
  const mark = done && marking ? latestLedger : watch.mark;
  const held = watch.until !== undefined && latestLedger < watch.until ? watch.until : undefined;
  const until = done ? (paused ? latestLedger + STRAY_SCAN_LEDGERS : held) : undefined;
  let from = start;
  if (!done) from = Math.max(start, read.readTo);
  else if (until === undefined && latestLedger - start > STRAY_SCAN_LEDGERS + SLACK_LEDGERS)
    from = latestLedger - STRAY_SCAN_LEDGERS;
  if (!done)
    console.log(
      `main treasury events: one run reads at most ${String(READ_BUDGET)} pages, so any event before ledger ${String(from)} that was not sent is lost.`,
    );
  else if (watch.until !== undefined && until === undefined)
    console.log(
      `main treasury events: the catch-up is over, so any event before ledger ${String(from)} that was not sent is lost.`,
    );
  if (from !== watch.from || seen !== watch.seen || until !== watch.until || mark !== watch.mark)
    await keep(notes, watchKey, { from, seen, until, mark });

  const source = { treasury: target.treasury, network: deployments.network };
  const items = deskItems({
    deposits,
    records: [],
    customers,
    treasury,
    depositFactories: depositFactoriesOf(deployments),
  });
  // A settlement can come days after its deposit, which by then has left the window.
  const gone = [...settlements]
    .filter(([key, settled]) => settled.kind !== 'payout' && !inWindow.has(key))
    .map(([key, settled]) => {
      const [domain = '', nonce = ''] = key.split(':');
      const sourceDomain = Number(domain);
      return { key, settled, sourceDomain, arrival: `arrived:${key}`, sent: originKey(sourceDomain, nonce) };
    });
  const notesOf = await recallAll(
    notes,
    gone.flatMap(({ arrival, sent }) => [arrival, sent]),
  );
  const late = gone.flatMap(({ key, settled, sourceDomain, arrival, sent }) => {
    const arrived = parsed(notesOf.get(arrival)) as Arrived | undefined;
    const origin = parsed(notesOf.get(sent)) as Origin | undefined;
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
    const withSource = { ...from, ...(origin?.sourceTx !== undefined && { sourceTx: origin.sourceTx }) };
    return settlementEvents(settled, settled.at ?? 0, base, withSource, key);
  });
  return [...eventsOf(await traced(items, notes), source), ...late];
}
