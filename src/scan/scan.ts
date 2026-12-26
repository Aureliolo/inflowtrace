import {
  Address,
  FeeBumpTransaction,
  encodeMuxedContractAddress,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { STELLAR_DOMAIN } from '../burn/chains.ts';
import { FORWARDERS } from '../guard/check.ts';
import { inBatches } from '../in-batches.ts';
import type { ChainRecord, Deposit, Memo, RecordedDecision, Settled } from '../recovery/types.ts';
import { mintFrom, transferFrom, type Arrival } from '../relayer/arrival.ts';
import { depositKey, tallyEvent, withDecisions, type Tally } from './decisions.ts';
import { parseArrival, parsePaidOut, SETTLE_PARSERS } from './events.ts';
import { parseCctpMessage, type CctpMessage } from './message.ts';
import { rpcCall, type RpcFetch } from './rpc.ts';

const PAGE = 200;
// getEvents looks at no more than this many ledgers in one call.
const SPAN = 10_000;
const PARALLEL = 4;
// The oldest ledgers are dropped while a scan runs, so the default start keeps clear of them.
export const RETENTION_MARGIN = 100;

export interface ScanTarget {
  rpcUrl: string;
  usdc: string;
  treasury: string;
  receiver: string;
  fromLedger?: number | undefined;
  recentLedgers?: number | undefined;
  lookups?: Lookups | undefined;
}

export interface Lookups {
  first: string;
  max: number;
}

export type ScannedDeposit = Deposit & { readonly chain: ChainRecord };

export interface ScanResult {
  deposits: ScannedDeposit[];
  settlements: Map<string, Settled>;
  fromLedger: number;
  movedFrom?: number;
  latestLedger: number;
}

export interface RawEvent {
  id: string;
  contractId: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  topic: string[];
  value: string;
}

export interface TxFacts {
  memo: Memo | null;
  message: CctpMessage | undefined;
  source: string;
  unread?: true;
}

const scVal = (b64: string): xdr.ScVal => xdr.ScVal.fromXdr(b64, 'base64');

// The second topic names one field of the event. Contracts deployed earlier keep that field in the data.
const TOPIC_FIELDS = new Map<unknown, string>([
  ...['arrival', 'proposed', 'refunded', 'refunded_pq', 'credited', 'credited_pq', 'released'].map(
    (name) => [name, 'nonce'] as const,
  ),
  ['paid_out', 'deposit'],
  ['payout_proposed', 'deposit'],
  ['approver_added', 'approver'],
  ['approver_removed', 'approver'],
]);

function eventData([name, id]: readonly xdr.ScVal[], value: string): unknown {
  const data = scValToNative(scVal(value)) as object;
  const field = name && TOPIC_FIELDS.get(scValToNative(name));
  return field && id ? { ...data, [field]: scValToNative(id) as unknown } : data;
}

export function filters({ usdc, treasury, receiver }: ScanTarget): object[] {
  const symbol = nativeToScVal('transfer', { type: 'symbol' }).toXdr('base64');
  const mint = nativeToScVal('mint', { type: 'symbol' }).toXdr('base64');
  const arrival = nativeToScVal('arrival', { type: 'symbol' }).toXdr('base64');
  const address = (id: string): string => new Address(id).toScVal().toXdr('base64');
  return [
    { type: 'contract', contractIds: [usdc], topics: [[symbol, '*', address(treasury), '*']] },
    { type: 'contract', contractIds: [usdc], topics: [[symbol, address(receiver), '*', '*']] },
    // A CCTP mint straight to the treasury emits only a mint event, never a transfer.
    { type: 'contract', contractIds: [usdc], topics: [[mint, address(treasury), '*']] },
    { type: 'contract', contractIds: [treasury] },
    { type: 'contract', contractIds: [receiver], topics: [[arrival], [arrival, '*']] },
  ];
}

export async function fetchEvents(
  fetchFn: RpcFetch,
  rpcUrl: string,
  filter: object[],
  startLedger: number,
  latestLedger = startLedger,
): Promise<RawEvent[]> {
  const found = new Map<string, RawEvent>();
  const starts = [startLedger];
  for (let start = startLedger + SPAN; start <= latestLedger; start += SPAN) starts.push(start);
  const ranges = starts.map((from, i) => ({ from, to: starts[i + 1] }));
  await inBatches(ranges, PARALLEL, async ({ from, to }) => {
    let cursor: string | undefined;
    for (;;) {
      const pagination = { limit: PAGE, ...(cursor && { cursor }) };
      // The RPC refuses a ledger range together with a cursor.
      const params = {
        filters: filter,
        pagination,
        ...(cursor === undefined && { startLedger: from, ...(to !== undefined && { endLedger: to }) }),
      };
      const page = (await rpcCall(fetchFn, rpcUrl, 'getEvents', params)) as {
        events: RawEvent[];
        cursor: string;
        latestLedger: number;
      };
      for (const event of page.events) found.set(event.id, event);
      // The RPC looks at a limited span of ledgers per call, so an empty page only ends the scan once its cursor has reached the latest ledger.
      const at = BigInt(page.cursor.split('-')[0] ?? 0) >> 32n;
      const reached =
        to === undefined
          ? page.events.length === 0 && at >= BigInt(page.latestLedger)
          : page.events.length < PAGE && at >= BigInt(to - 1);
      if (reached || page.cursor === cursor) return;
      cursor = page.cursor;
    }
  });
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function memoOf(tx: Transaction): Memo | null {
  const { type, value } = tx.memo;
  if (type === 'none') return null;
  if (typeof value === 'string') return { type, value };
  return { type, value: Buffer.from(value ?? []).toString(type === 'text' ? 'utf8' : 'hex') };
}

function receivedMessage(tx: Transaction, receiver: string): Uint8Array | undefined {
  for (const op of tx.operations) {
    if (op.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') continue;
    const call = op.func.invokeContract;
    if (
      call.functionName.toString() !== 'receive' ||
      Address.fromScAddress(call.contractAddress).toString() !== receiver
    )
      continue;
    const native: unknown = call.args[0] && scValToNative(call.args[0]);
    if (native instanceof Uint8Array) return native;
  }
  return undefined;
}

async function txFacts(fetchFn: RpcFetch, target: ScanTarget, hash: string): Promise<TxFacts> {
  const { envelopeXdr } = (await rpcCall(fetchFn, target.rpcUrl, 'getTransaction', { hash })) as {
    envelopeXdr: string;
  };
  const built = TransactionBuilder.fromXdr(envelopeXdr, Networks.TESTNET);
  const tx = built instanceof FeeBumpTransaction ? built.innerTransaction : built;
  const message = receivedMessage(tx, target.receiver);
  return { memo: memoOf(tx), message: message && parseCctpMessage(message, target.receiver), source: tx.source };
}

export type BookedArrival = Pick<CctpMessage, 'sourceDomain' | 'nonce'>;

// pay and receive move the money and then emit their arrival event, so the transfer an arrival booked is the latest matching one before it in the same transaction. The map is keyed by that transfer's event id.
export function bookedArrivals(events: readonly RawEvent[], receiver: string): Map<string, BookedArrival> {
  const booked = new Map<string, BookedArrival>();
  const before = new Map<string, { id: string; from: string; customerId: bigint | undefined; amount: bigint }[]>();
  for (const event of events) {
    if (event.contractId !== receiver) {
      const transfer = transferFrom(event.topic.map(scVal), scVal(event.value));
      if (transfer)
        before.set(event.txHash, [
          ...(before.get(event.txHash) ?? []),
          { id: event.id, from: transfer.from, customerId: transfer.toMuxedId, amount: transfer.amount },
        ]);
      continue;
    }
    const data = parseArrival(eventData(event.topic.map(scVal), event.value));
    const transfers = before.get(event.txHash) ?? [];
    const index = transfers.findLastIndex(
      (t) =>
        t.customerId === data.customerId &&
        t.amount === data.amount &&
        // A cross-chain arrival is booked only by the receiver's own transfer.
        (data.sourceDomain === STELLAR_DOMAIN || t.from === receiver),
    );
    const [paid] = index < 0 ? [] : transfers.splice(index, 1);
    if (paid)
      booked.set(paid.id, { sourceDomain: data.sourceDomain, nonce: `0x${Buffer.from(data.nonce).toString('hex')}` });
  }
  return booked;
}

const onChain = (
  event: RawEvent,
  amount: bigint,
  approver: string | undefined,
  to?: string,
): Pick<Settled, 'approver' | 'to' | 'at' | 'amount'> => {
  const at = Math.floor(Date.parse(event.ledgerClosedAt) / 1000);
  return {
    ...(approver !== undefined && { approver }),
    ...(to !== undefined && { to }),
    ...(Number.isFinite(at) && { at }),
    amount,
  };
};

export function settlement(event: RawEvent, topics: xdr.ScVal[]): { key: string; settled: Settled } | undefined {
  const name: unknown = topics[0] && scValToNative(topics[0]);
  if (name === 'paid_out') {
    const { deposit, amount, approver, to } = parsePaidOut(eventData(topics, event.value));
    return {
      key: Buffer.from(deposit).toString('hex'),
      settled: { kind: 'payout', txHash: event.txHash, ...onChain(event, amount, approver, to) },
    };
  }
  const postQuantum = name === 'refunded_pq' || name === 'credited_pq';
  const what = postQuantum ? name.slice(0, -3) : name;
  if (what !== 'refunded' && what !== 'credited' && what !== 'released') return undefined;
  const data = SETTLE_PARSERS[what](String(name), eventData(topics, event.value));
  const approver = data.approver instanceof Uint8Array ? Buffer.from(data.approver).toString('hex') : data.approver;
  const proof = {
    ...onChain(event, data.amount, approver, data.to),
    ...(postQuantum && { postQuantum: true as const }),
  };
  const settled: Settled =
    what === 'refunded'
      ? { kind: 'refund', txHash: event.txHash, ...proof }
      : {
          kind: what === 'credited' ? 'credit' : 'release',
          txHash: event.txHash,
          customerId: String(data.customerId),
          ...proof,
        };
  return { key: `${String(data.sourceDomain)}:0x${Buffer.from(data.nonce).toString('hex')}`, settled };
}

export function afterCredit(earlier: Settled | undefined, later: Settled): Settled {
  if (earlier?.kind !== 'credit' || later.kind !== 'release') return later;
  return {
    ...later,
    creditTx: earlier.txHash,
    ...(earlier.at !== undefined && { creditAt: earlier.at }),
    ...(earlier.approver !== undefined && { approver: earlier.approver }),
    ...(earlier.firstApprover !== undefined && { firstApprover: earlier.firstApprover }),
    ...(earlier.postQuantum && { postQuantum: true as const }),
  };
}

interface Move {
  event: RawEvent;
  transfer: Arrival;
}

type ReadMove = Move & TxFacts;

type Target = Pick<ScanTarget, 'treasury' | 'receiver'>;

function classify(events: readonly RawEvent[], target: Target) {
  const settlements = new Map<string, Settled>();
  const tally: Tally = new Map();
  const moves: Move[] = [];
  for (const event of events) {
    if (event.contractId === target.receiver) continue;
    const topics = event.topic.map(scVal);
    if (event.contractId === target.treasury) {
      const found = settlement(event, topics);
      if (found) {
        settlements.set(found.key, afterCredit(settlements.get(found.key), found.settled));
      } else if (topics[0]) {
        const at = Math.floor(Date.parse(event.ledgerClosedAt) / 1000);
        tallyEvent(tally, scValToNative(topics[0]), eventData(topics, event.value), event.ledger, at);
      }
      continue;
    }
    const transfer = transferFrom(topics, scVal(event.value)) ?? mintFrom(topics, scVal(event.value));
    if (transfer) moves.push({ event, transfer });
  }
  return { settlements, tally, moves };
}

function readFacts(
  moves: readonly Move[],
  factsOf: (hash: string) => Promise<TxFacts>,
  receivedBy?: (eventId: string) => Promise<CctpMessage | undefined>,
): Promise<ReadMove[]> {
  const facts = new Map<string, Promise<TxFacts>>();
  return inBatches(moves, PARALLEL, async (move) => {
    const known = facts.get(move.event.txHash) ?? factsOf(move.event.txHash);
    facts.set(move.event.txHash, known);
    const read = { ...move, ...(await known) };
    return receivedBy ? { ...read, message: await receivedBy(move.event.id) } : read;
  });
}

function buildDeposit(
  { event, transfer, memo, message: received, source, unread }: ReadMove,
  arrival: BookedArrival | undefined,
  target: Target,
): ScannedDeposit {
  // The message belongs only to the transfer the receiver's receive made into the treasury. A sweep or any other transfer in the transaction never carries it.
  const toTreasury =
    transfer.to === target.treasury ||
    (transfer.toMuxedId !== undefined &&
      transfer.to === encodeMuxedContractAddress(target.treasury, String(transfer.toMuxedId)));
  const message = transfer.from === target.receiver && toTreasury ? received : undefined;
  const relayed =
    transfer.from === '' || transfer.from === target.receiver || Object.values(FORWARDERS).includes(transfer.from);
  const chain: ChainRecord = { network: 'testnet', ledger: event.ledger, eventId: event.id };
  const fromStellar = arrival?.sourceDomain === STELLAR_DOMAIN;
  if (arrival && (fromStellar || unread)) chain.cctp = { ...arrival, sender: fromStellar ? transfer.from : '' };
  else if (
    unread &&
    transfer.from !== target.receiver &&
    transfer.toMuxedId === undefined &&
    transfer.toMuxedText === undefined
  )
    chain.unread = true;
  if (message)
    chain.cctp = {
      sourceDomain: message.sourceDomain,
      nonce: message.nonce,
      sender: message.sender,
      hookLength: message.hookLength,
      deliveredBy: source,
    };
  return {
    txHash: event.txHash,
    ledgerTime: Math.floor(Date.parse(event.ledgerClosedAt) / 1000),
    sourceChain: message ? message.sourceDomain : unread && arrival && !fromStellar ? arrival.sourceDomain : 'stellar',
    sender: message
      ? message.sender
      : relayed
        ? `unknown (arrived through ${transfer.from || 'a mint'})`
        : transfer.from,
    amount: transfer.amount,
    asset: transfer.asset,
    destination: transfer.to,
    memo: memo ?? (transfer.toMuxedText === undefined ? null : { type: 'text', value: transfer.toMuxedText }),
    hookCustomerId: transfer.toMuxedId ?? null,
    ...(message && message.fee > 0n && { fee: message.fee }),
    chain,
  };
}

function attachDecisions(deposits: readonly ScannedDeposit[], settlements: Map<string, Settled>, tally: Tally) {
  const decisions = new Map(
    [...tally].flatMap(([key, found]) => (found.size ? [[key, [...found.values()]] as const] : [])),
  );
  for (const [key, settled] of settlements) {
    const decided = settled.creditTx === undefined ? settled.kind : 'credit';
    const first = decisions
      .get(key)
      ?.findLast(
        ({ approver, choice }) =>
          approver.id !== settled.approver &&
          choice.kind === decided &&
          (choice.kind !== 'credit' || choice.customerId === settled.customerId),
      );
    if (first) settlements.set(key, { ...settled, firstApprover: first.approver.id });
  }
  const open = deposits.map((deposit) => {
    const key = depositKey(deposit);
    const settled = settlements.get(key);
    if (settled) deposit.chain.settled = settled;
    const waiting = settled ? undefined : decisions.get(key);
    return waiting ? { ...deposit, decisions: waiting } : deposit;
  });
  return { deposits: open, settlements, decisions };
}

export async function depositsFrom(
  events: readonly RawEvent[],
  target: Target,
  factsOf: (hash: string) => Promise<TxFacts>,
  receivedBy?: (eventId: string) => Promise<CctpMessage | undefined>,
): Promise<{
  deposits: ScannedDeposit[];
  settlements: Map<string, Settled>;
  decisions: Map<string, readonly RecordedDecision[]>;
}> {
  const booked = bookedArrivals(events, target.receiver);
  const { settlements, tally, moves } = classify(events, target);
  const read = await readFacts(moves, factsOf, receivedBy);
  const deposits = read.map((move) => buildDeposit(move, booked.get(move.event.id), target));
  return attachDecisions(deposits, settlements, tally);
}

// Anyone can send dust to a treasury, so under a limit the named transaction and the receiver's arrivals are read first.
function lookedUp(events: readonly RawEvent[], target: ScanTarget, { first, max }: Lookups): ReadonlySet<string> {
  const rank = (event: RawEvent): number => {
    if (event.txHash === first) return 0;
    const transfer = transferFrom(event.topic.map(scVal), scVal(event.value));
    return transfer?.from === target.receiver && transfer.amount > 0n ? 1 : 2;
  };
  const ordered = events
    .filter((event) => event.contractId !== target.receiver && event.contractId !== target.treasury)
    .map((event) => ({ event, rank: rank(event) }))
    .sort((a, b) => a.rank - b.rank || b.event.id.localeCompare(a.event.id));
  return new Set([...new Set(ordered.map(({ event }) => event.txHash))].slice(0, max));
}

export async function scan(fetchFn: RpcFetch, target: ScanTarget): Promise<ScanResult> {
  const health = (await rpcCall(fetchFn, target.rpcUrl, 'getHealth')) as { oldestLedger: number; latestLedger: number };
  const fromLedger = Math.max(
    target.fromLedger ?? 0,
    health.oldestLedger + RETENTION_MARGIN,
    target.recentLedgers === undefined ? 0 : health.latestLedger - target.recentLedgers,
  );
  const events = await fetchEvents(fetchFn, target.rpcUrl, filters(target), fromLedger, health.latestLedger);
  const wanted = target.lookups && lookedUp(events, target, target.lookups);
  const { deposits: found, settlements } = await depositsFrom(events, target, (hash) =>
    wanted?.has(hash) === false
      ? Promise.resolve({ memo: null, message: undefined, source: '', unread: true })
      : txFacts(fetchFn, target, hash),
  );
  const deposits = await withDecisions(fetchFn, target.rpcUrl, target.treasury, found);
  const movedFrom = target.fromLedger !== undefined && target.fromLedger < fromLedger ? target.fromLedger : undefined;
  const { latestLedger } = health;
  return { deposits, settlements, fromLedger, latestLedger, ...(movedFrom !== undefined && { movedFrom }) };
}

export function depositsJson(deposits: readonly Deposit[]): string {
  const text = (_key: string, value: unknown): unknown => (typeof value === 'bigint' ? value.toString() : value);
  return JSON.stringify(deposits, text, 2) + '\n';
}
