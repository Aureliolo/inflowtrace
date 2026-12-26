import type { Payment } from './horizon.ts';
import { historyOf, type History } from './owner.ts';
import { historiesBySender, unlessNewMemos, type SenderRead } from './rows.ts';

const ENOUGH_MEMOS = 20;
const ONE_IN = 20;
const ENOUGH_NUMBERS = 500;
const OTHER_LENGTH_ONE_IN = 100;
const AROUND = /^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu;

export const STROOP = 1n;

const bare = (memo: string): string => memo.replace(AROUND, '');
const isNumber = (memo: string): boolean => /^\d+$/.test(bare(memo));
const hasMemo = (deposit: Payment): deposit is Payment & { readonly memo: string } => deposit.memo !== null;

export const digitsText = (count: number): string => `${String(count)} ${count === 1 ? 'digit' : 'digits'}`;

export interface OddMemo {
  readonly deposit: Payment;
  readonly usual?: string;
  readonly digits?: { readonly has: number; readonly usual: number };
  readonly oneTypo?: true;
}

export function usualLength(deposits: readonly Payment[]): number | undefined {
  const numbers = deposits.filter(hasMemo).filter(({ memo }) => isNumber(memo));
  if (numbers.length < ENOUGH_NUMBERS) return undefined;
  const lengths = Map.groupBy(numbers, ({ memo }) => bare(memo).length);
  const [usual] = [...lengths].toSorted(([, a], [, b]) => b.length - a.length);
  if (usual === undefined || (numbers.length - usual[1].length) * OTHER_LENGTH_ONE_IN > numbers.length)
    return undefined;
  return usual[0];
}

function oneTypo(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return (
    long.length === short.length + 1 && Array.from(long, (_, i) => long.slice(0, i) + long.slice(i + 1)).includes(short)
  );
}

function numberRow(
  deposit: Payment & { readonly memo: string },
  length: number,
  sent: SenderRead,
  deposits: readonly Payment[],
  account: History,
): OddMemo {
  const memo = bare(deposit.memo);
  const row = { deposit, digits: { has: memo.length, usual: length } };
  if (!sent?.opened) return row;
  const earlier = [...deposits, ...sent.payments]
    .filter(hasMemo)
    .filter((d) => d.sender === deposit.sender && d.token < deposit.token)
    .filter((d) => isNumber(d.memo) && bare(d.memo).length === length)
    .map((d) => ({ ...d, memo: bare(d.memo) }));
  const { transactions, memos } = historyOf(earlier);
  const [usual, another] = memos;
  if (usual === undefined || another !== undefined) return row;
  const found = { answer: 'possible', owner: usual, earlier: transactions.size, memos: 1 } as const;
  const { owner } = unlessNewMemos(found, account);
  if (owner === undefined) return row;
  return { ...row, usual: owner, ...(oneTypo(memo, owner) && { oneTypo: true }) };
}

export function oddMemos(
  deposits: readonly Payment[],
  sentBy: ReadonlyMap<bigint, SenderRead> = new Map(),
): OddMemo[] | undefined {
  const memoed = deposits.filter(hasMemo);
  const words = memoed.filter(({ memo }) => !isNumber(memo));
  if (memoed.length < ENOUGH_MEMOS || words.length * ONE_IN > memoed.length) return undefined;
  const account = historyOf(deposits);
  const senders = historiesBySender(memoed.filter(({ memo }) => isNumber(memo)));
  const length = usualLength(deposits);
  return memoed.flatMap((deposit) => {
    if (isNumber(deposit.memo)) {
      if (length === undefined || bare(deposit.memo).length === length) return [];
      return [numberRow(deposit, length, sentBy.get(deposit.token), deposits, account)];
    }
    const sent = senders.get(deposit.sender);
    const [usual, another] = new Set([...(sent?.memos ?? [])].map(bare));
    if (sent === undefined || usual === undefined || another !== undefined) return [{ deposit }];
    const earlier = sent.transactions.size;
    const { owner } = unlessNewMemos({ answer: 'possible', owner: usual, earlier, memos: 1 }, account);
    return [{ deposit, ...(owner !== undefined && { usual: owner }) }];
  });
}
