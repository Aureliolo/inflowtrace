import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Address, hash, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { invoke, type StellarAccess } from '../relayer/stellar.ts';
import { readPersistent } from '../scan/balance.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import type { Settler } from './stellar.ts';

export const SANDBOX_PQ_KEY_FILE = 'data/sandbox-pq-approver.json';

interface SandboxPqKey {
  publicKey: string;
  secret: string;
}

const CONTEXT = new TextEncoder().encode('inflowtrace-approval-v1');
const ACTION = { refund: 1, credit: 2 } as const;

const be = (value: bigint, bytes: number): Buffer => Buffer.from(BigInt.asUintN(bytes * 8, value).toString(16).padStart(bytes * 2, '0'), 'hex');

export const pqKeyId = (publicKey: string): string => Buffer.from(hash(Buffer.from(publicKey, 'hex'))).toString('hex');

export interface ApprovalFields {
  networkPassphrase: string;
  treasury: string;
  action: keyof typeof ACTION;
  domain: number;
  nonce: string;
  amount: bigint;
  target: Buffer;
  counter: bigint;
}

export const approvalMessage = (f: ApprovalFields): Buffer =>
  Buffer.concat([hash(Buffer.from(f.networkPassphrase)), new Address(f.treasury).toScVal().toXdr(), Buffer.from([ACTION[f.action]]), be(BigInt(f.domain), 4), Buffer.from(f.nonce.replace(/^0x/, ''), 'hex'), be(f.amount, 16), f.target, be(f.counter, 8)]);

async function approvalCounter(fetchFn: RpcFetch, rpcUrl: string, treasury: string, id: string): Promise<bigint> {
  const key = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('PqNonce'), nativeToScVal(Buffer.from(id, 'hex'), { type: 'bytes' })]);
  return ((await readPersistent(fetchFn, rpcUrl, treasury, key)) as bigint | undefined) ?? 0n;
}

export interface PqSettlerOptions extends StellarAccess {
  treasury: string;
  fetchFn: RpcFetch;
  rpcUrl: string;
  key: SandboxPqKey;
  amount: bigint;
  burner: string;
}

export function createPqSettler(options: PqSettlerOptions): Pick<Settler, 'settleRefund' | 'settleCredit'> {
  const { treasury, key, amount, networkPassphrase } = options;
  const publicKey = Buffer.from(key.publicKey, 'hex');
  const settle = async (method: string, action: keyof typeof ACTION, domain: number, nonce: string, target: Buffer, extra: xdr.ScVal[], onSigned?: (hash: string, expires: number) => void): Promise<string> => {
    const counter = await approvalCounter(options.fetchFn, options.rpcUrl, treasury, pqKeyId(key.publicKey));
    const message = approvalMessage({ networkPassphrase, treasury, action, domain, nonce, amount, target, counter });
    const signature = ml_dsa44.sign(message, ml_dsa44.keygen(Buffer.from(key.secret, 'hex')).secretKey, { context: CONTEXT });
    const args = [nativeToScVal(publicKey, { type: 'bytes' }), nativeToScVal(Buffer.from(signature), { type: 'bytes' }), nativeToScVal(counter, { type: 'u64' }), nativeToScVal(domain, { type: 'u32' }), nativeToScVal(Buffer.from(nonce.replace(/^0x/, ''), 'hex'), { type: 'bytes' }), ...extra];
    return (await invoke(options, treasury, method, args, onSigned)).hash;
  };
  return {
    settleRefund: (domain, nonce, onSigned) => settle('settle_refund_pq', 'refund', domain, nonce, Buffer.concat([Buffer.alloc(12), Buffer.from(options.burner.replace(/^0x/, ''), 'hex')]), [], onSigned),
    settleCredit: (domain, nonce, customerId) => settle('settle_credit_pq', 'credit', domain, nonce, be(customerId, 8), [nativeToScVal(customerId, { type: 'u64' })]),
  };
}
