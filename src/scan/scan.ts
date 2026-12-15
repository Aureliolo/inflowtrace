import { Address, FeeBumpTransaction, Networks, TransactionBuilder, nativeToScVal, scValToNative, xdr, type Transaction } from '@stellar/stellar-sdk';
import { FORWARDERS } from '../guard/check.ts';
import { isSupportedChain } from '../recovery/address.ts';
import type { Deposit, Memo } from '../recovery/types.ts';
import { mintFrom, transferFrom } from '../relayer/arrival.ts';
import { parseCctpMessage, type CctpMessage } from './message.ts';
import { rpcCall, type RpcFetch } from './rpc.ts';

const PAGE = 200;
// The oldest ledgers are dropped while a scan runs, so the default start keeps clear of them.
const RETENTION_MARGIN = 100;

export interface ScanTarget {
  rpcUrl: string;
  /** The USDC token contract. */
  usdc: string;
  treasury: string;
  receiver: string;
  /** Circle's MessageTransmitter, the only contract whose receive_message proves a CCTP message. */
  transmitter: string;
  /** Defaults to the oldest ledger the RPC still holds. */
  fromLedger?: number | undefined;
}

interface ChainRecord {
  network: 'testnet';
  ledger: number;
  eventId: string;
  /** Present when the transfer came from a CCTP message the receiver delivered. The burn hash is not in the message. */
  cctp?: { sourceDomain: number; nonce: string; sender: string };
}

export type ScannedDeposit = Deposit & { readonly chain: ChainRecord };

export interface ScanResult {
  deposits: ScannedDeposit[];
  fromLedger: number;
  latestLedger: number;
  /** Events that could not be turned into a deposit, each with the reason. */
  skipped: string[];
}

interface RawEvent {
  id: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  topic: string[];
  value: string;
}

interface TxFacts {
  memo: Memo | null;
  message: CctpMessage | undefined;
}

const scVal = (b64: string): xdr.ScVal => xdr.ScVal.fromXdr(b64, 'base64');

function filters({ usdc, treasury, receiver }: ScanTarget): object[] {
  const symbol = nativeToScVal('transfer', { type: 'symbol' }).toXdr('base64');
  const mint = nativeToScVal('mint', { type: 'symbol' }).toXdr('base64');
  const address = (id: string): string => new Address(id).toScVal().toXdr('base64');
  return [
    { type: 'contract', contractIds: [usdc], topics: [[symbol, '*', address(treasury), '*']] },
    { type: 'contract', contractIds: [usdc], topics: [[symbol, address(receiver), '*', '*']] },
    // A CCTP mint straight to the treasury emits only a mint event, never a transfer.
    { type: 'contract', contractIds: [usdc], topics: [[mint, address(treasury), '*']] },
  ];
}

async function fetchEvents(fetchFn: RpcFetch, target: ScanTarget, startLedger: number): Promise<RawEvent[]> {
  const found = new Map<string, RawEvent>();
  let cursor: string | undefined;
  for (;;) {
    const pagination = { limit: PAGE, ...(cursor && { cursor }) };
    const params = { filters: filters(target), pagination, ...(cursor === undefined && { startLedger }) };
    const page = (await rpcCall(fetchFn, target.rpcUrl, 'getEvents', params)) as { events: RawEvent[]; cursor: string; latestLedger: number };
    for (const event of page.events) found.set(event.id, event);
    // The RPC looks at a limited span of ledgers per call, so an empty page only ends the scan once its cursor has reached the latest ledger.
    const reached = BigInt(page.cursor.split('-')[0] ?? 0) >> 32n >= BigInt(page.latestLedger);
    if ((page.events.length === 0 && reached) || page.cursor === cursor) return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
    cursor = page.cursor;
  }
}

function memoOf(tx: Transaction): Memo | null {
  const { type, value } = tx.memo;
  if (type === 'none') return null;
  if (typeof value === 'string') return { type, value };
  return { type, value: Buffer.from(value ?? []).toString(type === 'text' ? 'utf8' : 'hex') };
}

