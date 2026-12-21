import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Account, Address, Keypair, Networks, nativeToScVal, scValToNative, xdr, type Transaction } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import sandboxPqKey from '../../data/sandbox-pq-approver.json' with { type: 'json' };
import type { RpcFetch } from '../scan/rpc.ts';
import { approvalMessage, createPqSettler, pqKeyId, type PqSettlerOptions } from './pq.ts';

const TREASURY = 'CDFSV7A5XUTYWLEGFBGAUVTCM3TK4JDLKOAAF5YA2TMGSMMH63GS3RYS';
const NONCE = `0x${'00'.repeat(31)}01`;
const BURNER = `0x${'09'.repeat(20)}`;
const CONTEXT = new TextEncoder().encode('inflowtrace-approval-v1');
const fixture = readFileSync(new URL('../../test/fixtures/pq/approval-message.hex', import.meta.url), 'utf8').trim();

const counterEntry = (counter: bigint): string => {
  const data = new xdr.ContractDataEntry({ ext: xdr.ExtensionPoint.v0(), contract: new Address(TREASURY).toScAddress(), key: xdr.ScVal.scvVoid(), durability: xdr.ContractDataDurability.persistent, val: nativeToScVal(counter, { type: 'u64' }) });
  return xdr.LedgerEntryData.contractData(data).toXdr('base64');
};

function setup(counter: bigint | undefined) {
  const signer = Keypair.random();
  const sent: Transaction[] = [];
  const server = {
    getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
    prepareTransaction: (tx: Transaction) => Promise.resolve(tx),
    sendTransaction: (tx: Transaction) => (sent.push(tx), Promise.resolve({ status: 'PENDING', hash: 'ab'.repeat(32) })),
    pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [] } }),
  } as unknown as PqSettlerOptions['server'];
  const fetchFn: RpcFetch = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: { entries: counter === undefined ? [] : [{ xdr: counterEntry(counter) }] } }) });
  const settler = createPqSettler({ server, signer, networkPassphrase: Networks.TESTNET, treasury: TREASURY, fetchFn, rpcUrl: 'https://rpc.test', key: sandboxPqKey, amount: 1_500_000n, burner: BURNER });
  const call = (): { name: string; args: unknown[] } => {
    const { func } = sent[0]?.operations[0] as unknown as { func: { invokeContract: { functionName: string | Uint8Array; args: xdr.ScVal[] } } };
    const { functionName, args } = func.invokeContract;
    return { name: functionName.toString(), args: args.map((a) => scValToNative(a) as unknown) };
  };
  return { settler, call };
}

describe('the post-quantum approval', () => {
  it('builds the message bytes the treasury contract builds for one fixed case', () => {
    const message = approvalMessage({ networkPassphrase: Networks.TESTNET, treasury: TREASURY, action: 'refund', domain: 0, nonce: NONCE, amount: 1_500_000n, target: Buffer.alloc(32, 9), counter: 3n });
    expect(message.toString('hex')).toBe(fixture);
  });

  it('names the sandbox key by the SHA-256 of its 1312 bytes', () => {
    expect(Buffer.from(sandboxPqKey.publicKey, 'hex')).toHaveLength(1312);
    expect(pqKeyId(sandboxPqKey.publicKey)).toMatch(/^[0-9a-f]{64}$/);
    expect(ml_dsa44.keygen(Buffer.from(sandboxPqKey.secret, 'hex')).publicKey).toEqual(Uint8Array.from(Buffer.from(sandboxPqKey.publicKey, 'hex')));
  });

  it('signs a refund for the next approval counter and sends settle_refund_pq', async () => {
    const { settler, call } = setup(2n);
    await settler.settleRefund(0, NONCE);
    const { name, args } = call();
    expect(name).toBe('settle_refund_pq');
    expect(args.slice(2)).toEqual([2n, 0, Uint8Array.from(Buffer.from(NONCE.slice(2), 'hex'))]);
    const message = approvalMessage({ networkPassphrase: Networks.TESTNET, treasury: TREASURY, action: 'refund', domain: 0, nonce: NONCE, amount: 1_500_000n, target: Buffer.concat([Buffer.alloc(12), Buffer.alloc(20, 9)]), counter: 2n });
    expect(ml_dsa44.verify(args[1] as Uint8Array, message, Uint8Array.from(Buffer.from(sandboxPqKey.publicKey, 'hex')), { context: CONTEXT })).toBe(true);
  });

  it('signs a credit for a customer, starting the counter at zero', async () => {
    const { settler, call } = setup(undefined);
    await settler.settleCredit(0, NONCE, 43n);
    const { name, args } = call();
    expect(name).toBe('settle_credit_pq');
    expect(args[2]).toBe(0n);
    expect(args[5]).toBe(43n);
    const message = approvalMessage({ networkPassphrase: Networks.TESTNET, treasury: TREASURY, action: 'credit', domain: 0, nonce: NONCE, amount: 1_500_000n, target: Buffer.from('000000000000002b', 'hex'), counter: 0n });
    expect(ml_dsa44.verify(args[1] as Uint8Array, message, Uint8Array.from(Buffer.from(sandboxPqKey.publicKey, 'hex')), { context: CONTEXT })).toBe(true);
  });
});
