import { classify, namedId } from "./classify.js";
import { invoiceFor, rankCandidates } from "./rank.js";
const TOP = 3;
export const candidateLine = (c, index) => `  ${String(index + 1)}. ${c.label} (id ${String(c.customerId)}), score ${String(c.score)}: ${c.evidence.join(' ')}`;
export function openAfter(invoices, paid) {
    const left = [...invoices];
    const named = (p) => Number(p.reference !== undefined);
    for (const p of paid.toSorted((a, b) => named(b) - named(a))) {
        const invoice = left.find((i) => i.amount === p.amount && i.reference === p.reference) ?? invoiceFor(left, p);
        if (invoice && !invoice.recurring)
            left.splice(left.indexOf(invoice), 1);
    }
    return left;
}
function withoutPaidInvoices(customers, earlier) {
    const paid = earlier.flatMap((d) => {
        const s = d.chain?.settled;
        return (s?.kind === 'credit' || s?.kind === 'release') && s.customerId !== undefined
            ? [{ customerId: s.customerId, amount: d.amount, sourceChain: d.sourceChain, reference: d.memo?.value }]
            : [];
    });
    return customers.map((c) => ({
        ...c,
        openInvoices: openAfter(c.openInvoices, paid.filter((x) => x.customerId === String(c.id))),
    }));
}
function namedCustomer(deposit, customers) {
    const settled = deposit.chain?.settled;
    if ((settled?.kind === 'credit' || settled?.kind === 'release') && settled.customerId !== undefined)
        return BigInt(settled.customerId);
    const id = namedId(deposit);
    const memo = deposit.memo?.value;
    if (id === null && memo === undefined)
        return undefined;
    const named = customers.find((c) => c.id === id || String(c.id) === memo || c.openInvoices.some((i) => i.reference === memo));
    return named?.id ?? null;
}
function arrivedBefore(deposits, at) {
    const stray = deposits[at]?.chain?.ledger;
    return new Set(deposits.flatMap((d, i) => {
        const ledger = d.chain?.ledger;
        const before = ledger !== undefined && stray !== undefined && ledger !== stray ? ledger < stray : i < at;
        return before ? [i] : [];
    }));
}
export function analyse(deposits, customers, treasury) {
    const own = new Set(treasury.ownAccounts);
    const results = deposits.map((deposit) => ({
        deposit,
        result: own.has(deposit.sender) && !deposit.chain?.settled
            ? { status: 'own' }
            : classify(deposit, customers, treasury),
    }));
    const history = (before) => results.flatMap(({ deposit, result }, i) => before.has(i) && result.status === 'attributed'
        ? [{ sender: deposit.sender, customerId: result.customerId, txHash: deposit.txHash }]
        : []);
    const unattributed = (before) => results.flatMap(({ deposit, result }, i) => {
        if (!before.has(i) || result.status !== 'exception')
            return [];
        const customerId = namedCustomer(deposit, customers);
        return customerId === undefined ? [] : [{ sender: deposit.sender, customerId, txHash: deposit.txHash }];
    });
    return results.map(({ deposit, result }, at) => {
        if (result.status === 'own')
            return { status: 'own', deposit };
        if (result.status === 'attributed')
            return { status: 'attributed', deposit, customerId: result.customerId, via: result.via };
        const before = arrivedBefore(deposits, at);
        const earlier = deposits.filter((_, i) => before.has(i));
        return {
            status: 'exception',
            exception: result,
            candidates: rankCandidates(result, withoutPaidInvoices(customers, earlier), history(before), unattributed(before)).slice(0, TOP),
        };
    });
}
