import { StrKey, xdr } from '@stellar/stellar-sdk';
import { limit, netFetch, netLedger, NETWORKS, usdcLine } from "../memos/horizon.js";
import { readPersistent } from "../scan/entries.js";
import { TESTNET_RPC } from "../scan/rpc.js";
import { accountOf, checkInputs } from "./check.js";
import { parseForwarderHook } from "./hook.js";
const MAINNET_RPC = 'https://mainnet.sorobanrpc.com';
function recipientOf(plan, route) {
    if (route.kind === 'inflowtrace')
        return route.receiver;
    const { parsed } = parseForwarderHook(plan.hookData);
    return parsed.ok ? accountOf(parsed.hook.recipient) : undefined;
}
export async function lookupRecipient(plan, route, io = {}) {
    checkInputs(plan, route);
    const { fetch: fetchFn = netFetch, sleep } = io;
    const id = recipientOf(plan, route);
    if (id === undefined)
        return undefined;
    const { network } = plan;
    const post = (url, init) => fetchFn(url, limit(init));
    if (StrKey.isValidContract(id)) {
        const rpc = network === 'mainnet' ? MAINNET_RPC : TESTNET_RPC;
        const [instance] = await readPersistent(post, rpc, id, [xdr.ScVal.scvLedgerKeyContractInstance()]);
        return { kind: 'contract', network, id, exists: instance !== undefined };
    }
    if (route.kind !== 'forwarder' || !StrKey.isValidEd25519PublicKey(id))
        return undefined;
    const reader = network === 'mainnet' ? NETWORKS.public : NETWORKS.testnet;
    const { ledger } = netLedger(reader, { fetch: fetchFn, ...(sleep && { sleep }) });
    const record = await ledger.account(id);
    if (record === undefined)
        return { kind: 'account', network, id, exists: false };
    const trustline = usdcLine(record, reader);
    return { kind: 'account', network, id, exists: true, ...(trustline && { trustline }) };
}
