import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Account, Keypair, Networks, scValToNative, type xdr, type Transaction } from '@stellar/stellar-sdk';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import sandboxPqKey from '../../data/sandbox-pq-approver.json' with { type: 'json' };
import { approvalMessage, createPqSettler, pqApproverMatches, pqKeyId, type PqSettlerOptions } from './pq.ts';

const TREASURY = 'CDFSV7A5XUTYWLEGFBGAUVTCM3TK4JDLKOAAF5YA2TMGSMMH63GS3RYS';
const NONCE = `0x${'00'.repeat(31)}01`;
const BURNER = `0x${'09'.repeat(20)}`;
const CONTEXT = new TextEncoder().encode('inflowtrace-approval-v1');
const seed = randomBytes(32);
const testKey = {
  publicKey: Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('hex'),
  secret: seed.toString('hex'),
};
const fixture = readFileSync(new URL('../../test/fixtures/pq/approval-message.hex', import.meta.url), 'utf8').trim();

function setup() {
  const signer = Keypair.random();
  const sent: Transaction[] = [];
  const server = {
    getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
    prepareTransaction: (tx: Transaction) => Promise.resolve(tx),
    sendTransaction: (tx: Transaction) => (
      sent.push(tx),
      Promise.resolve({ status: 'PENDING', hash: 'ab'.repeat(32) })
    ),
    pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [] } }),
  } as unknown as PqSettlerOptions['server'];
  const settler = createPqSettler({
    server,
    signer,
    networkPassphrase: Networks.TESTNET,
    treasury: TREASURY,
    key: testKey,
    amount: 1_500_000n,
    burner: BURNER,
  });
  const call = (): { name: string; args: unknown[] } => {
    const { func } = sent[0]?.operations[0] as unknown as {
      func: { invokeContract: { functionName: string | Uint8Array; args: xdr.ScVal[] } };
    };
    const { functionName, args } = func.invokeContract;
    return { name: functionName.toString(), args: args.map((a) => scValToNative(a) as unknown) };
  };
  return { settler, call };
}

describe('the post-quantum approval', () => {
  it('verifies the signature the treasury test feeds the host', () => {
    const read = (name: string): Uint8Array =>
      Uint8Array.from(
        Buffer.from(readFileSync(new URL(`../../test/fixtures/pq/${name}.hex`, import.meta.url), 'utf8').trim(), 'hex'),
      );
    expect(
      ml_dsa44.verify(read('desk-signature'), read('approval-message'), read('desk-public-key'), { context: CONTEXT }),
    ).toBe(true);
  });

  it('shows the post-quantum button only when the deployed key id is the key file', () => {
    expect(pqApproverMatches(pqKeyId(sandboxPqKey.publicKey), sandboxPqKey.publicKey)).toBe(true);
    expect(pqApproverMatches('0'.repeat(64), sandboxPqKey.publicKey)).toBe(false);
    expect(pqApproverMatches(undefined, sandboxPqKey.publicKey)).toBe(false);
  });

  it('builds the message bytes the treasury contract builds for one fixed case', () => {
    const message = approvalMessage({
      networkPassphrase: Networks.TESTNET,
      treasury: TREASURY,
      action: 'refund',
      domain: 0,
      nonce: NONCE,
      amount: 1_500_000n,
      target: Buffer.alloc(32, 9),
    });
    expect(message.toString('hex')).toBe(fixture);
  });

  it('names the sandbox key by the SHA-256 of its 1312 bytes', () => {
    expect(Buffer.from(sandboxPqKey.publicKey, 'hex')).toHaveLength(1312);
    expect(pqKeyId(sandboxPqKey.publicKey)).toBe(
      createHash('sha256').update(Buffer.from(sandboxPqKey.publicKey, 'hex')).digest('hex'),
    );
    expect(Object.keys(sandboxPqKey).sort()).toEqual(['note', 'publicKey']);
  });

  it('signs a refund and sends settle_refund_pq', async () => {
    const { settler, call } = setup();
    await expect(settler.settleRefund(0, NONCE)).resolves.toEqual({ hash: 'ab'.repeat(32), settled: true });
    const { name, args } = call();
    expect(name).toBe('settle_refund_pq');
    expect(args.slice(2)).toEqual([0, Uint8Array.from(Buffer.from(NONCE.slice(2), 'hex'))]);
    const message = approvalMessage({
      networkPassphrase: Networks.TESTNET,
      treasury: TREASURY,
      action: 'refund',
      domain: 0,
      nonce: NONCE,
      amount: 1_500_000n,
      target: Buffer.concat([Buffer.alloc(12), Buffer.alloc(20, 9)]),
    });
    expect(
      ml_dsa44.verify(args[1] as Uint8Array, message, Uint8Array.from(Buffer.from(testKey.publicKey, 'hex')), {
        context: CONTEXT,
      }),
    ).toBe(true);
  });

  it('passes the signed hash of a credit on', async () => {
    const { settler } = setup();
    const hashes: string[] = [];
    await settler.settleCredit(0, NONCE, 43n, (h) => hashes.push(h));
    expect(hashes).toHaveLength(1);
  });

  it('signs a credit for a customer', async () => {
    const { settler, call } = setup();
    await settler.settleCredit(0, NONCE, 43n);
    const { name, args } = call();
    expect(name).toBe('settle_credit_pq');
    expect(args[4]).toBe(43n);
    const message = approvalMessage({
      networkPassphrase: Networks.TESTNET,
      treasury: TREASURY,
      action: 'credit',
      domain: 0,
      nonce: NONCE,
      amount: 1_500_000n,
      target: Buffer.from('000000000000002b', 'hex'),
    });
    expect(
      ml_dsa44.verify(args[1] as Uint8Array, message, Uint8Array.from(Buffer.from(testKey.publicKey, 'hex')), {
        context: CONTEXT,
      }),
    ).toBe(true);
  });
});
