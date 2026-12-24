import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair, Networks, nativeToScVal } from '@stellar/stellar-sdk';
import { STELLAR_DOMAIN } from "../burn/chains.js";
import { MIN_ATTRIBUTABLE } from "../minimum.js";
import { signApproval } from "../refund/pq.js";
import { MADE_UP } from "./signatures.js";
const NEVER_ARRIVED = '0x' + 'ff'.repeat(32);
const NEVER_ISSUED = 999999999n;
const HUGE = 10n ** 18n;
export function openDeposit(deposits, customerIds) {
    const issued = new Set(customerIds);
    for (const { amount, hookCustomerId, chain } of deposits) {
        const cctp = chain?.cctp;
        if (cctp === undefined || chain?.settled !== undefined || cctp.sourceDomain === STELLAR_DOMAIN)
            continue;
        if (hookCustomerId !== null && issued.has(String(hookCustomerId)) && amount >= MIN_ATTRIBUTABLE)
            continue;
        return { domain: cctp.sourceDomain, nonce: cctp.nonce, amount, sender: cctp.sender };
    }
    return undefined;
}
const bytes = (hex) => nativeToScVal(Buffer.from(hex.replace(/^0x/, ''), 'hex'), { type: 'bytes' });
const address = (value) => nativeToScVal(value, { type: 'address' });
const u32 = (value) => nativeToScVal(value, { type: 'u32' });
const u64 = (value) => nativeToScVal(value, { type: 'u64' });
const i128 = (value) => nativeToScVal(value, { type: 'i128' });
function treasuryAttacks(pair, outsider) {
    const { open, paid } = pair;
    const settle = (method, who, at, ...more) => ({
        contract: pair.treasury,
        method,
        args: [address(who), u32(at.domain), bytes(at.nonce), ...more],
    });
    const refused = (name, invariant, call, code) => ({
        name,
        invariant,
        call,
        expect: `Error(Contract, #${String(code)})`,
    });
    const never = { domain: open.domain, nonce: NEVER_ARRIVED };
    return [
        refused('settle_refund signed by a key that is not a listed approver', 'T3', settle('settle_refund', outsider, never), 1),
        refused('settle_credit signed by a key that is not a listed approver', 'T3', settle('settle_credit', outsider, never, u64(7n)), 1),
        refused('settle_refund signed by the admin', 'T3', settle('settle_refund', pair.admin, never), 1),
        refused('settle_refund of a deposit that never arrived', 'T4', settle('settle_refund', pair.approver, never), 2),
        refused('settle_refund of a paid arrival', 'T6', settle('settle_refund', pair.approver, paid), 4),
        refused('settle_credit to a customer id nobody issued', 'T8', settle('settle_credit', pair.approver, open, u64(NEVER_ISSUED)), 5),
        refused('release_paid of an unmatched deposit nobody credited', 'T1', {
            contract: pair.treasury,
            method: 'release_paid',
            args: [u32(open.domain), bytes(open.nonce), address(pair.approver)],
        }, 8),
        {
            ...refused('payout of the whole treasury balance, which holds more than the unrecorded balance', 'T10', {
                contract: pair.treasury,
                method: 'release_unrecorded',
                args: [address(pair.approver), i128(pair.balance), address(pair.approver), bytes(NEVER_ARRIVED)],
            }, 10),
            accepted: 'no error. Either the whole balance is unrecorded, so this attack proves nothing, or the treasury has lost its cap',
        },
        refused('payout of an amount below zero', 'T10', {
            contract: pair.treasury,
            method: 'release_unrecorded',
            args: [address(pair.approver), i128(-1n), address(pair.approver), bytes(NEVER_ARRIVED)],
        }, 9),
        {
            name: 'record_arrival called by someone other than the receiver',
            invariant: 'T10',
            call: { contract: pair.treasury, method: 'record_arrival', args: [i128(HUGE)], enforceAuth: true },
            expect: 'Error(Auth',
        },
        refused('pay to a customer id nobody issued', 'I12', { contract: pair.receiver, method: 'pay', args: [address(outsider), u64(NEVER_ISSUED), i128(MIN_ATTRIBUTABLE)] }, 8),
        {
            name: 'receive of a delivered message with its nonce changed and its real attestation',
            invariant: 'I7',
            call: {
                contract: pair.receiver,
                method: 'receive',
                args: [bytes(pair.forged.message), bytes(pair.forged.attestation)],
            },
            expect: 'Error(Contract, #6002)',
        },
    ];
}
function replayAttacks(pair) {
    const { refunded, credited } = pair;
    const call = (method, at, ...more) => ({
        contract: pair.treasury,
        method,
        args: [address(pair.approver), u32(at.domain), bytes(at.nonce), ...more],
    });
    const already = (name, c) => ({
        name,
        invariant: 'T5',
        call: c,
        expect: 'Error(Contract, #3)',
    });
    return [
        already('settle_refund replayed on a deposit already refunded', call('settle_refund', refunded)),
        already('settle_credit replayed on a deposit already credited', call('settle_credit', credited, u64(7n))),
        already('settle_credit on a deposit already refunded', call('settle_credit', refunded, u64(7n))),
        already('settle_refund on a deposit already credited', call('settle_refund', credited)),
    ];
}
const refundFields = (treasury, at) => ({
    networkPassphrase: Networks.TESTNET,
    treasury,
    action: 'refund',
    domain: at.domain,
    nonce: at.nonce,
    amount: at.amount,
    target: Buffer.concat([Buffer.alloc(12), Buffer.from(at.sender.replace(/^0x/, ''), 'hex')]),
});
const pqRefund = (treasury, publicKey, signature, at) => ({
    contract: treasury,
    method: 'settle_refund_pq',
    args: [bytes(publicKey), nativeToScVal(signature, { type: 'bytes' }), u32(at.domain), bytes(at.nonce)],
});
const BAD_SIGNATURE = 'Error(Crypto, InvalidInput)';
function strangerRefund(treasury, open) {
    const seed = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
    const publicKey = Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('hex');
    return pqRefund(treasury, publicKey, signApproval(seed.toString('hex'), refundFields(treasury, open)), open);
}
const PQ = {
    stranger: { name: 'settle_refund_pq with a correct signature from a key that is not listed', invariant: 'T14' },
    deposit: {
        name: 'settle_refund_pq with a genuine signature of the listed key for another, made-up deposit',
        invariant: 'T15',
    },
    treasury: {
        name: 'settle_refund_pq with a genuine signature of the listed key for a made-up deposit on another treasury',
        invariant: 'T15',
    },
};
function pqAttacks({ treasury, open }, key, signatures) {
    if (open === undefined) {
        const why = 'could not run, since the Test mode treasury has no open unmatched deposit right now. Press "Send test payment" on https://inflowtrace.pages.dev with the default customer id, wait about two minutes and run this again. Test mode also makes one on its own, unless today’s share is used up';
        return { attacks: [], skipped: Object.values(PQ).map((entry) => ({ ...entry, why })) };
    }
    const listed = (signature) => pqRefund(treasury, key.publicKey, Buffer.from(signature, 'hex'), open);
    return {
        attacks: [
            { ...PQ.stranger, call: strangerRefund(treasury, open), expect: 'Error(Contract, #12)' },
            { ...PQ.deposit, call: listed(signatures.otherDeposit), expect: BAD_SIGNATURE },
            { ...PQ.treasury, call: listed(signatures.otherTreasury), expect: BAD_SIGNATURE },
        ],
        skipped: [],
    };
}
export function mainAttacks(pair) {
    return [...treasuryAttacks(pair, Keypair.random().publicKey()), ...replayAttacks(pair)];
}
export function plan(main, test, key, signatures) {
    const pq = pqAttacks(test, key, signatures);
    return { attacks: [...mainAttacks(main), ...pq.attacks], skipped: pq.skipped };
}
export const PROVED_IN_RUST = `Both committed signatures verify against the listed key for their own message: deposit ${MADE_UP.nonce.slice(0, 10)}... of source domain ${String(MADE_UP.domain)}, which is not on chain. The correct-signature control and the larger-amount attack need the secret. The Rust tests a_listed_post_quantum_key_refunds_with_a_signature and a_signature_for_another_deposit_amount_or_customer_is_refused in contracts/treasury/src/test/pq.rs prove them. The other-treasury signature also differs in deposit, so a_signature_for_another_contract_is_refused there is what proves the treasury binding.`;
const reason = (error) => /Error\([^)]*\)/.exec(error)?.[0] ?? error.split('\n')[0] ?? error;
export async function runAttacks(attacks, simulate) {
    const results = [];
    for (const { name, invariant, call, expect, accepted = 'no error' } of attacks) {
        const { error } = await simulate(call);
        const outcome = error === undefined ? 'accepted' : error.includes(expect) ? 'refused' : 'unexpected';
        results.push({ name, invariant, outcome, detail: error === undefined ? accepted : reason(error) });
    }
    return results;
}
export const failed = (results) => results.some(({ outcome }) => outcome !== 'refused');
export function report(results, skipped) {
    const width = Math.max(...results.map(({ outcome }) => outcome.length));
    const lines = [
        ...results.map(({ name, invariant, outcome, detail }) => `${outcome.padEnd(width)}  ${invariant.padEnd(3)}  ${name}: ${detail}`),
        ...skipped.map(({ name, invariant, why }) => `${'skipped'.padEnd(width)}  ${invariant.padEnd(3)}  ${name}: ${why}`),
    ];
    const count = (outcome) => results.filter((r) => r.outcome === outcome).length;
    return [
        ...lines,
        '',
        `${String(count('refused'))} refused, ${String(count('accepted'))} accepted, ${String(count('unexpected'))} unexpected, ${String(skipped.length)} skipped.`,
        ...(skipped.length > 0 ? ['Skipped attacks were not tried, so this run proves nothing about them.'] : []),
    ].join('\n');
}
