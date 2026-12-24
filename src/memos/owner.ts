import { STEADY_FROM } from '../recovery/steady.ts';
import type { Payment } from './horizon.ts';

const BACKSLASH = String.fromCharCode(92);

export const ANSWERS = {
  likely: 'likely owner',
  possible: 'possible owner',
  shared: 'shared sender',
  unknown: 'unknown sender',
  unnamed: 'no owner named',
} as const;

export interface Owner {
  readonly answer: keyof typeof ANSWERS;
  readonly owner?: string;
  readonly earlier: number;
  readonly memos: number;
  readonly historyCutOffAt?: string;
}

export interface History {
  readonly transactions: Set<string>;
  readonly memos: Set<string>;
}

export function remember({ transactions, memos }: History, { memo, hash }: Payment): void {
  if (memo === null) return;
  transactions.add(hash);
  memos.add(memo);
}

export function historyOf(payments: readonly Payment[] = []): History {
  const history: History = { transactions: new Set(), memos: new Set() };
  for (const payment of payments) remember(history, payment);
  return history;
}

export function ownerOf({ transactions, memos }: History, historyCutOffAt?: string): Owner {
  const counts = {
    earlier: transactions.size,
    memos: memos.size,
    ...(historyCutOffAt !== undefined && { historyCutOffAt }),
  };
  const [first, second] = memos;
  if (first === undefined) return { answer: 'unknown', ...counts };
  if (second !== undefined) return { answer: 'shared', ...counts };
  const likely = transactions.size >= STEADY_FROM && historyCutOffAt === undefined;
  return { answer: likely ? 'likely' : 'possible', owner: first, ...counts };
}

const escapeUnit = (unit: number): string => `${BACKSLASH}u${unit.toString(16).padStart(4, '0')}`;

export const printable = (text: string): string =>
  text.replace(/(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (found) =>
    Array.from({ length: found.length }, (_, i) => escapeUnit(found.charCodeAt(i))).join(''),
  );

export function evidence({ answer, owner = '', earlier, memos, historyCutOffAt }: Owner): string {
  const cut =
    historyCutOffAt === undefined
      ? ''
      : ` The sender's history was cut off: its payments were read back to ${historyCutOffAt} only.`;
  if (answer === 'unknown' || answer === 'unnamed') {
    const why =
      answer === 'unknown'
        ? 'No earlier deposit from this sender was seen.'
        : 'This account gets a new memo for almost every deposit, so an earlier one names nobody.';
    return `${why}${cut} Refunding or asking the sender is a decision for a person.`;
  }
  if (answer === 'shared')
    return (
      `Earlier deposits from this sender used ${String(memos)} memos, so no owner is named.${cut} ` +
      'A refund goes back to an account that pays for several customers, so ask first.'
    );
  const seen =
    earlier === 1
      ? '1 earlier deposit from this sender, with'
      : `${String(earlier)} earlier deposits from this sender, all with`;
  return `${seen} memo ${printable(JSON.stringify(owner))}.${cut}${answer === 'possible' ? ' A person confirms.' : ''}`;
}
