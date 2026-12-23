import { rankCandidates } from '../recovery/rank.ts';
import { REASONS, type Customer } from '../recovery/types.ts';
import type { Payment } from './horizon.ts';

const LIKELY_FROM = 4;

export const ANSWERS = {
  likely: 'likely owner',
  possible: 'possible owner',
  shared: 'shared sender',
  unknown: 'unknown sender',
} as const;

export interface Owner {
  readonly answer: keyof typeof ANSWERS;
  readonly owner?: string;
  readonly earlier: number;
  readonly memos: number;
}

export function ownerOf(deposit: Payment, account: string, earlier: readonly string[]): Owner {
  const memos = [...new Set(earlier)];
  const customers: Customer[] = memos.map((memo, i) => ({
    id: BigInt(i),
    label: memo,
    knownSenders: [],
    usualAmounts: [],
    openInvoices: [],
  }));
  const ranked = rankCandidates(
    {
      deposit: {
        txHash: deposit.hash,
        ledgerTime: Date.parse(deposit.time) / 1000,
        sourceChain: 'stellar',
        sender: deposit.sender,
        amount: deposit.amount,
        asset: deposit.asset,
        destination: account,
        memo: null,
        hookCustomerId: null,
      },
      reason: 'NO_MEMO',
      explanation: REASONS.NO_MEMO,
    },
    customers,
    earlier.map((memo) => ({ sender: deposit.sender, customerId: BigInt(memos.indexOf(memo)) })),
  );
  const counts = { earlier: earlier.length, memos: ranked.length };
  const [first, second] = ranked;
  if (first === undefined) return { answer: 'unknown', ...counts };
  if (second !== undefined) return { answer: 'shared', ...counts };
  return { answer: earlier.length >= LIKELY_FROM ? 'likely' : 'possible', owner: first.label, ...counts };
}

export function evidence({ answer, owner, earlier, memos }: Owner): string {
  if (answer === 'unknown')
    return 'No earlier deposit from this sender was seen. Refunding or asking the sender is a decision for a person.';
  if (answer === 'shared')
    return (
      `Earlier deposits from this sender used ${String(memos)} memos, so no owner is named. ` +
      'A refund goes back to an account that pays for several customers, so ask first.'
    );
  const seen =
    earlier === 1
      ? '1 earlier deposit from this sender, with'
      : `${String(earlier)} earlier deposits from this sender, all with`;
  return `${seen} memo ${JSON.stringify(owner)}.${answer === 'possible' ? ' A person confirms.' : ''}`;
}
