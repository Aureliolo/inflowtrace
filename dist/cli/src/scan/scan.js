import { Address, FeeBumpTransaction, encodeMuxedContractAddress, Networks, TransactionBuilder, nativeToScVal, scValToNative, xdr, } from '@stellar/stellar-sdk';
import { STELLAR_DOMAIN } from "../burn/chains.js";
import { FORWARDERS } from "../guard/check.js";
import { mintFrom, transferFrom } from "../relayer/arrival.js";
import { parseCctpMessage } from "./message.js";
import { rpcCall } from "./rpc.js";
const PAGE = 200;
// getEvents looks at no more than this many ledgers in one call.
const SPAN = 10_000;
const PARALLEL = 4;
// The oldest ledgers are dropped while a scan runs, so the default start keeps clear of them.
const RETENTION_MARGIN = 100;
const scVal = (b64) => xdr.ScVal.fromXdr(b64, 'base64');
export function filters({ usdc, treasury, receiver }) {
    const symbol = nativeToScVal('transfer', { type: 'symbol' }).toXdr('base64');
    const mint = nativeToScVal('mint', { type: 'symbol' }).toXdr('base64');
    const address = (id) => new Address(id).toScVal().toXdr('base64');
    return [
        { type: 'contract', contractIds: [usdc], topics: [[symbol, '*', address(treasury), '*']] },
        { type: 'contract', contractIds: [usdc], topics: [[symbol, address(receiver), '*', '*']] },
        // A CCTP mint straight to the treasury emits only a mint event, never a transfer.
        { type: 'contract', contractIds: [usdc], topics: [[mint, address(treasury), '*']] },
        { type: 'contract', contractIds: [treasury] },
        {
            type: 'contract',
            contractIds: [receiver],
            topics: [[nativeToScVal('arrival', { type: 'symbol' }).toXdr('base64')]],
        },
    ];
}
async function inBatches(items, run) {
    const done = [];
    for (let at = 0; at < items.length; at += PARALLEL)
        done.push(...(await Promise.all(items.slice(at, at + PARALLEL).map(run))));
    return done;
}
export async function fetchEvents(fetchFn, rpcUrl, filter, startLedger, latestLedger = startLedger) {
    const found = new Map();
    const starts = [startLedger];
    for (let start = startLedger + SPAN; start <= latestLedger; start += SPAN)
        starts.push(start);
    const ranges = starts.map((from, i) => ({ from, to: starts[i + 1] }));
    await inBatches(ranges, async ({ from, to }) => {
        let cursor;
        for (;;) {
            const pagination = { limit: PAGE, ...(cursor && { cursor }) };
            // The RPC refuses a ledger range together with a cursor.
            const params = {
                filters: filter,
                pagination,
                ...(cursor === undefined && { startLedger: from, ...(to !== undefined && { endLedger: to }) }),
            };
            const page = (await rpcCall(fetchFn, rpcUrl, 'getEvents', params));
            for (const event of page.events)
                found.set(event.id, event);
            // The RPC looks at a limited span of ledgers per call, so an empty page only ends the scan once its cursor has reached the latest ledger.
            const at = BigInt(page.cursor.split('-')[0] ?? 0) >> 32n;
            const reached = to === undefined
                ? page.events.length === 0 && at >= BigInt(page.latestLedger)
                : page.events.length < PAGE && at >= BigInt(to - 1);
            if (reached || page.cursor === cursor)
                return;
            cursor = page.cursor;
        }
    });
    return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}
