import { classify, namedId } from './classify.ts';
import { feeExplains, rankCandidates } from './rank.ts';
import type { Candidate, NamedDeposit, PastDeposit } from './rank.ts';
import type { Customer, Deposit, Exception, Invoice, Treasury } from './types.ts';

const TOP = 3;

export const candidateLine = (c: Candidate, index: number): string =>
  `  ${String(index + 1)}. ${c.label} (id ${String(c.customerId)}), score ${String(c.score)}: ${c.evidence.join(' ')}`;

export type Analysed =
  | { status: 'attributed'; deposit: Deposit; customerId: bigint; via: 'hook' | 'muxed' | 'memo' }
  | { status: 'own'; deposit: Deposit }
  | { status: 'exception'; exception: Exception; candidates: Candidate[] };

type PaidAmount = Pick<Deposit, 'amount'> & {
  fee?: bigint | undefined;
  reference?: string | undefined;
};

export interface PaidInvoice {
  invoice: Invoice;
  fee?: bigint;
}

export function matchInvoices(
  invoices: readonly Invoice[],
  paid: readonly PaidAmount[],
): { open: Invoice[]; settled: PaidInvoice[] } {
  const left = [...invoices];
  const settled: PaidInvoice[] = [];
  const close = (p: PaidAmount, invoice: Invoice): void => {
    if (invoice.recurring) return;
    left.splice(left.indexOf(invoice), 1);
    settled.push({ invoice, ...(p.amount < invoice.amount && p.fee !== undefined && { fee: p.fee }) });
  };
  const named = (p: PaidAmount): number => Number(p.reference !== undefined);
  const others: PaidAmount[] = [];
  for (const p of paid.toSorted((a, b) => named(b) - named(a))) {
    const sent = p.amount + (p.fee ?? 0n);
    const exact =
      left.find((i) => (i.amount === p.amount || i.amount === sent) && i.reference === p.reference) ??
      left.find((i) => i.amount === p.amount) ??
      left.find((i) => i.amount === sent);
    if (exact) close(p, exact);
    else others.push(p);
  }
  for (const p of others) {
    const near = left.find((i) => !i.recurring && feeExplains(p, i.amount));
    if (near) close(p, near);
  }
  return { open: left, settled };
}

function withoutPaidInvoices(customers: readonly Customer[], earlier: readonly Deposit[]): Customer[] {
  const paid = earlier.flatMap((d) => {
    const s = d.chain?.settled;
    return (s?.kind === 'credit' || s?.kind === 'release') && s.customerId !== undefined
      ? [
          {
            customerId: s.customerId,
            amount: d.amount,
            fee: d.fee,
            reference: d.memo?.value,
          },
        ]
      : [];
  });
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
    (c) => c.id === id || String(c.id) === memo || c.openInvoices.some((i) => i.reference === memo),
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
  const settled = deposits.flatMap((d, at) => (d.chain?.settled ? [{ at, deposit: d }] : []));
  return results.map(({ deposit, result }, at): Analysed => {
    if (result.status === 'own') return { status: 'own', deposit };
    if (result.status === 'attributed')
      return { status: 'attributed', deposit, customerId: result.customerId, via: result.via };
    const before = arrivedBefore(deposits, at);
    const earlier = settled.filter((s) => before(s.at)).map((s) => s.deposit);
    return {
      status: 'exception',
      exception: result,
      candidates: rankCandidates(
        result,
        withoutPaidInvoices(customers, earlier),
        history(deposit.sender).filter((h) => before(h.at)),
        named(deposit.sender).filter((n) => before(n.at)),
      ).slice(0, TOP),
    };
  });
}
