import { nativeToScVal, rpc } from '@stellar/stellar-sdk';
import { STELLAR_EXPLORER } from "../burn/chains.js";
import { FailedError, RejectedError, VALID_SECONDS, invoke } from "../relayer/stellar.js";
export function createSettler(options) {
    const { server, signer, treasury } = options;
    const approver = () => nativeToScVal(signer.publicKey(), { type: 'address' });
    const arrival = (domain, nonce) => [
        nativeToScVal(domain, { type: 'u32' }),
        nativeToScVal(Buffer.from(nonce.replace(/^0x/, ''), 'hex'), { type: 'bytes' }),
    ];
    const stray = (domain, nonce) => [approver(), ...arrival(domain, nonce)];
    return {
        settleRefund: async (domain, nonce, onSigned) => (await invoke(options, treasury, 'settle_refund', stray(domain, nonce), onSigned)).hash,
        settleCredit: async (domain, nonce, customerId, onSigned) => (await invoke(options, treasury, 'settle_credit', [...stray(domain, nonce), nativeToScVal(customerId, { type: 'u64' })], onSigned)).hash,
        releasePaid: async (domain, nonce, to, onSigned) => (await invoke(options, treasury, 'release_paid', [...arrival(domain, nonce), nativeToScVal(to, { type: 'address' })], onSigned)).hash,
        releaseUnrecorded: async (amount, to, deposit, onSigned) => (await invoke(options, treasury, 'release_unrecorded', [
            approver(),
            nativeToScVal(amount, { type: 'i128' }),
            nativeToScVal(to, { type: 'address' }),
            nativeToScVal(Buffer.from(deposit, 'hex'), { type: 'bytes' }),
        ], onSigned)).hash,
        async settle(hash, expires) {
            const found = await server.getTransaction(hash);
            if (found.status === rpc.Api.GetTransactionStatus.SUCCESS)
                return 'success';
            if (found.status === rpc.Api.GetTransactionStatus.FAILED)
                return 'failed';
            const expired = expires > 0 && found.latestLedgerCloseTime > expires;
            return expired && found.oldestLedgerCloseTime <= expires - VALID_SECONDS ? 'failed' : 'unknown';
        },
    };
}
export const CONTRACT_REFUSALS = {
    '1': 'the key is not an approver on the treasury',
    '2': 'the treasury holds no such arrival',
    '3': 'the arrival was already settled',
    '4': 'the arrival belongs to an issued customer, so it is not an unmatched deposit',
    '5': 'the customer is not issued on the treasury',
    '8': 'the arrival is neither a paid arrival nor a credited deposit',
    '9': 'the amount must be more than zero',
    '10': 'the amount is more than the unrecorded funds',
    '11': 'that deposit was already paid out',
    '12': 'the post-quantum key is not listed on the treasury',
};
export function sentLine(signed, error) {
    if (signed === undefined || error instanceof RejectedError || error instanceof FailedError)
        return 'Nothing else was sent.';
    return `A transaction was sent and its result is unknown: ${signed} ${STELLAR_EXPLORER}${signed}\nCheck it before you run this again.`;
}
export function plainSettleError(error) {
    const text = error instanceof Error ? error.message : String(error);
    const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
    if (text.includes('Error(Crypto'))
        return 'The treasury refused: the post-quantum signature does not match this deposit and decision.';
    if (text.includes('Error(Auth'))
        return 'The treasury refused: the stellar key in use is not the one that must authorise this call.';
    const reason = code === undefined ? undefined : CONTRACT_REFUSALS[code];
    return reason === undefined ? text : `The treasury refused: ${reason}.`;
}
