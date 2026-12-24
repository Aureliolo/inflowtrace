import { classify } from '../recovery/classify.ts';
import { account, contract, deposit, muxedAccount, treasury } from '../recovery/fixtures.ts';
import type { PastDeposit } from '../recovery/rank.ts';
import type { Customer, Deposit, Memo, Reason } from '../recovery/types.ts';
import { REASONS } from '../recovery/types.ts';

export const SEED = 20261221;
export const CASES_PER_REASON = 24;
const CUSTOMERS = 40;
const UNIT = 10_000_000n;
const POOL = [25n, 50n, 100n, 120n, 200n, 250n, 400n, 500n, 750n, 1000n, 1200n, 2500n].map((n) => n * UNIT);
const NO_OWNER_EVERY = 4;

export interface EvalCase {
  readonly reason: Reason;
  readonly deposit: Deposit;
  readonly owner: bigint | null;
}

export interface World {
  readonly customers: readonly Customer[];
  readonly history: readonly PastDeposit[];
  readonly cases: readonly EvalCase[];
}

interface Rng {
  next: () => number;
  chance: (p: number) => boolean;
  int: (below: number) => number;
  pick: <T>(items: readonly T[]) => T;
}

function makeRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below: number): number => Math.floor(next() * below);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error('pick from an empty list');
    return item;
  };
  return { next, chance: (p) => next() < p, int, pick };
}

const hex = (rng: Rng, length: number): string => Array.from({ length }, () => rng.int(16).toString(16)).join('');
const freshSender = (rng: Rng): string => `0x${hex(rng, 40)}`;
const digit = (rng: Rng): string => String(rng.int(10));

function edit(rng: Rng, text: string): string {
  const at = rng.int(text.length);
  const kind = rng.int(5);
  if (kind === 0) return text.slice(0, at) + digit(rng) + text.slice(at + 1);
  if (kind === 1) return text.slice(0, at) + text.slice(at + 1);
  if (kind === 2) return text.slice(0, at) + digit(rng) + text.slice(at);
  if (kind === 3)
    return at + 1 < text.length
      ? text.slice(0, at) + (text[at + 1] ?? '') + (text[at] ?? '') + text.slice(at + 2)
      : text;
  const other = (at + 1 + rng.int(text.length - 1)) % text.length;
  const chars = Array.from(text);
  chars[at] = digit(rng);
  chars[other] = digit(rng);
  return chars.join('');
}

function makeWorld(rng: Rng): Pick<World, 'customers' | 'history'> {
  const ids = new Set<bigint>();
  while (ids.size < CUSTOMERS) ids.add(BigInt(10_000 + rng.int(90_000)));
  const senders: string[] = [];
  let invoices = 0;
  const customers = [...ids].map((id, index): Customer => {
    const sender = rng.chance(0.7)
      ? [senders.length > 0 && rng.chance(0.15) ? rng.pick(senders) : freshSender(rng)]
      : [];
    senders.push(...sender);
    const openInvoices = Array.from({ length: rng.int(3) }, () => ({
      amount: rng.pick(POOL),
      reference: `INV-${String(1000 + invoices++)}`,
    }));
    return {
      id,
      label: `Customer ${String(index + 1)}`,
      knownSenders: sender,
      usualAmounts: Array.from({ length: rng.int(3) }, () => rng.pick(POOL)),
      openInvoices,
    };
  });
  const history = customers.flatMap((c) => [
    ...c.knownSenders.flatMap((sender) =>
      Array.from({ length: rng.int(3) }, (_, i) => ({
        sender,
        customerId: c.id,
        txHash: `past-${String(c.id)}-${String(i)}`,
      })),
    ),
    ...(rng.chance(0.4) ? [{ sender: freshSender(rng), customerId: c.id, txHash: `past-${String(c.id)}-own` }] : []),
  ]);
  return { customers, history };
}

interface Draw {
  readonly rng: Rng;
  readonly customers: readonly Customer[];
  readonly history: readonly PastDeposit[];
}

function senderFor(draw: Draw, owner: Customer | null): string {
  const { rng, customers, history } = draw;
  if (owner === null) return freshSender(rng);
  const own = [...owner.knownSenders, ...history.filter((h) => h.customerId === owner.id).map((h) => h.sender)];
  if (own.length > 0 && rng.chance(0.5)) return rng.pick(own);
  const others = customers.filter((c) => c.id !== owner.id).flatMap((c) => c.knownSenders);
  return others.length > 0 && rng.chance(0.1) ? rng.pick(others) : freshSender(rng);
}