function receivedMessage(tx: Transaction, { receiver, transmitter }: ScanTarget): Uint8Array | undefined {
  for (const op of tx.operations) {
    if (op.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') continue;
    const call = op.func.invokeContract;
    const name = call.functionName.toString();
    // The receiver's own receive, or a direct call to the message transmitter that mints to the treasury.
    const callee = Address.fromScAddress(call.contractAddress).toString();
    const message = name === 'receive_message' && callee === transmitter ? call.args[1] : name === 'receive' && callee === receiver ? call.args[0] : undefined;
    // A call to any other contract proves nothing, and an argument that is not bytes is no message.
    const native: unknown = message && scValToNative(message);
    if (native instanceof Uint8Array) return native;
  }
  return undefined;
}

async function txFacts(fetchFn: RpcFetch, target: ScanTarget, hash: string): Promise<TxFacts> {
  const { envelopeXdr } = (await rpcCall(fetchFn, target.rpcUrl, 'getTransaction', { hash })) as { envelopeXdr: string };
  const built = TransactionBuilder.fromXdr(envelopeXdr, Networks.TESTNET);
  const tx = built instanceof FeeBumpTransaction ? built.innerTransaction : built;
  const message = receivedMessage(tx, target);
  return { memo: memoOf(tx), message: message && parseCctpMessage(message) };
}

/** Reads every USDC transfer into the treasury, and every arrival from the receiver, from the RPC's retained ledgers. */
export async function scan(fetchFn: RpcFetch, target: ScanTarget): Promise<ScanResult> {
  const health = (await rpcCall(fetchFn, target.rpcUrl, 'getHealth')) as { oldestLedger: number; latestLedger: number };
  const fromLedger = Math.max(target.fromLedger ?? 0, health.oldestLedger + RETENTION_MARGIN);
  const facts = new Map<string, Promise<TxFacts>>();
  const deposits: ScannedDeposit[] = [];
  const skipped: string[] = [];
  for (const event of await fetchEvents(fetchFn, target, fromLedger)) {
    const topics = event.topic.map(scVal);
    const transfer = transferFrom(topics, scVal(event.value)) ?? mintFrom(topics, scVal(event.value));
    if (!transfer) continue;
    const known = facts.get(event.txHash) ?? txFacts(fetchFn, target, event.txHash);
    facts.set(event.txHash, known);
    const { memo, message } = await known;
    // Without a CCTP message the payer is unknown when the funds came through our receiver or a forwarder, so no refund address exists.
    const relayed = transfer.from === '' || transfer.from === target.receiver || Object.values(FORWARDERS).includes(transfer.from);
    const chain: ChainRecord = { network: 'testnet', ledger: event.ledger, eventId: event.id };
    if (message) chain.cctp = { sourceDomain: message.sourceDomain, nonce: message.nonce, sender: message.sender };
    if (message && !isSupportedChain(message.sourceDomain)) {
      skipped.push(`${event.txHash}: CCTP source domain ${String(message.sourceDomain)} is not one the desk reads.`);
      continue;
    }
    deposits.push({
      txHash: event.txHash,
      ledgerTime: Math.floor(Date.parse(event.ledgerClosedAt) / 1000),
      sourceChain: message ? message.sourceDomain : 'stellar',
      sender: message ? message.sender : relayed ? `unknown (arrived through ${transfer.from || 'a mint'})` : transfer.from,
      amount: transfer.amount,
      asset: transfer.asset,
      destination: transfer.to,
      memo: memo ?? (transfer.toMuxedText === undefined ? null : { type: 'text', value: transfer.toMuxedText }),
      hookCustomerId: transfer.toMuxedId ?? null,
      chain,
    });
  }
  return { deposits, fromLedger, latestLedger: health.latestLedger, skipped };
}

/** The deposits.json text: integers as strings, as the recover command reads them. */
export function depositsJson(deposits: readonly ScannedDeposit[]): string {
  const text = (_key: string, value: unknown): unknown => (typeof value === 'bigint' ? value.toString() : value);
  return JSON.stringify(deposits, text, 2) + '\n';
}
