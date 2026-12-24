import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair } from '@stellar/stellar-sdk';
import { randomBytes } from 'node:crypto';
export const SANDBOX_KEY_FILE = 'data/sandbox-approver.json';
const NOTE = 'Test mode approver. Testnet only. Only the public key is kept here. The relayer Worker holds the secret.';
export const PQ_NOTE = 'Test mode post-quantum approver (ML-DSA-44). Testnet only. Only the public key is kept here. The relayer Worker holds the secret.';
export const publicKeyFile = (publicKey, note = NOTE) => JSON.stringify({ note, publicKey }, null, 2) + '\n';
export function newSandboxKey(secretFile) {
    const text = secretFile?.trim();
    const secret = text?.startsWith('{') ? JSON.parse(text).secret : text;
    const pair = secret === undefined ? Keypair.random() : Keypair.fromSecret(secret);
    return { publicKey: pair.publicKey(), secret: pair.secret() };
}
export function newPqKey() {
    const seed = randomBytes(32);
    return { publicKey: Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('hex'), secret: seed.toString('hex') };
}