function amountFor(draw: Draw, owner: Customer | null, dust: boolean): bigint {
  const { rng, customers } = draw;
  if (dust) return BigInt(1 + rng.int(9_000_000));
  const roll = rng.next();
  if (owner !== null && roll < 0.35 && owner.openInvoices.length > 0) return rng.pick(owner.openInvoices).amount;
  if (owner !== null && roll < 0.55 && owner.usualAmounts.length > 0) return rng.pick(owner.usualAmounts);
  if (roll < 0.65) return rng.pick(POOL);
  const decoy = rng.pick(customers).openInvoices[0];
  return decoy !== undefined && roll < 0.7
    ? decoy.amount
    : UNIT * BigInt(1 + rng.int(3000)) + BigInt(rng.int(100) * 100_000);
}

function unknownId(draw: Draw, owner: Customer | null): string {
  const { rng, customers } = draw;
  const taken = new Set(customers.map((c) => String(c.id)));
  for (;;) {
    const text = owner !== null && rng.chance(0.7) ? edit(rng, String(owner.id)) : String(10_000 + rng.int(90_000));
    if (/^[1-9]\d*$/u.test(text) && !taken.has(text)) return text;
  }
}

function build(reason: Reason, draw: Draw, owner: Customer | null): Deposit {
  const { rng } = draw;
  const base = {
    sender: senderFor(draw, owner),
    amount: amountFor(draw, owner, reason === 'AMOUNT_DUST'),
    txHash: `eval-${hex(rng, 12)}`,
  };
  const named = (id: string): Partial<Deposit> => ({ hookCustomerId: BigInt(id) });
  switch (reason) {
    case 'NO_MEMO':
      return deposit(base);
    case 'UNKNOWN_MEMO': {
      const invoice = owner?.openInvoices[0];
      const memo: Memo =
        invoice !== undefined && rng.chance(0.4)
          ? { type: 'text', value: `INV-${edit(rng, invoice.reference.slice(4))}` }
          : { type: rng.pick(['id', 'text'] as const), value: unknownId(draw, owner) };
      return deposit({ ...base, memo });
    }
    case 'MEMO_WRONG_TYPE': {
      const memo: Memo =
        owner !== null && rng.chance(0.6)
          ? { type: 'text', value: String(owner.id) }
          : { type: rng.pick(['hash', 'return'] as const), value: hex(rng, 64) };
      return deposit({ ...base, memo });
    }
    case 'UNKNOWN_MUXED_ID':
      return deposit({ ...base, destination: muxedAccount(BigInt(unknownId(draw, owner))) });
    case 'WRONG_ASSET':
      return deposit({
        ...base,
        asset: 'EURC:other',
        destination: owner !== null && rng.chance(0.5) ? muxedAccount(owner.id) : account,
      });
    case 'PLAIN_TREASURY_ADDRESS':
      return deposit({ ...base, destination: contract });
    case 'HOOK_MALFORMED':
      return deposit({ ...base, destination: contract, hookLength: rng.pick([4, 12, 40]) });
    case 'HOOK_RECIPIENT_INVALID':
      return deposit({ ...base, destination: contract, ...named(unknownId(draw, owner)) });
    case 'AMOUNT_DUST':
      return deposit({ ...base, ...(owner !== null && rng.chance(0.6) ? { hookCustomerId: owner.id } : {}) });
  }
}

export function generate(seed: number = SEED): World {
  const rng = makeRng(seed);
  const { customers, history } = makeWorld(rng);
  const draw: Draw = { rng, customers, history };
  const cases = (Object.keys(REASONS) as Reason[]).flatMap((reason) =>
    Array.from({ length: CASES_PER_REASON }, (_, i): EvalCase => {
      const owner = (i + 1) % NO_OWNER_EVERY === 0 ? null : rng.pick(customers);
      for (;;) {
        const made = build(reason, draw, owner);
        const result = classify(made, customers, treasury);
        if (result.status === 'exception' && result.reason === reason)
          return { reason, deposit: made, owner: owner?.id ?? null };
      }
    }),
  );
  return { customers, history, cases };
}
