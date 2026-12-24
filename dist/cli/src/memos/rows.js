import { STEADY_FROM } from "../recovery/steady.js";
import { historyOf, ownerOf } from "./owner.js";
const SENDER_PAGES = 5;
const ENOUGH_DEPOSITS = 30;
export function historiesBySender(deposits) {
    return new Map(Array.from(Map.groupBy(deposits, (d) => d.sender), ([sender, sent]) => [sender, historyOf(sent)]));
}
export function readSender(ledger, account, deposit) {
    return ledger.deposits(deposit.sender, account, { cursor: deposit.token, maxPages: SENDER_PAGES });
}
export function unlessNewMemos(found, { transactions: { size }, memos: distinct }) {
    const { answer, earlier, memos, historyCutOffAt } = found;
    if (answer !== 'possible' || earlier >= STEADY_FROM)
        return found;
    if (size < ENOUGH_DEPOSITS || (size - distinct.size) * 10 >= size)
        return found;
    return { answer: 'unnamed', earlier, memos, ...(historyCutOffAt !== undefined && { historyCutOffAt }) };
}
export function ownerFrom(sent, from, deposits, deposit, account = historyOf(deposits)) {
    const seen = [...deposits, ...(sent?.payments ?? [])].filter((d) => d.token < deposit.token && d.sender === deposit.sender);
    const cutOffAt = sent === undefined ? from : sent.opened ? undefined : (sent.oldestAt ?? deposit.time);
    return unlessNewMemos(ownerOf(historyOf(seen), cutOffAt), account);
}
export async function ownerOfDeposit(ledger, account, from, deposits, deposit) {
    return ownerFrom(await readSender(ledger, account, deposit), from, deposits, deposit);
}
