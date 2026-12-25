import { U64_MAX } from '../cctp.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { isSupportedChain } from './address.ts';
import {
  SETTLED_KINDS,
  type ChainRecord,
  type Customer,
  type Deposit,
  type Memo,
  type RecordedDecision,
  type Settled,
  type SourceChain,
  type Treasury,
} from './types.ts';

type Fields = Record<string, unknown>;

export function fields(value: unknown, what: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${what} must be an object.`);
  return value as Fields;
}

export function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} must be a list.`);
  return value as unknown[];
}

export function text(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`${what} must be a string.`);
  return value;
}

export function big(value: unknown, what: string): bigint {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) throw new Error(`${what} must be an integer string.`);
  const n = BigInt(value);
  if (n > U64_MAX) throw new Error(`${what} does not fit in 64 bits.`);
  return n;
}

function whole(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`${what} must be a whole number.`);
  return value;
}

export function chain(value: unknown): SourceChain {
  if (isSupportedChain(value)) return value;
  throw new Error('sourceChain must be "stellar" or a supported CCTP domain number.');
}

function memo(value: unknown): Memo | null {
  if (value === null || value === undefined) return null;
  const m = fields(value, 'memo');
  const type = text(m['type'], 'memo type');
  if (type !== 'text' && type !== 'id' && type !== 'hash' && type !== 'return')
    throw new Error(`Unknown memo type "${type}".`);
  return { type, value: text(m['value'], 'memo value') };
}

function chainRecord(value: unknown): ChainRecord | undefined {
  if (value === undefined) return undefined;
  const c = fields(value, 'chain');
  if (c['network'] !== 'testnet') throw new Error('chain network must be "testnet".');
  const ledger = whole(c['ledger'], 'chain ledger');
  const eventId = text(c['eventId'], 'chain eventId');
  const settled = c['settled'] === undefined ? undefined : settledRecord(c['settled']);
  const base = { network: 'testnet', ledger, eventId, ...(settled && { settled }) } as const;
  if (c['cctp'] === undefined) return base;
  const cctp = fields(c['cctp'], 'chain cctp');
  const sourceDomain = whole(cctp['sourceDomain'], 'cctp sourceDomain');
  const hookLength =
    cctp['hookLength'] === undefined ? {} : { hookLength: whole(cctp['hookLength'], 'cctp hookLength') };
  const burnTx = cctp['burnTx'] === undefined ? {} : { burnTx: text(cctp['burnTx'], 'cctp burnTx') };
  const deliveredBy =
    cctp['deliveredBy'] === undefined ? {} : { deliveredBy: text(cctp['deliveredBy'], 'cctp deliveredBy') };
  return {
    ...base,
    cctp: {
      sourceDomain,
      nonce: text(cctp['nonce'], 'cctp nonce'),
      sender: text(cctp['sender'], 'cctp sender'),
      ...hookLength,
      ...burnTx,
      ...deliveredBy,
    },
  };
}

function settledRecord(value: unknown): Settled {
  const s = fields(value, 'settled');
  const kind = SETTLED_KINDS.find((k) => k === s['kind']);
  if (kind === undefined) throw new Error('settled kind must be "refund", "credit", "release" or "payout".');
  const customerId = s['customerId'] === undefined ? undefined : big(s['customerId'], 'settled customerId');
  const creditTx = s['creditTx'] === undefined ? undefined : text(s['creditTx'], 'settled creditTx');
  const creditAt = s['creditAt'] === undefined ? undefined : whole(s['creditAt'], 'settled creditAt');
  const approver = s['approver'] === undefined ? undefined : text(s['approver'], 'settled approver');
  const at = s['at'] === undefined ? undefined : whole(s['at'], 'settled at');
  const firstApprover =
    s['firstApprover'] === undefined ? undefined : text(s['firstApprover'], 'settled firstApprover');
  const amount = s['amount'] === undefined ? undefined : big(s['amount'], 'settled amount');
  const to = s['to'] === undefined ? undefined : text(s['to'], 'settled to');
  return {
    kind,
    ...(to !== undefined && { to }),
    ...(s['postQuantum'] === true && { postQuantum: true as const }),
    txHash: text(s['txHash'], 'settled txHash'),
    ...(customerId !== undefined && { customerId: String(customerId) }),
    ...(creditTx !== undefined && { creditTx }),
    ...(creditAt !== undefined && { creditAt }),
    ...(approver !== undefined && { approver }),
    ...(firstApprover !== undefined && { firstApprover }),
    ...(at !== undefined && { at }),
    ...(amount !== undefined && { amount }),
  };
}

