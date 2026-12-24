import { Keypair } from '@stellar/stellar-sdk/base';
import { chainOfDomain } from "../burn/chains.js";
import { isValidSender } from "./address.js";
export class DecisionRefused extends Error {
}
function canonical(value) {
    if (typeof value === 'bigint')
        return JSON.stringify(value.toString());
    if (Array.isArray(value))
        return `[${value.map(canonical).join(',')}]`;
    if (typeof value === 'object' && value !== null) {
        const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${fields.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
    }
    return JSON.stringify(value);
}
const CCTP_STEP = 10n;
export function refundRefusal(sourceChain, refundTo, amount) {
    if (chainOfDomain(sourceChain) === undefined || refundTo === null || !isValidSender(sourceChain, refundTo)) {
        return 'The deposit did not come from a chain CCTP can refund to, or the refund address is not valid there.';
    }
    return amount <= 0n || amount % CCTP_STEP !== 0n
        ? 'The amount is zero or has a seventh decimal that CCTP cannot carry.'
        : undefined;
}
export function propose(stray, choice, customerIds) {
    if (choice.kind === 'credit' && !customerIds.includes(choice.customerId)) {
        throw new DecisionRefused(`Customer ${String(choice.customerId)} does not exist, so it cannot be credited.`);
    }
    if (choice.kind === 'refund' && !isValidSender(stray.sourceChain, stray.sender)) {
        throw new DecisionRefused(`Sender "${stray.sender}" is not a valid address on its source chain, so it cannot be refunded.`);
    }
    return {
        kind: choice.kind,
        txHash: stray.txHash,
        customerId: choice.kind === 'credit' ? choice.customerId : null,
        refundTo: choice.kind === 'refund' ? stray.sender : null,
        sourceChain: stray.sourceChain,
        asset: stray.asset,
        amount: stray.amount,
        reason: stray.reason,
        candidates: stray.candidates,
    };
}
export function sign(proposal, by) {
    const payload = { ...proposal, decidedBy: by.decidedBy, decidedAt: by.decidedAt.toISOString() };
    return { ...payload, signature: Buffer.from(by.signer.sign(Buffer.from(canonical(payload)))).toString('base64') };
}
export function decide(exception, choice, context) {
    const { deposit, reason } = exception;
    const stray = { ...deposit, reason, candidates: context.candidates.map((c) => c.customerId) };
    return sign(propose(stray, choice, context.customers.map((c) => c.id)), context);
}
export function verify(decision, publicKey) {
    const { signature, ...payload } = decision;
    try {
        return Keypair.fromPublicKey(publicKey).verify(Buffer.from(canonical(payload)), Buffer.from(signature, 'base64'));
    }
    catch {
        return false;
    }
}
