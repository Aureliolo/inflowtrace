import type { Payment } from './horizon.ts';
import { historiesBySender } from './rows.ts';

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
  const senders = historiesBySender(deposits);
  return odd.map((deposit) => {
    const used = [...(senders.get(deposit.sender)?.memos ?? [])].filter(isNumber);
    const [usual, another] = new Set(used.map(bare));
    return { deposit, ...(usual !== undefined && another === undefined && { usual }) };
  });
}