function decision(value: unknown): RecordedDecision {
  const d = fields(value, 'decision');
  const approver = fields(d['approver'], 'decision approver');
  const kind = approver['kind'];
  if (kind !== 'stellar' && kind !== 'pq') throw new Error('approver kind must be "stellar" or "pq".');
  const choice = fields(d['choice'], 'decision choice');
  return {
    approver: { kind, id: text(approver['id'], 'approver id') },
    choice:
      choice['kind'] === 'refund'
        ? { kind: 'refund', burner: text(choice['burner'], 'choice burner') }
        : choice['kind'] === 'credit'
          ? { kind: 'credit', customerId: String(big(choice['customerId'], 'choice customerId')) }
          : { kind: 'payout', amount: big(choice['amount'], 'choice amount'), to: text(choice['to'], 'choice to') },
    ledger: whole(d['ledger'], 'decision ledger'),
    ...(d['at'] !== undefined && { at: whole(d['at'], 'decision at') }),
  };
}

function customer(value: unknown): Customer {
  const c = fields(value, 'customer');
  return {
    id: big(c['id'], 'customer id'),
    label: text(c['label'], 'customer label'),
    knownSenders: list(c['knownSenders'], 'knownSenders').map((s) => text(s, 'sender')),
    usualAmounts: list(c['usualAmounts'], 'usualAmounts').map((a) => big(a, 'amount')),
    openInvoices: list(c['openInvoices'], 'openInvoices').map((i) => {
      const invoice = fields(i, 'invoice');
      return {
        amount: big(invoice['amount'], 'invoice amount'),
        reference: text(invoice['reference'], 'invoice reference'),
        ...(invoice['recurring'] === true && { recurring: true as const }),
      };
    }),
  };
}

function deposit(value: unknown): Deposit {
  const d = fields(value, 'deposit');
  const hook = d['hookCustomerId'];
  const record = chainRecord(d['chain']);
  const decisions = d['decisions'] === undefined ? [] : list(d['decisions'], 'decisions').map(decision);
  return {
    txHash: text(d['txHash'], 'txHash'),
    ledgerTime: whole(d['ledgerTime'], 'ledgerTime'),
    sourceChain: chain(d['sourceChain']),
    sender: text(d['sender'], 'sender'),
    amount: big(d['amount'], 'amount'),
    asset: text(d['asset'], 'asset'),
    destination: text(d['destination'], 'destination'),
    memo: memo(d['memo']),
    hookCustomerId: hook === null || hook === undefined ? null : big(hook, 'hookCustomerId'),
    ...(d['fee'] !== undefined && { fee: big(d['fee'], 'fee') }),
    ...(record && { chain: record }),
    ...(decisions.length > 0 && { decisions }),
    ...(d['approvalsUnread'] === true && { approvalsUnread: true as const }),
  };
}

const keyOf = (d: Deposit): string => d.chain?.eventId ?? `${d.txHash}:${d.destination}:${d.amount.toString()}`;

export function mergeDeposits(recorded: readonly Deposit[], live: readonly Deposit[]): Deposit[] {
  const seen = new Set(live.map(keyOf));
  return [...recorded.filter((d) => !seen.has(keyOf(d))), ...live];
}

export function parseDeposits(json: string): Deposit[] {
  return list(JSON.parse(json), 'The deposits file').map(deposit);
}

export function parseCustomers(json: string): { customers: Customer[]; treasury: Treasury } {
  const file = fields(JSON.parse(json), 'The customers file');
  const treasury = fields(file['treasury'], 'treasury');
  if (treasury['minAmount'] !== undefined && big(treasury['minAmount'], 'treasury minAmount') !== MIN_ATTRIBUTABLE) {
    throw new Error(
      `treasury minAmount is fixed at ${MIN_ATTRIBUTABLE.toString()}, the same minimum the burn guard enforces. Remove it from the customers file.`,
    );
  }
  return {
    customers: list(file['customers'], 'customers').map(customer),
    treasury: {
      assets: list(treasury['assets'], 'treasury assets').map((a) => text(a, 'treasury asset')),
      minAmount: MIN_ATTRIBUTABLE,
    },
  };
}
