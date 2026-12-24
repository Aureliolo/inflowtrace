import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Address, hash, nativeToScVal } from '@stellar/stellar-sdk';
import { invoke } from "../relayer/stellar.js";
export const SANDBOX_PQ_KEY_FILE = 'data/sandbox-pq-approver.json';
const CONTEXT = new TextEncoder().encode('inflowtrace-approval-v1');
const ACTION = { refund: 1, credit: 2 };
const be = (value, bytes) => Buffer.from(BigInt.asUintN(bytes * 8, value)
    .toString(16)
    .padStart(bytes * 2, '0'), 'hex');
export const pqKeyId = (publicKey) => Buffer.from(hash(Buffer.from(publicKey, 'hex'))).toString('hex');
export const pqApproverMatches = (listed, publicKey) => listed !== undefined && listed === pqKeyId(publicKey);
export const approvalMessage = (f) => Buffer.concat([
    hash(Buffer.from(f.networkPassphrase)),
    new Address(f.treasury).toScVal().toXdr(),
    Buffer.from([ACTION[f.action]]),
    be(BigInt(f.domain), 4),
    Buffer.from(f.nonce.replace(/^0x/, ''), 'hex'),
    be(f.amount, 16),
    f.target,
]);
export const signApproval = (secret, fields) => Buffer.from(ml_dsa44.sign(approvalMessage(fields), ml_dsa44.keygen(Buffer.from(secret, 'hex')).secretKey, { context: CONTEXT }));
export const verifyApproval = (publicKey, fields, signature) => ml_dsa44.verify(Buffer.from(signature, 'hex'), approvalMessage(fields), Buffer.from(publicKey, 'hex'), {
    context: CONTEXT,
});
export function createPqSettler(options) {
    const { treasury, key, amount, networkPassphrase } = options;
    const publicKey = Buffer.from(key.publicKey, 'hex');
    const settle = async (method, action, domain, nonce, target, extra, onSigned) => {
        const signature = signApproval(key.secret, { networkPassphrase, treasury, action, domain, nonce, amount, target });
        const args = [
            nativeToScVal(publicKey, { type: 'bytes' }),
            nativeToScVal(signature, { type: 'bytes' }),
            nativeToScVal(domain, { type: 'u32' }),
            nativeToScVal(Buffer.from(nonce.replace(/^0x/, ''), 'hex'), { type: 'bytes' }),
            ...extra,
        ];
        return (await invoke(options, treasury, method, args, onSigned)).hash;
    };
    return {
        settleRefund: (domain, nonce, onSigned) => settle('settle_refund_pq', 'refund', domain, nonce, Buffer.concat([Buffer.alloc(12), Buffer.from(options.burner.replace(/^0x/, ''), 'hex')]), [], onSigned),
        settleCredit: (domain, nonce, customerId, onSigned) => settle('settle_credit_pq', 'credit', domain, nonce, be(customerId, 8), [nativeToScVal(customerId, { type: 'u64' })], onSigned),
    };
}
