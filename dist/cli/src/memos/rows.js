import { STEADY_FROM } from "../recovery/rank.js";
import { historyOf, ownerOf } from "./owner.js";
const SENDER_PAGES = 5;
const ENOUGH_DEPOSITS = 30;
export function memosInWindow(deposits, sender) {
    return historyOf(deposits.filter((d) => d.sender === sender)).memos.size;
}
export function readSender(ledger, account, deposit) {
    return ledger.deposits(deposit.sender, account, { cursor: deposit.token, maxPages: SENDER_PAGES });
}
export function unlessNewMemos(found, deposits, distinct) {
    const { answer, earlier, memos, historyCutOffAt } = found;
    if (answer !== 'possible' || earlier >= STEADY_FROM)
        return found;
    if (deposits < ENOUGH_DEPOSITS || (deposits - distinct) * 10 >= deposits)
        return found;
    return { answer: 'unknown', earlier, memos, ...(historyCutOffAt !== undefined && { historyCutOffAt }) };
}
export function ownerFrom(sent, from, deposits, deposit) {
    const seen = [...deposits, ...(sent?.payments ?? [])].filter((d) => d.token < deposit.token && d.sender === deposit.sender);
    const cutOffAt = sent === undefined ? from : sent.opened ? undefined : (sent.oldestAt ?? deposit.time);
    const named = deposits.flatMap((d) => (d.token < deposit.token && d.memo !== null ? [d.memo] : []));
    return unlessNewMemos(ownerOf(historyOf(seen), cutOffAt), named.length, new Set(named).size);
}
export async function ownerOfDeposit(ledger, account, from, deposits, deposit) {
    return ownerFrom(await readSender(ledger, account, deposit), from, deposits, deposit);
}
