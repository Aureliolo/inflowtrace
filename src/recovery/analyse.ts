import { classify, memoIsId, namedId } from './classify.ts';
import { exactInvoice, nearInvoice, rankCandidates } from './rank.ts';
import type { Candidate, NamedDeposit, Paid, PastDeposit } from './rank.ts';
import type { Customer, Deposit, Exception, Invoice, Treasury } from './types.ts';

const TOP = 3;

export const candidateLine = (c: Candidate, index: number): string =>
  `  ${String(index + 1)}. ${c.label} (id ${String(c.customerId)}), score ${String(c.score)}: ${c.evidence.join(' ')}`;

export type Analysed =
  | { status: 'attributed'; deposit: Deposit; customerId: bigint; via: 'hook' | 'muxed' | 'memo' }
  | { status: 'own'; deposit: Deposit }
  | { status: 'exception'; exception: Exception; candidates: Candidate[]; senders?: number };

export interface PaidInvoice {
  invoice: Invoice;
  covered?: bigint;
  time?: number;
}

export function matchInvoices(
  invoices: readonly Invoice[],
  paid: readonly Paid[],
): { open: Invoice[]; settled: PaidInvoice[] } {
  const left = [...invoices];
  const settled: PaidInvoice[] = [];
  const close = (p: Paid, invoice: Invoice): void => {
    if (invoice.recurring) return;
    left.splice(left.indexOf(invoice), 1);
    settled.push({
      invoice,
      ...(p.time !== undefined && { time: p.time }),
      ...(p.amount < invoice.amount && p.fee !== undefined && { covered: invoice.amount - p.amount }),
    });
  };
  const named = (p: Paid): number => Number(p.reference !== undefined);
  const others: Paid[] = [];
  for (const p of paid.toSorted((a, b) => named(b) - named(a) || (a.time ?? 0) - (b.time ?? 0))) {
    const exact = exactInvoice(left, p);
    if (exact) close(p, exact);
    else others.push(p);
  }
  for (const p of others) {
    const near = nearInvoice(
      left.filter((i) => !i.recurring),
      p,
    );
    if (near) close(p, near);
  }
  return { open: left, settled };
}

type CustomerPaid = Paid & { customerId: string };

function paidFor(deposit: Deposit, result: ReturnType<typeof classify>): CustomerPaid[] {
  const settled = deposit.chain?.settled;
  if (settled?.kind === 'refund') return [];
  const customerId = result.status === 'attributed' ? String(result.customerId) : settled?.customerId;
  if (customerId === undefined || (result.status !== 'attributed' && settled?.kind === 'payout')) return [];
  const { amount, fee, sourceChain, memo, ledgerTime: time } = deposit;
  return [{ customerId, amount, fee, sourceChain, reference: memo?.value, time }];
}

function withoutPaidInvoices(customers: readonly Customer[], paid: readonly CustomerPaid[]): Customer[] {
  return customers.map((c) => ({
    ...c,
    openInvoices: matchInvoices(
      c.openInvoices,
      paid.filter((x) => x.customerId === String(c.id)),
    ).open,
  }));
}

function namedCustomer(deposit: Deposit, customers: readonly Customer[]): bigint | null | undefined {
  const settled = deposit.chain?.settled;
  if ((settled?.kind === 'credit' || settled?.kind === 'release') && settled.customerId !== undefined)
    return BigInt(settled.customerId);
  const id = namedId(deposit);
  const memo = deposit.memo?.value;
  if (id === null && memo === undefined) return undefined;
  const named = customers.find(
    (c) =>
      c.id === id || (memo !== undefined && memoIsId(memo, c.id)) || c.openInvoices.some((i) => i.reference === memo),
  );
  return named?.id ?? null;
}

function arrivedBefore(deposits: readonly Deposit[], at: number): (i: number) => boolean {
  const stray = deposits[at]?.chain?.ledger;
  return (i) => {
    const ledger = deposits[i]?.chain?.ledger;
    return ledger !== undefined && stray !== undefined && ledger !== stray ? ledger < stray : i < at;
  };
}

type Placed<T> = T & { at: number };

const senderKey = (sender: string): string => (sender.startsWith('0x') ? sender.toLowerCase() : sender);

function bySender<T extends { sender: string }>(entries: readonly T[]): (sender: string) => readonly T[] {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const key = senderKey(entry.sender);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return (sender) => groups.get(senderKey(sender)) ?? [];
}

export function analyse(deposits: readonly Deposit[], customers: readonly Customer[], treasury: Treasury): Analysed[] {
  const own = new Set(treasury.ownAccounts);
  const results = deposits.map((deposit) => ({
    deposit,
    result:
      own.has(deposit.sender) && !deposit.chain?.settled
        ? ({ status: 'own' } as const)
        : classify(deposit, customers, treasury),
  }));
  const attributed: Placed<PastDeposit>[] = [];
  const unattributed: Placed<NamedDeposit>[] = [];
  results.forEach(({ deposit: { sender, txHash }, result }, at) => {
    if (result.status === 'attributed') attributed.push({ at, sender, txHash, customerId: result.customerId });
    if (result.status !== 'exception') return;
    const customerId = namedCustomer(result.deposit, customers);
    if (customerId !== undefined) unattributed.push({ at, sender, txHash, customerId });
  });
  const history = bySender(attributed);
  const named = bySender(unattributed);
  const paid = results.flatMap(({ deposit, result }, at) =>
    result.status === 'own' ? [] : paidFor(deposit, result).map((p) => ({ ...p, at })),
  );
  return results.map(({ deposit, result }, at): Analysed => {
    if (result.status === 'own') return { status: 'own', deposit };
    if (result.status === 'attributed')
      return { status: 'attributed', deposit, customerId: result.customerId, via: result.via };
    const before = arrivedBefore(deposits, at);
    const ranked = rankCandidates(
      result,
      withoutPaidInvoices(
        customers,
        paid.filter((p) => p.at !== at),
      ),
      history(deposit.sender).filter((h) => before(h.at)),
      named(deposit.sender).filter((n) => before(n.at)),
    );
    const senders = ranked.filter((c) => c.kinds.includes('sender') || c.kinds.includes('steadySender')).length;
    return {
      status: 'exception',
      exception: result,
      candidates: ranked.slice(0, TOP),
      ...(ranked.length > TOP && { senders }),
    };
  });
}
