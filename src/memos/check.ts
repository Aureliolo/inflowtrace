import type { Payment } from './horizon.ts';
import { ownerOf } from './owner.ts';

export interface Tally {
  checked: number;
  likely: { right: number; wrong: number };
  possible: { right: number; wrong: number };
  shared: number;
  unknown: number;
  lastMemo: { right: number; wrong: number; silent: number };
  refundEverything: { right: number; wrong: number };
  likelySenders: string[];
}

const emptyTally = (): Tally => ({
  checked: 0,
  likely: { right: 0, wrong: 0 },
  possible: { right: 0, wrong: 0 },
  shared: 0,
  unknown: 0,
  lastMemo: { right: 0, wrong: 0, silent: 0 },
  refundEverything: { right: 0, wrong: 0 },
  likelySenders: [],
});

export function check(deposits: readonly Payment[], account: string, checkFrom: string): Tally {
  const tally = emptyTally();
  const history = new Map<string, string[]>();
  const likelySenders = new Set<string>();
  for (const deposit of deposits) {
    const { memo, sender } = deposit;
    if (memo === null) continue;
    const earlier = history.get(sender) ?? [];
    if (deposit.time >= checkFrom) {
      const found = ownerOf(deposit, account, earlier);
      tally.checked += 1;
      if (found.answer === 'shared' || found.answer === 'unknown') tally[found.answer] += 1;
      else tally[found.answer][found.owner === memo ? 'right' : 'wrong'] += 1;
      if (found.answer === 'likely') likelySenders.add(sender);
      const last = earlier.at(-1);
      tally.lastMemo[last === undefined ? 'silent' : last === memo ? 'right' : 'wrong'] += 1;
      tally.refundEverything.wrong += 1;
    }
    history.set(sender, [...earlier, memo]);
  }
  tally.likelySenders = [...likelySenders];
  return tally;
}

export function total(tallies: readonly Tally[]): Tally {
  const sum = emptyTally();
  for (const tally of tallies) {
    sum.checked += tally.checked;
    sum.shared += tally.shared;
    sum.unknown += tally.unknown;
    for (const key of ['likely', 'possible', 'lastMemo', 'refundEverything'] as const) {
      sum[key].right += tally[key].right;
      sum[key].wrong += tally[key].wrong;
    }
    sum.lastMemo.silent += tally.lastMemo.silent;
  }
  sum.likelySenders = [...new Set(tallies.flatMap((tally) => tally.likelySenders))];
  return sum;
}
