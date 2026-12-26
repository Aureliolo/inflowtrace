import { parseDestination, sameAddress } from './address.ts';
import { memoIsId } from './classify.ts';
import type { Customer, Deposit, Exception, Invoice } from './types.ts';
import { formatUsdc } from './format.ts';
import { isOwnKey } from './own-keys.ts';
import { MAX_FAST_BPS } from '../burn/fee.ts';
import { STEADY_FROM } from './steady.ts';

export interface PastDeposit {
  readonly sender: string;
  readonly customerId: bigint;
  readonly txHash: string;
}

export type NamedDeposit = Omit<PastDeposit, 'customerId'> & { readonly customerId: bigint | null };

export interface Candidate {
  readonly customerId: bigint;
  readonly label: string;
  readonly score: number;
  readonly evidence: readonly string[];
  readonly kinds: readonly (keyof typeof SCORE)[];
  readonly invoice?: Invoice;
}

export const SCORE = {
  exactId: 80,
  steadySender: 65,
  sender: 50,
  invoice: 30,
  usualAmount: 15,
  nearMemo: 20,
  nearId: 40,
} as const;
const MIN_NEAR_LENGTH = 2;
const BPS_DENOMINATOR = 10_000n;

export interface Paid {
  amount: bigint;
  fee?: bigint | undefined;
  sourceChain?: Deposit['sourceChain'] | undefined;
  reference?: string | undefined;
  time?: number;
}

export const unrecorded = ({ fee, sourceChain }: Paid): boolean => fee === undefined && typeof sourceChain === 'number';

const withinFastFee = (gap: bigint, asked: bigint): boolean => gap * BPS_DENOMINATOR <= asked * BigInt(MAX_FAST_BPS);

export const covers = (paid: Paid, asked: bigint, margin = unrecorded(paid)): boolean => {
  const short = asked - paid.amount - (paid.fee ?? 0n);
  return short <= 0n || (margin && withinFastFee(short, asked));
};

export const closes = (paid: Paid, asked: bigint): boolean =>
  covers(paid, asked) &&
  (paid.amount <= asked + (paid.fee ?? 0n) || (unrecorded(paid) && withinFastFee(paid.amount - asked, asked)));

export const exactInvoice = (invoices: readonly Invoice[], { amount, fee, reference }: Paid): Invoice | undefined => {
  const sent = amount + (fee ?? 0n);
  return (
    invoices.find((i) => (i.amount === amount || i.amount === sent) && i.reference === reference) ??
    invoices.find((i) => i.amount === amount) ??
    invoices.find((i) => i.amount === sent)
  );
};

export const nearInvoice = (invoices: readonly Invoice[], paid: Paid): Invoice | undefined => {
  const sent = paid.amount + (paid.fee ?? 0n);
  const gap = ({ amount }: Invoice): bigint => (amount > sent ? amount - sent : sent - amount);
  return invoices
    .filter((i) => closes(paid, i.amount))
    .toSorted((a, b) => Number(a.recurring === true) - Number(b.recurring === true) || Number(gap(a) - gap(b)))[0];
};

export const invoiceFor = (
  invoices: readonly Invoice[],
  { amount, sourceChain, fee, memo }: Pick<Deposit, 'amount' | 'sourceChain' | 'fee' | 'memo'>,
): Invoice | undefined => {
  const paid = { amount, sourceChain, fee, reference: memo?.value };
  return exactInvoice(invoices, paid) ?? nearInvoice(invoices, paid);
};

export function nearMiss(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < MIN_NEAR_LENGTH) return false;
  if (a.length !== b.length) {
    const [short, long] = a.length < b.length ? [a, b] : [b, a];
    return Array.from(long, (_, i) => long.slice(0, i) + long.slice(i + 1)).includes(short);
  }
  const diff = Array.from(a, (c, i) => (c === b[i] ? -1 : i)).filter((i) => i >= 0);
  const [i, j] = diff;
  if (diff.length === 1) return true;
  return diff.length === 2 && i !== undefined && j !== undefined && j === i + 1 && a[i] === b[j] && a[j] === b[i];
}

function steadyFrom(
  { deposit }: Exception,
  customers: readonly Customer[],
  history: readonly PastDeposit[],
  named: readonly NamedDeposit[],
): { customerId: bigint; deposits: number } | undefined {
  if (isOwnKey(deposit.sender)) return undefined;
  const earlier = history.filter((h) => h.txHash !== deposit.txHash && sameAddress(h.sender, deposit.sender));
  const customerId = earlier[0]?.customerId;
  const deposits = new Set(earlier.map((h) => h.txHash)).size;
  if (customerId === undefined || deposits < STEADY_FROM) return undefined;
  const shared =
    earlier.some((h) => h.customerId !== customerId) ||
    named.some(
      (n) => n.txHash !== deposit.txHash && n.customerId !== customerId && sameAddress(n.sender, deposit.sender),
    ) ||
    customers.some((c) => c.id !== customerId && c.knownSenders.some((s) => sameAddress(s, deposit.sender)));
  return shared ? undefined : { customerId, deposits };
}

