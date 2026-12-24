import { Networks } from '@stellar/stellar-sdk';
import { signApproval, verifyApproval } from "../refund/pq.js";
export const SIGNATURE_FILE = 'data/attack-signatures.json';
export const MADE_UP = { domain: 0xffff_ffff, nonce: '0x' + 'ee'.repeat(32) };
const NOTE = 'Genuine Test mode post-quantum signatures over a made-up deposit, so none of them can settle anything. The attack check presents them.';
export function madeUpApprovals(testTreasury, mainTreasury) {
    const fields = (treasury) => ({
        networkPassphrase: Networks.TESTNET,
        treasury,
        action: 'refund',
        ...MADE_UP,
        amount: 10000000n,
        target: Buffer.alloc(32),
    });
    return { otherDeposit: fields(testTreasury), otherTreasury: fields(mainTreasury) };
}
export function signatureFile(secret, testTreasury, mainTreasury) {
    const { otherDeposit, otherTreasury } = madeUpApprovals(testTreasury, mainTreasury);
    const sign = (fields) => signApproval(secret, fields).toString('hex');
    return (JSON.stringify({ note: NOTE, otherDeposit: sign(otherDeposit), otherTreasury: sign(otherTreasury) }, null, 2) + '\n');
}
export function verifiedSignatures(text, publicKey, testTreasury, mainTreasury) {
    const file = JSON.parse(text);
    const approvals = madeUpApprovals(testTreasury, mainTreasury);
    const verified = (name) => {
        const signature = file[name];
        if (signature === undefined || !verifyApproval(publicKey, approvals[name], signature))
            throw new Error(`The ${name} signature in ${SIGNATURE_FILE} does not verify against the listed post-quantum key. inflowtrace deploy --sandbox --rotate-pq-approver rewrites the file.`);
        return signature;
    };
    return { otherDeposit: verified('otherDeposit'), otherTreasury: verified('otherTreasury') };
}