function memoOf(tx) {
    const { type, value } = tx.memo;
    if (type === 'none')
        return null;
    if (typeof value === 'string')
        return { type, value };
    return { type, value: Buffer.from(value ?? []).toString(type === 'text' ? 'utf8' : 'hex') };
}
function receivedMessage(tx, receiver) {
    for (const op of tx.operations) {
        if (op.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract')
            continue;
        const call = op.func.invokeContract;
        if (call.functionName.toString() !== 'receive' ||
            Address.fromScAddress(call.contractAddress).toString() !== receiver)
            continue;
        const native = call.args[0] && scValToNative(call.args[0]);
        if (native instanceof Uint8Array)
            return native;
    }
    return undefined;
}
async function txFacts(fetchFn, target, hash) {
    const { envelopeXdr } = (await rpcCall(fetchFn, target.rpcUrl, 'getTransaction', { hash }));
    const built = TransactionBuilder.fromXdr(envelopeXdr, Networks.TESTNET);
    const tx = built instanceof FeeBumpTransaction ? built.innerTransaction : built;
    const message = receivedMessage(tx, target.receiver);
    return { memo: memoOf(tx), message: message && parseCctpMessage(message, target.receiver), source: tx.source };
}
// pay and receive move the money and then emit their arrival event, so the transfer an arrival booked is the latest matching one before it in the same transaction. The map is keyed by that transfer's event id.
export function bookedArrivals(events, receiver) {
    const booked = new Map();
    const before = new Map();
    for (const event of events) {
        if (event.contractId !== receiver) {
            const transfer = transferFrom(event.topic.map(scVal), scVal(event.value));
            if (transfer)
                before.set(event.txHash, [
                    ...(before.get(event.txHash) ?? []),
                    { id: event.id, from: transfer.from, customerId: transfer.toMuxedId, amount: transfer.amount },
                ]);
            continue;
        }
        const data = scValToNative(scVal(event.value));
        const customerId = data.customer_id ?? undefined;
        const transfers = before.get(event.txHash) ?? [];
        const index = transfers.findLastIndex((t) => t.customerId === customerId &&
            t.amount === data.amount &&
            // A cross-chain arrival is booked only by the receiver's own transfer.
            (data.source_domain === STELLAR_DOMAIN || t.from === receiver));
        const [paid] = index < 0 ? [] : transfers.splice(index, 1);
        if (paid)
            booked.set(paid.id, { sourceDomain: data.source_domain, nonce: `0x${Buffer.from(data.nonce).toString('hex')}` });
    }
    return booked;
}
const onChain = (event, amount, approver, to) => {
    const at = Math.floor(Date.parse(event.ledgerClosedAt) / 1000);
    return {
        ...(approver !== undefined && { approver }),
        ...(to !== undefined && { to }),
        ...(Number.isFinite(at) && { at }),
        amount,
    };
};
export function settlement(event, topics) {
    const name = topics[0] && scValToNative(topics[0]);
    if (name === 'paid_out') {
        const { deposit, amount, approver, to } = scValToNative(scVal(event.value));
        return {
            key: Buffer.from(deposit).toString('hex'),
            settled: { kind: 'payout', txHash: event.txHash, ...onChain(event, amount, approver, to) },
        };
    }
    const postQuantum = name === 'refunded_pq' || name === 'credited_pq';
    const what = postQuantum ? name.slice(0, -3) : name;
    if (what !== 'refunded' && what !== 'credited' && what !== 'released')
        return undefined;
    const data = scValToNative(scVal(event.value));
    const approver = data.approver instanceof Uint8Array ? Buffer.from(data.approver).toString('hex') : data.approver;
    const proof = {
        ...onChain(event, data.amount, approver, what === 'released' ? data.to : undefined),
        ...(postQuantum && { postQuantum: true }),
    };
    const settled = what === 'refunded'
        ? { kind: 'refund', txHash: event.txHash, ...proof }
        : {
            kind: what === 'credited' ? 'credit' : 'release',
            txHash: event.txHash,
            customerId: String(data.customer_id),
            ...proof,
        };
    return { key: `${String(data.source_domain)}:0x${Buffer.from(data.nonce).toString('hex')}`, settled };
}
export async function depositsFrom(events, target, factsOf, receivedBy) {
    const facts = new Map();
    const deposits = [];
    const settlements = new Map();
    const booked = bookedArrivals(events, target.receiver);
    const moves = [];
    for (const event of events) {
        if (event.contractId === target.receiver)
            continue;
        const topics = event.topic.map(scVal);
        if (event.contractId === target.treasury) {
            const found = settlement(event, topics);
            if (found) {
                const credit = settlements.get(found.key);
                settlements.set(found.key, credit?.kind === 'credit' && found.settled.kind === 'release'
                    ? {
                        ...found.settled,
                        creditTx: credit.txHash,
                        ...(credit.approver !== undefined && { approver: credit.approver }),
                    }
                    : found.settled);
            }
            continue;
        }
        const transfer = transferFrom(topics, scVal(event.value)) ?? mintFrom(topics, scVal(event.value));
        if (transfer)
            moves.push({ event, transfer });
    }
    const read = await inBatches(moves, async (move) => {
        const known = facts.get(move.event.txHash) ?? factsOf(move.event.txHash);
        facts.set(move.event.txHash, known);
        const read = { ...move, ...(await known) };
        return receivedBy ? { ...read, message: await receivedBy(move.event.id) } : read;
    });
    for (const { event, transfer, memo, message: received, source } of read) {
        // The message belongs only to the transfer the receiver's receive made into the treasury. A sweep or any other transfer in the transaction never carries it.
        const toTreasury = transfer.to === target.treasury ||
            (transfer.toMuxedId !== undefined &&
                transfer.to === encodeMuxedContractAddress(target.treasury, String(transfer.toMuxedId)));
        const message = transfer.from === target.receiver && toTreasury ? received : undefined;
        const relayed = transfer.from === '' || transfer.from === target.receiver || Object.values(FORWARDERS).includes(transfer.from);
        const chain = { network: 'testnet', ledger: event.ledger, eventId: event.id };
        const arrival = booked.get(event.id);
        if (arrival?.sourceDomain === STELLAR_DOMAIN)
            chain.cctp = { ...arrival, sender: transfer.from };
        if (message)
            chain.cctp = {
                sourceDomain: message.sourceDomain,
                nonce: message.nonce,
                sender: message.sender,
                hookLength: message.hookLength,
                deliveredBy: source,
            };
        deposits.push({
            txHash: event.txHash,
            ledgerTime: Math.floor(Date.parse(event.ledgerClosedAt) / 1000),
            sourceChain: message ? message.sourceDomain : 'stellar',
            sender: message
                ? message.sender
                : relayed
                    ? `unknown (arrived through ${transfer.from || 'a mint'})`
                    : transfer.from,
            amount: transfer.amount,
            asset: transfer.asset,
            destination: transfer.to,
            memo: memo ?? (transfer.toMuxedText === undefined ? null : { type: 'text', value: transfer.toMuxedText }),
            hookCustomerId: transfer.toMuxedId ?? null,
            chain,
        });
    }
    for (const { chain, txHash } of deposits) {
        const settled = chain.cctp
            ? settlements.get(`${String(chain.cctp.sourceDomain)}:${chain.cctp.nonce}`)
            : settlements.get(txHash);
        if (settled)
            chain.settled = settled;
    }
    return { deposits, settlements };
}
export async function scan(fetchFn, target) {
    const health = (await rpcCall(fetchFn, target.rpcUrl, 'getHealth'));
    const fromLedger = Math.max(target.fromLedger ?? 0, health.oldestLedger + RETENTION_MARGIN, target.recentLedgers === undefined ? 0 : health.latestLedger - target.recentLedgers);
    const events = await fetchEvents(fetchFn, target.rpcUrl, filters(target), fromLedger, health.latestLedger);
    const { deposits, settlements } = await depositsFrom(events, target, (hash) => txFacts(fetchFn, target, hash));
    const movedFrom = target.fromLedger !== undefined && target.fromLedger < fromLedger ? target.fromLedger : undefined;
    const { latestLedger } = health;
    return { deposits, settlements, fromLedger, latestLedger, ...(movedFrom !== undefined && { movedFrom }) };
}
export function depositsJson(deposits) {
    const text = (_key, value) => (typeof value === 'bigint' ? value.toString() : value);
    return JSON.stringify(deposits, text, 2) + '\n';
}
