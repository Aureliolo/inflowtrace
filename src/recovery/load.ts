import type { Customer, Deposit, Memo, SourceChain, Treasury } from './types.ts';

type Fields = Record<string, unknown>;

function fields(value: unknown, what: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what} must be an object.`);
  return value as Fields;
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} must be a list.`);
  return value as unknown[];
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`${what} must be a string.`);
  return value;
}

/** Integers arrive as strings so a u64 id never loses precision in JSON. */
function big(value: unknown, what: string): bigint {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${what} must be an integer string.`);
  return BigInt(value);
}

function chain(value: unknown): SourceChain {
  if (value === 'stellar' || typeof value === 'number') return value;
  throw new Error('sourceChain must be "stellar" or a CCTP domain number.');
}

function memo(value: unknown): Memo | null {
  if (value === null || value === undefined) return null;
  const m = fields(value, 'memo');
  const type = text(m['type'], 'memo type');
  if (type !== 'text' && type !== 'id' && type !== 'hash' && type !== 'return') throw new Error(`Unknown memo type "${type}".`);
  return { type, value: text(m['value'], 'memo value') };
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
      return { amount: big(invoice['amount'], 'invoice amount'), reference: text(invoice['reference'], 'invoice reference') };
    }),
  };
}

function deposit(value: unknown): Deposit {
  const d = fields(value, 'deposit');
  const hook = d['hookCustomerId'];
  return {
    txHash: text(d['txHash'], 'txHash'),
    ledgerTime: Number(big(d['ledgerTime'], 'ledgerTime')),
    sourceChain: chain(d['sourceChain']),
    sender: text(d['sender'], 'sender'),
    amount: big(d['amount'], 'amount'),
    asset: text(d['asset'], 'asset'),
    destination: text(d['destination'], 'destination'),
    memo: memo(d['memo']),
    hookCustomerId: hook === null || hook === undefined ? null : big(hook, 'hookCustomerId'),
  };
}

export function parseDeposits(json: string): Deposit[] {
  return list(JSON.parse(json), 'The deposits file').map(deposit);
}

/** The customers file holds the issued customers and the treasury settings. */
export function parseCustomers(json: string): { customers: Customer[]; treasury: Treasury } {
  const file = fields(JSON.parse(json), 'The customers file');
  const treasury = fields(file['treasury'], 'treasury');
  return {
    customers: list(file['customers'], 'customers').map(customer),
    treasury: { asset: text(treasury['asset'], 'treasury asset'), minAmount: big(treasury['minAmount'], 'treasury minAmount') },
  };
}
