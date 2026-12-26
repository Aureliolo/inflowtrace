import { U64_MAX } from '../cctp.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { messageOf } from '../result.ts';
import { isSupportedChain } from './address.ts';
import { memoIsId } from './classify.ts';
import { joinList } from './format.ts';
import {
  SETTLED_KINDS,
  type ChainRecord,
  type Customer,
  type Deposit,
  type Invoice,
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

export function named<T>(where: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new Error(`${where}: ${messageOf(error)}`, { cause: error });
  }
}

function knownKeys(value: Fields, keys: readonly string[], path = ''): void {
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined) throw new Error(`${path}${extra} is not a known key. Use only ${joinList(keys)}.`);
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

function invoice(value: unknown, index: number): Invoice {
  const path = `openInvoices[${String(index)}]`;
  const i = fields(value, path);
  knownKeys(i, ['amount', 'reference', 'recurring'], `${path}.`);
  const recurring = i['recurring'];
  if (recurring !== undefined && typeof recurring !== 'boolean')
    throw new Error(`${path}.recurring must be true or false.`);
  return {
    amount: big(i['amount'], `${path}.amount`),
    reference: text(i['reference'], `${path}.reference`),
    ...(recurring === true && { recurring }),
  };
}

const placeOf = (index: number, id: unknown): string =>
  `customers[${String(index)}]${typeof id === 'string' || typeof id === 'bigint' ? ` (id ${String(id)})` : ''}`;

function customer(value: unknown, index: number): Customer {
  const c = fields(value, placeOf(index, undefined));
  return named(placeOf(index, c['id']), () => {
    knownKeys(c, ['id', 'label', 'knownSenders', 'usualAmounts', 'openInvoices']);
    return {
      id: big(c['id'], 'id'),
      label: text(c['label'], 'label'),
      knownSenders: list(c['knownSenders'], 'knownSenders').map((s, i) => text(s, `knownSenders[${String(i)}]`)),
      usualAmounts: list(c['usualAmounts'], 'usualAmounts').map((a, i) => big(a, `usualAmounts[${String(i)}]`)),
      openInvoices: list(c['openInvoices'], 'openInvoices').map(invoice),
    };
  });
}

function refuseShared(customers: readonly Customer[]): void {
  const ids = new Map<bigint, number>();
  const references = new Map<string, Customer & { index: number }>();
  for (const [index, c] of customers.entries()) {
    const here = placeOf(index, c.id);
    const twin = ids.get(c.id);
    if (twin !== undefined)
      throw new Error(`${here}: customer ${String(c.id)} is listed twice, also at ${placeOf(twin, c.id)}.`);
    ids.set(c.id, index);
    for (const { reference } of c.openInvoices) {
      const holder = references.get(reference);
      if (holder !== undefined && holder.index !== index)
        throw new Error(
          `${here}: invoice reference "${reference}" is also held by ${placeOf(holder.index, holder.id)}. Two customers cannot share one.`,
        );
      references.set(reference, { ...c, index });
    }
  }
  for (const [reference, holder] of references) {
    const other = customers.findIndex((c) => c.id !== holder.id && memoIsId(reference, c.id));
    const id = customers[other]?.id;
    if (id !== undefined)
      throw new Error(
        `${placeOf(holder.index, holder.id)}: invoice reference "${reference}" is the ID of ${placeOf(other, id)}. A memo cannot mean both.`,
      );
  }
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

export function parsed(json: string): unknown {
  const body = json.replace(/^\u{FEFF}/u, '');
  if (body.startsWith('\u{FFFD}') || body.includes('\0'))
    throw new Error('The file is not UTF-8 text, perhaps UTF-16. Save it again as UTF-8.');
  if (body.trim() === '') throw new Error('The file is empty.');
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new Error('The file is not valid JSON. It may be cut short or damaged.', { cause: error });
  }
}

export function readAs<T>(read: (path: string) => string, path: string, parse: (source: string) => T): T {
  const source = read(path);
  return named(path, () => parse(source));
}

export function parseDeposits(json: string): Deposit[] {
  return list(parsed(json), 'The deposits file').map(deposit);
}

export function parseCustomers(json: string): { customers: Customer[]; treasury: Treasury } {
  const file = fields(parsed(json), 'The customers file');
  const treasury = fields(file['treasury'], 'treasury');
  if (treasury['minAmount'] !== undefined && big(treasury['minAmount'], 'treasury minAmount') !== MIN_ATTRIBUTABLE) {
    throw new Error(
      `treasury minAmount is fixed at ${MIN_ATTRIBUTABLE.toString()}, the same minimum the burn guard enforces. Remove it from the customers file.`,
    );
  }
  const customers = list(file['customers'], 'customers').map(customer);
  refuseShared(customers);
  return {
    customers,
    treasury: {
      assets: list(treasury['assets'], 'treasury assets').map((a) => text(a, 'treasury asset')),
      minAmount: MIN_ATTRIBUTABLE,
    },
  };
}
