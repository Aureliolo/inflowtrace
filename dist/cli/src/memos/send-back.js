import { Account, Asset, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk/base';
import { parseUnits } from 'viem';
import { STELLAR_DECIMALS } from "../cctp.js";
import { STEADY_FROM } from "../recovery/steady.js";
import { formatUsdc, UNIT } from "../recovery/usdc.js";
import { asksForMemo, assetOf, depositOf, listingOf, memoOf, NETWORKS, PAYMENT_TYPES, usdcLine, } from "./horizon.js";
import { printable } from "./owner.js";
import { overBar, ownerFrom, readSender } from "./rows.js";
const FEE_STROOPS = '10000';
const VALID_SECONDS = 3600;
const MANY_ADDRESSES = 20;
const QUESTIONED = new Set(['muxed', 'listed', 'flag', 'shared']);
const assetId = (asset, network) => asset === 'XLM' ? 'native' : `USDC:${network.usdcIssuer}`;
const utc = (time) => `${time.slice(0, 10)} ${time.slice(11, 16)} UTC`;
const hexOf = (base64) => Array.from(atob(base64), (byte) => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('');
function counted(op, network) {
    const asset = assetOf(op, network);
    const { from, to, amount } = op;
    if (!op.transaction_successful || !PAYMENT_TYPES.has(op.type) || asset === undefined)
        return [];
    if (from === undefined || to === undefined || amount === undefined)
        return [];
    const { memo_type: type, memo = '' } = op.transaction;
    return [
        {
            from,
            to,
            asset,
            amount: parseUnits(amount, STELLAR_DECIMALS),
            token: BigInt(op.paging_token),
            time: op.created_at,
            hash: op.transaction_hash,
            memo: memoOf(op),
            returns: type === 'return' ? hexOf(memo) : undefined,
        },
    ];
}
const memosIn = (payments) => new Set(payments.flatMap((p) => p.memo ?? [])).size;
function sharedText(payments, recent, sender, account, owner) {
    const big = payments.filter((p) => p.amount >= UNIT);
    const paid = Map.groupBy(big.filter((p) => p.from === sender && p.to !== sender), (p) => p.to);
    const here = paid.get(account) ?? [];
    const changed = owner.owner !== undefined && here.some((p) => p.memo !== null && p.memo !== owner.owner);
    const used = Math.max(owner.answer === 'shared' ? owner.memos : 0, changed ? 2 : 0, ...Array.from(paid.values(), memosIn));
    if (used >= 2)
        return `The sender used ${String(used)} memos at one address, so it may pay for several customers.`;
    const received = memosIn(big.filter((p) => p.to === sender && p.from !== sender));
    if (received >= 2)
        return `The sender receives payments with ${String(received)} different memos, so customers may share it.`;
    if (paid.size > MANY_ADDRESSES)
        return `The sender paid ${String(paid.size)} addresses in its last 200 payments, so customers may share it.`;
    const muxed = recent.some((op) => (op.from === sender && op.from_muxed !== undefined) || (op.to === sender && op.to_muxed !== undefined));
    return muxed ? 'The sender uses muxed addresses, so it may pay for several customers.' : undefined;
}
function listedText({ name, tags = [] }) {
    const memo = tags.includes('memo-required') ? ' It needs a memo, and we do not know which one.' : '';
    return `StellarExpert lists the sender as ${printable(name)}. Its customers may share that account.${memo}`;
}
function uncoveredText(ops, account) {
    const done = ops.filter((op) => op.transaction_successful);
    const merged = done.some((op) => op.into === account);
    if (!merged && !done.some((op) => op.asset_balance_changes?.some((change) => change.to === account)))
        return undefined;
    return `This money came by ${merged ? 'an account merge' : 'a contract call'}, which this check does not cover.`;
}
function maybeText(paid, account, others) {
    const who = paid.from === account ? 'This account' : `Another account, ${paid.from},`;
    const more = others === 0 ? '' : ` ${String(others)} other later payment${others === 1 ? '' : 's'} may be it too.`;
    return (`${who} paid the sender ${formatUsdc(paid.amount)} ${paid.asset} on ${utc(paid.time)}, after the deposit. ` +
        `That may be the refund. Check transaction ${paid.hash}.${more}`);
}
function canReceive(sender, { asset, amount }, network) {
    if (asset === 'XLM')
        return true;
    const line = usdcLine(sender, network);
    return line?.authorized === true && line.room >= amount;
}
function refusal(code, text, deposit, link, ask = QUESTIONED.has(code)) {
    return {
        ok: false,
        code,
        text,
        ask,
        ...(deposit !== undefined && { deposit }),
        ...(link !== undefined && { link }),
    };
}
const offeredAsset = (id, network) => ['XLM', 'USDC'].find((asset) => assetId(asset, network) === id);
function partNote(returns, deposit) {
    const returned = returns.reduce((sum, p) => (p.asset === deposit.asset ? sum + p.amount : sum), 0n);
    return returns[0]?.asset === deposit.asset && returned < deposit.amount
        ? ` Only ${formatUsdc(returned)} of ${formatUsdc(deposit.amount)} ${deposit.asset} came back.`
        : '';
}
async function acceptedOffers(ledger, account, deposit, network) {
    const since = (await ledger.operations(deposit.sender)).filter((op) => op.transaction_successful && BigInt(op.paging_token) > deposit.token);
    if (!since.some((op) => op.type === 'create_claimable_balance' && op.source_account === account))
        return [];
    const found = [];
    for (const claim of since) {
        if (claim.type !== 'claim_claimable_balance' || claim.source_account !== deposit.sender)
            continue;
        const made = (await ledger.balanceOperations(claim.balance_id ?? '')).find((op) => op.type === 'create_claimable_balance');
        const asset = offeredAsset(made?.asset, network);
        if (made?.source_account !== account || BigInt(made.paging_token) <= deposit.token || asset === undefined)
            continue;
        const { memo_type: type, memo = '' } = made.transaction ?? {};
        found.push({
            asset,
            amount: parseUnits(made.amount ?? '0', STELLAR_DECIMALS),
            returns: type === 'return' ? hexOf(memo) : undefined,
            time: claim.created_at,
            hash: claim.transaction_hash,
        });
    }
    return found;
}
export async function checkSendBack(ledger, io, network, account, hash, history) {
    let service = 'Horizon';
    try {
        // The sequence is read first, so a refund sent after this read makes ours fail.
        const pooled = 'passphrase' in network ? await ledger.account(account) : undefined;
        if ('passphrase' in network && pooled === undefined)
            throw new Error('The pooled account was not read.');
        const ops = (await ledger.paymentsIn(hash)) ?? [];
        const found = ops.flatMap((op) => {
            const deposit = depositOf(op, account, network);
            return deposit?.memo === null ? [{ deposit, muxed: op.from_muxed }] : [];
        });
        const [first] = found;
        if (!first)
            return refusal('not-found', uncoveredText(ops, account) ??
                `Horizon shows no deposit of 1 unit or more without a memo to this account in transaction ${hash}.`);
        const { deposit, muxed } = first;
        const sender = await ledger.account(deposit.sender);
        let listing;
        let ownDomain;
        if ('directory' in network) {
            service = 'StellarExpert';
            listing = await listingOf(io.fetch, network.directory, deposit.sender);
            if (listing?.domain !== undefined &&
                (await listingOf(io.fetch, network.directory, account))?.domain === listing.domain)
                ownDomain = listing.domain;
            service = 'Horizon';
        }
        const recent = (await ledger.recent(deposit.sender)) ?? [];
        const read = await readSender(ledger, account, deposit);
        const owner = ownerFrom(read, deposit.time, [], deposit, history);
        const refuse = (code, text, link, ask) => refusal(code, text, deposit, link, ask);
        const payments = recent.flatMap((op) => counted(op, network));
        const later = payments.filter((p) => p.from === account && p.to === deposit.sender && p.token > deposit.token);
        const returns = later.filter((p) => p.returns === deposit.hash);
        const [sent] = returns;
        if (sent) {
            return refuse('already', `Sent back ${formatUsdc(sent.amount)} ${sent.asset} on ${utc(sent.time)} in transaction ${sent.hash}.${partNote(returns, deposit)}`, `tx/${sent.hash}`);
        }
        const [offer] = (await ledger.openOffers(deposit.sender, account)).filter((o) => o.asset === assetId(deposit.asset, network) && o.last_modified_time >= deposit.time);
        if (offer)
            return refuse('offered', `An offer of ${formatUsdc(parseUnits(offer.amount, STELLAR_DECIMALS))} ${deposit.asset} to the sender, ` +
                `made on ${utc(offer.last_modified_time)}, is open and not accepted yet. It is balance ${offer.id}.`, `claimable-balance/${offer.id}`);
        const accepted = await acceptedOffers(ledger, account, deposit, network);
        const offersBack = accepted.filter((o) => o.returns === deposit.hash);
        const [claimed] = offersBack;
        if (claimed)
            return refuse('already', `The sender accepted an offer of ${formatUsdc(claimed.amount)} ${claimed.asset} on ${utc(claimed.time)}, ` +
                `so it was sent back. Check transaction ${claimed.hash}.${partNote(offersBack, deposit)}`, `tx/${claimed.hash}`);
        const loose = accepted.find((o) => o.returns === undefined && o.asset === deposit.asset);
        if (loose)
            return refuse('maybe', `The sender accepted an offer of ${formatUsdc(loose.amount)} ${loose.asset} from this account on ` +
                `${utc(loose.time)}, after the deposit. That may be the refund. Check transaction ${loose.hash}.`, `tx/${loose.hash}`);
        if (found.length > 1)
            return refuse('several', 'This transaction holds several payments to this account. Handle it by hand.');
        const malicious = listing?.tags?.some((tag) => tag === 'malicious' || tag === 'unsafe') === true;
        if (muxed !== undefined)
            return refuse('muxed', `The sender paid from ${muxed}, one customer of a shared account.`, `account/${muxed}`, !malicious && ownDomain === undefined);
        const gap = (p) => deposit.amount - p.amount;
        const named = (p) => p.returns === deposit.hash;
        const near = (p) => named(p) || (gap(p) >= 0n && gap(p) <= UNIT);
        const distance = (p) => (gap(p) < 0n ? -gap(p) : gap(p));
        const suspects = payments
            .filter((p) => p.to === deposit.sender &&
            p.from !== deposit.sender &&
            p.token > deposit.token &&
            (named(p) || (p.returns === undefined && p.asset === deposit.asset && (p.from === account || near(p)))))
            .toSorted((a, b) => Number(near(b)) - Number(near(a)) || Number(distance(a) - distance(b)));
        const [closest] = suspects;
        const askable = listing !== undefined && !malicious && ownDomain === undefined;
        const maybe = (paid) => refuse('maybe', maybeText(paid, account, suspects.length - 1), `tx/${paid.hash}`, askable && paid.from !== account);
        if (closest && near(closest))
            return maybe(closest);
        if (sender === undefined)
            return refuse('closed', "The sender's account no longer exists.");
        if (malicious)
            return refuse('malicious', 'StellarExpert marks the sender as malicious.');
        if (ownDomain !== undefined)
            return refuse('own', `StellarExpert lists the sender and this account under ${printable(ownDomain)}. This may be your own transfer.`);
        if (listing !== undefined)
            return refuse('listed', listedText(listing));
        if (asksForMemo(sender))
            return refuse('flag', "The sender's account needs a memo, and we do not know which one.");
        const shared = sharedText(payments, recent, deposit.sender, account, owner);
        if (shared !== undefined)
            return refuse('shared', shared);
        if (!canReceive(sender, deposit, network))
            return refuse('trustline', `The sender cannot receive ${formatUsdc(deposit.amount)} USDC now.`);
        if (closest)
            return maybe(closest);
        if (!recent.some((op) => op.paging_token === String(deposit.token)))
            return refuse('busy', "The sender's recent payments do not include this deposit, so an earlier refund could be missed. " +
                'Trying again will not help. Check by hand.');
        const memos = new Set(payments
            .filter((p) => p.from === deposit.sender && p.to === account && p.token > deposit.token && p.amount >= UNIT)
            .flatMap((p) => p.memo ?? []));
        const [after] = memos;
        return {
            ok: true,
            deposit,
            owner: history === undefined ? overBar(owner) : owner,
            ...(owner.memos === 0 && memos.size === 1 && after !== undefined && { after }),
            ...(pooled && { sequence: pooled.sequence }),
        };
    }
    catch {
        return refusal('unread', `${service} gave no answer, so the check is not finished.`);
    }
}
export function refundXdr(deposit, account, sequence, network, now) {
    const asset = deposit.asset === 'XLM' ? Asset.native() : new Asset('USDC', network.usdcIssuer);
    return new TransactionBuilder(new Account(account, sequence), {
        fee: FEE_STROOPS,
        networkPassphrase: network.passphrase,
        timebounds: { minTime: 0, maxTime: Math.floor(now.getTime() / 1000) + VALID_SECONDS },
    })
        .addOperation(Operation.payment({ destination: deposit.sender, asset, amount: formatUsdc(deposit.amount) }))
        .addMemo(Memo.return(deposit.hash))
        .build()
        .toXdr();
}
export function unsignedOf({ deposit, sequence }, account, network, now) {
    if (!('passphrase' in network) || sequence === undefined)
        return undefined;
    const until = utc(new Date(now.getTime() + VALID_SECONDS * 1000).toISOString());
    return {
        xdr: refundXdr(deposit, account, sequence, network, now),
        note: `Valid until ${until}. Sign it with the pooled account. If that account sends anything else first, this transaction fails and nothing moves.`,
    };
}
export const headingOf = (result) => {
    if (result.ok)
        return result.after === undefined ? 'No sign against a refund' : 'The sender used a memo after this deposit';
    return result.code === 'already' ? 'Sent back' : 'Do not refund yet';
};
export function passLines({ deposit, owner, after }, network, possibleFrom = STEADY_FROM) {
    const credit = (memo, when) => `The sender used memo ${printable(JSON.stringify(memo))} ${when}. Crediting that customer may be the better step. Ask first.`;
    const before = owner.answer === 'likely' || (owner.answer === 'possible' && owner.earlier >= possibleFrom)
        ? [credit(owner.owner ?? '', 'before')]
        : [];
    return [
        ...(after === undefined ? [] : [credit(after, 'after this deposit, maybe for a new order')]),
        ...before,
        `The sender's account exists and can receive ${deposit.asset}. It does not ask for a memo.`,
        'directory' in network
            ? 'StellarExpert does not list it.'
            : 'StellarExpert lists mainnet accounts only, so it was not asked.',
        `Its last 200 payments show no sign of several customers. Since the deposit, this account has sent it no ${deposit.asset} and no account has paid it the same amount or up to 1 ${deposit.asset} less, apart from any payment whose return memo names another transaction.`,
        "This is not proof. An exchange that nobody has listed can pass. Check your own books first. This check sees an open offer from this account in the same asset, unless another account pays its reserve. It sees an accepted one only where the sender's last 200 operations show both the offer and its acceptance. It does not see offers from other accounts, or refunds to other accounts. A refund from another account shows only as a payment of about the same amount among those 200.",
    ];
}
export const fieldsOf = ({ sender, asset, amount, hash }) => [
    ['Pay to', sender],
    ['Asset', asset],
    ['Amount', formatUsdc(amount)],
    ['Return memo', hash],
];
export const MAINNET_NEXT = 'Enter these in your own system. The return memo marks this deposit as sent back. Inflowtrace builds no mainnet transaction.';
export const questionOf = ({ time, amount, asset, hash }, sender) => `On ${utc(time)} we received ${formatUsdc(amount)} ${asset} with no memo from your account ${sender}, transaction ${hash}. ` +
    'Which of your customers sent it, and which memo should a refund carry?';
