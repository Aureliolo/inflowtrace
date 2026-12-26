import { STEADY_FROM } from "../recovery/steady.js";
import { historyOf, ownerOf } from "./owner.js";
const SENDER_PAGES = 5;
const ENOUGH_DEPOSITS = 30;
export function historiesBySender(deposits) {
    return new Map(Array.from(Map.groupBy(deposits, (d) => d.sender), ([sender, sent]) => [sender, historyOf(sent)]));
}
export function readSender(ledger, account, deposit, least) {
    const options = { cursor: deposit.token, maxPages: SENDER_PAGES, ...(least !== undefined && { least }) };
    return ledger.deposits(deposit.sender, account, options);
}
export function unlessNewMemos(found, { transactions: { size }, memos: distinct }) {
    if (size < ENOUGH_DEPOSITS || (size - distinct.size) * 10 >= size)
        return found;
    return overBar(found);
}
export function overBar(found) {
    const { answer, earlier, memos, withoutMemo = 0, historyCutOffAt } = found;
    if (answer !== 'possible' || earlier >= STEADY_FROM)
        return found;
    return { answer: 'unnamed', earlier, memos, withoutMemo, ...(historyCutOffAt !== undefined && { historyCutOffAt }) };
}
export function ownerFrom(sent, from, deposits, deposit, account = historyOf(deposits)) {
    const seen = [...deposits, ...(sent?.payments ?? [])].filter((d) => d.token < deposit.token && d.sender === deposit.sender && d.hash !== deposit.hash);
    const cutOffAt = sent === undefined ? from : sent.opened ? undefined : (sent.oldestAt ?? deposit.time);
    return unlessNewMemos(ownerOf(historyOf(seen), cutOffAt), account);
}
export async function ownerOfDeposit(ledger, account, from, deposits, deposit) {
    return ownerFrom(await readSender(ledger, account, deposit), from, deposits, deposit);
}