function evidenceFor(
  exception: Exception,
  customer: Customer,
  history: readonly PastDeposit[],
  steady: ReturnType<typeof steadyFrom>,
): { score: number; evidence: string[]; kinds: (keyof typeof SCORE)[]; invoice?: Invoice } {
  const { deposit } = exception;
  const found: { kind: keyof typeof SCORE; score: number; text: string }[] = [];
  const seen =
    !isOwnKey(deposit.sender) &&
    (customer.knownSenders.some((s) => sameAddress(s, deposit.sender)) ||
      history.some((h) => h.customerId === customer.id && sameAddress(h.sender, deposit.sender)));
  if (steady?.customerId === customer.id)
    found.push({
      kind: 'steadySender',
      score: SCORE.steadySender,
      text: `${String(steady.deposits)} earlier deposits from this sender, all for this customer.`,
    });
  else if (seen)
    found.push({
      kind: 'sender',
      score: SCORE.sender,
      text: 'The same sender address was seen before for this customer.',
    });

  const invoice = invoiceFor(customer.openInvoices, deposit);
  if (invoice) {
    const name = `${invoice.recurring ? 'recurring charge' : 'open invoice'} ${invoice.reference}`;
    const stays = invoice.recurring ? ' A recurring charge stays open after a payment.' : '';
    found.push({
      kind: 'invoice',
      score: SCORE.invoice,
      text:
        (invoice.amount === deposit.amount
          ? `The amount ${formatUsdc(deposit.amount)} equals ${name}.`
          : deposit.fee !== undefined
            ? `The amount ${formatUsdc(deposit.amount)} matches ${name} (${formatUsdc(invoice.amount)}) once the ${formatUsdc(deposit.fee)} USDC transfer fee is counted.`
            : deposit.amount > invoice.amount
              ? `The amount ${formatUsdc(deposit.amount)} is ${name} (${formatUsdc(invoice.amount)}) plus at most the ${String(MAX_FAST_BPS)} basis points a fast transfer can add.`
              : `The amount ${formatUsdc(deposit.amount)} is ${name} (${formatUsdc(invoice.amount)}) less at most the ${String(MAX_FAST_BPS)} basis points a fast transfer can take.`) +
        stays,
    });
  } else if (customer.usualAmounts.includes(deposit.amount)) {
    found.push({
      kind: 'usualAmount',
      score: SCORE.usualAmount,
      text: `The amount ${formatUsdc(deposit.amount)} is one this customer usually pays.`,
    });
  }

  const issued = [String(customer.id), ...customer.openInvoices.map((i) => i.reference)];
  const memo = deposit.memo?.value;
  const closeMemo =
    memo === undefined ? undefined : issued.find((m) => !memoIsId(memo, customer.id) && nearMiss(memo, m));
  if (closeMemo !== undefined) {
    found.push({
      kind: 'nearMemo',
      score: SCORE.nearMemo,
      text: `The memo "${memo ?? ''}" is one edit from the issued "${closeMemo}".`,
    });
  }

  const destination = parseDestination(deposit.destination);
  const recipient = destination && 'id' in destination ? destination.id : deposit.hookCustomerId;
  if (recipient !== null && String(recipient) === String(customer.id)) {
    found.push({
      kind: 'exactId',
      score: SCORE.exactId,
      text: `The recipient id ${String(recipient)} is exactly this customer's issued id.`,
    });
  }
  if (
    exception.reason === 'MEMO_WRONG_TYPE' &&
    deposit.memo?.type === 'text' &&
    memoIsId(deposit.memo.value, customer.id)
  ) {
    found.push({
      kind: 'exactId',
      score: SCORE.exactId,
      text: `The memo "${deposit.memo.value}" is ${deposit.memo.value === String(customer.id) ? 'exactly ' : ''}this customer's issued id, but it is not an id memo.`,
    });
  }
  if (recipient !== null && nearMiss(String(recipient), String(customer.id))) {
    found.push({
      kind: 'nearId',
      score: SCORE.nearId,
      text: `The recipient id ${String(recipient)} is one edit from the issued id ${String(customer.id)}.`,
    });
  }
  return {
    score: found.reduce((sum, f) => sum + f.score, 0),
    evidence: found.map((f) => f.text),
    kinds: found.map((f) => f.kind),
    ...(invoice && { invoice }),
  };
}

const senderOnly = (c: Candidate): boolean => c.kinds.length === 1 && c.kinds[0] === 'sender';

export function rankCandidates(
  exception: Exception,
  customers: readonly Customer[],
  history: readonly PastDeposit[],
  named: readonly NamedDeposit[] = [],
): Candidate[] {
  const steady = steadyFrom(exception, customers, history, named);
  const ranked = customers
    .map((c) => ({ customerId: c.id, label: c.label, ...evidenceFor(exception, c, history, steady) }))
    .filter((c) => c.evidence.length > 0)
    .sort((a, b) => b.score - a.score || (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0));
  const shared = ranked.filter(senderOnly);
  if (shared.length < 2) return ranked;
  const text = `The same sender address was seen before for ${String(shared.length)} customers, so it does not say whose this is.`;
  return ranked.map((c) => (senderOnly(c) ? { ...c, evidence: [text] } : c));
}
