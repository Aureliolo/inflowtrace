import { historyOf, ownerOf, remember } from "./owner.js";
import { unlessNewMemos } from "./rows.js";
const emptyTally = () => ({
    checked: 0,
    likely: { right: 0, wrong: 0 },
    possible: { right: 0, wrong: 0 },
    shared: 0,
    unknown: 0,
    lastMemo: { right: 0, wrong: 0, silent: 0 },
    refundEverything: { right: 0, wrong: 0 },
    likelySenders: [],
});
export function check(deposits, checkFrom) {
    const tally = emptyTally();
    const senders = new Map();
    const likelySenders = new Set();
    const known = deposits.filter((deposit) => deposit.memo !== null);
    const accountMemos = new Set();
    let remembered = 0;
    for (const transaction of Map.groupBy(known, (deposit) => deposit.hash).values()) {
        for (const { memo, sender, time } of transaction) {
            if (memo === null || time < checkFrom)
                continue;
            const history = senders.get(sender);
            const found = unlessNewMemos(ownerOf(history ?? historyOf()), remembered, accountMemos.size);
            tally.checked += 1;
            if (found.answer === 'shared' || found.answer === 'unknown')
                tally[found.answer] += 1;
            else
                tally[found.answer][found.owner === memo ? 'right' : 'wrong'] += 1;
            if (found.answer === 'likely')
                likelySenders.add(sender);
            const last = history?.last;
            tally.lastMemo[last === undefined ? 'silent' : last === memo ? 'right' : 'wrong'] += 1;
            tally.refundEverything.wrong += 1;
        }
        for (const deposit of transaction) {
            const history = senders.get(deposit.sender) ?? historyOf();
            remember(history, deposit);
            if (deposit.memo !== null) {
                history.last = deposit.memo;
                accountMemos.add(deposit.memo);
                remembered += 1;
            }
            senders.set(deposit.sender, history);
        }
    }
    tally.likelySenders = [...likelySenders];
    return tally;
}
export function total(tallies) {
    const sum = emptyTally();
    for (const tally of tallies) {
        sum.checked += tally.checked;
        sum.shared += tally.shared;
        sum.unknown += tally.unknown;
        for (const key of ['likely', 'possible', 'lastMemo', 'refundEverything']) {
            sum[key].right += tally[key].right;
            sum[key].wrong += tally[key].wrong;
        }
        sum.lastMemo.silent += tally.lastMemo.silent;
    }
    sum.likelySenders = [...new Set(tallies.flatMap((tally) => tally.likelySenders))];
    return sum;
}
