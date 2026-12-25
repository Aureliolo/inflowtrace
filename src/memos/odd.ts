import type { Payment } from './horizon.ts';
import { historyOf } from './owner.ts';
import { historiesBySender, unlessNewMemos } from './rows.ts';

const ENOUGH_MEMOS = 20;
const ONE_IN = 20;
const AROUND = /^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu;

const bare = (memo: string): string => memo.replace(AROUND, '');
const isNumber = (memo: string): boolean => /^\d+$/.test(bare(memo));
const hasMemo = (deposit: Payment): deposit is Payment & { readonly memo: string } => deposit.memo !== null;

interface OddMemo {
  readonly deposit: Payment;
  readonly usual?: string;
}

export function oddMemos(deposits: readonly Payment[]): OddMemo[] | undefined {
  const memoed = deposits.filter(hasMemo);
  const odd = memoed.filter(({ memo }) => !isNumber(memo));
  if (memoed.length < ENOUGH_MEMOS || odd.length * ONE_IN > memoed.length) return undefined;
  const account = historyOf(deposits);
  const senders = historiesBySender(memoed.filter(({ memo }) => isNumber(memo)));
  return odd.map((deposit) => {
    const sent = senders.get(deposit.sender);
    const [usual, another] = new Set([...(sent?.memos ?? [])].map(bare));
    if (sent === undefined || usual === undefined || another !== undefined) return { deposit };
    const earlier = sent.transactions.size;
    const { owner } = unlessNewMemos({ answer: 'possible', owner: usual, earlier, memos: 1 }, account);
    return { deposit, ...(owner !== undefined && { usual: owner }) };
  });
}
