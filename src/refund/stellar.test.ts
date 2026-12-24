import {
  Account,
  Address,
  Keypair,
  Networks,
  xdr,
  scValToNative,
  type Transaction,
  type rpc,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { createSettler, plainSettleError } from './stellar.ts';

const signer = Keypair.random();
const TREASURY = 'CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF';
const NONCE = `0x${'12'.repeat(32)}`;

function setup() {
  const sent: Transaction[] = [];
  const server = {
    getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
    getLatestLedger: () => Promise.resolve({ sequence: 5000 }),
    prepareTransaction: (tx: unknown) => Promise.resolve(tx),
    sendTransaction: (tx: Transaction) => {
      sent.push(tx);
      return Promise.resolve({ status: 'PENDING', hash: `hash${String(sent.length)}` });
    },
    pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
  } as unknown as rpc.Server;
  const refund = createSettler({ server, signer, networkPassphrase: Networks.TESTNET, treasury: TREASURY });
  const call = (n: number): { type: string; contract?: string; method?: string; args?: unknown[] } => {
    const op = sent[n]?.operations[0];
    if (op?.type !== 'invokeHostFunction') return { type: op?.type ?? 'none' };
    const invocation = op.func.value as xdr.InvokeContractArgs;
    return {
      type: op.type,
      contract: Address.fromScAddress(invocation.contractAddress).toString(),
      method: invocation.functionName.toString(),
      args: invocation.args.map((a: xdr.ScVal): unknown => scValToNative(a) as unknown),
    };
  };
  return { refund, call, sent };
}

const answering = (value: boolean) =>
  createSettler({
    server: {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: () => Promise.resolve({ status: 'PENDING', hash: 'h' }),
      pollTransaction: () =>
        Promise.resolve({
          status: 'SUCCESS',
          returnValue: xdr.ScVal.scvBool(value),
          events: { contractEventsXdr: [[]] },
        }),
      getTransaction: () =>
        Promise.resolve({ status: 'SUCCESS', latestLedgerCloseTime: 1, returnValue: xdr.ScVal.scvBool(value) }),
    } as unknown as rpc.Server,
    signer,
    networkPassphrase: Networks.TESTNET,
    treasury: TREASURY,
  });

describe('two approvers', () => {
  it.each([true, false])('reads the answer %s of a settle or payout call', async (settled) => {
    const settler = answering(settled);
    const out = { hash: 'h', settled };
    await expect(settler.settleRefund(0, NONCE)).resolves.toEqual(out);
    await expect(settler.settleCredit(0, NONCE, 43n)).resolves.toEqual(out);
    await expect(settler.releaseUnrecorded(1n, signer.publicKey(), 'ab'.repeat(32))).resolves.toEqual(out);
    await expect(settler.settle('h', 0)).resolves.toBe(settled ? 'success' : 'recorded');
  });

  it('calls release_paid_batch with the deposits as pairs and the address', async () => {
    const { refund, call } = setup();
    const to = Keypair.random().publicKey();
    await refund.releasePaidBatch(
      [
        { domain: 0, nonce: NONCE },
        { domain: 6, nonce: NONCE },
      ],
      to,
    );
    const nonce = Uint8Array.from(Buffer.from('12'.repeat(32), 'hex'));
    expect(call(0)).toMatchObject({
      method: 'release_paid_batch',
      args: [
        [
          [0, nonce],
          [6, nonce],
        ],
        to,
      ],
    });
  });
});

describe('settle', () => {
  const settling = (found: object) => {
    const refund = createSettler({
      server: { getTransaction: () => Promise.resolve(found) } as unknown as rpc.Server,
      signer,
      networkPassphrase: Networks.TESTNET,
      treasury: TREASURY,
    });
    return (hash: string, expires: number) => refund.settle(hash, expires);
  };

  it('keeps a transaction that is not found unknown until its expiry has passed, then calls it failed', async () => {
    const settle = settling({ status: 'NOT_FOUND', latestLedgerCloseTime: 1000, oldestLedgerCloseTime: 0 });
    await expect(settle('h', 1000)).resolves.toBe('unknown');
    await expect(settle('h', 999)).resolves.toBe('failed');
  });

  it('keeps a transaction unknown when the server may have forgotten the ledgers it could have landed in', async () => {
    const settle = settling({ status: 'NOT_FOUND', latestLedgerCloseTime: 2000, oldestLedgerCloseTime: 941 });
    await expect(settle('h', 1000)).resolves.toBe('unknown');
    await expect(
      settling({ status: 'NOT_FOUND', latestLedgerCloseTime: 2000, oldestLedgerCloseTime: 940 })('h', 1000),
    ).resolves.toBe('failed');
  });

  it('never calls a transaction without an expiry failed', async () => {
    await expect(
      settling({ status: 'NOT_FOUND', latestLedgerCloseTime: 2000, oldestLedgerCloseTime: 0 })('h', 0),
    ).resolves.toBe('unknown');
  });

  it('reads a landed transaction as success or failed', async () => {
    await expect(settling({ status: 'SUCCESS', latestLedgerCloseTime: 1 })('h', 0)).resolves.toBe('success');
    await expect(settling({ status: 'FAILED', latestLedgerCloseTime: 1 })('h', 0)).resolves.toBe('failed');
  });
});

describe('plainSettleError', () => {
  it.each([
    ['Error(Contract, #8)', 'The treasury refused: the arrival is neither a paid arrival nor a credited deposit.'],
    ['Error(Contract, #12)', 'The treasury refused: the post-quantum key is not listed on the treasury.'],
    [
      'HostError: Error(Crypto, InvalidInput)',
      'The treasury refused: the post-quantum signature does not match this deposit and decision.',
    ],
    ['Error(Contract, #11)', 'The treasury refused: that deposit was already paid out.'],
    ['Error(Contract, #9)', 'The treasury refused: there is nothing to pay.'],
    ['Error(Contract, #13)', 'The treasury refused: the admin cannot be an approver.'],
    ['Error(Contract, #14)', 'The treasury refused: the batch holds more than 50 deposits.'],
    [
      'Error(Contract, #15)',
      'The treasury refused: that post-quantum key was removed, so it can never be listed again.',
    ],
    [
      'HostError: Error(Auth, InvalidAction)',
      'The treasury refused: the stellar key in use is not the one that must authorise this call.',
    ],
  ])('words %s as a sentence', (text, sentence) => {
    expect(plainSettleError(new Error(text))).toBe(sentence);
  });
});

describe('createSettler', () => {
  it('reports the hash of the settle before it is sent', async () => {
    const { refund } = setup();
    const hashes: string[] = [];
    await refund.settleRefund(0, NONCE, (h) => hashes.push(h));
    expect(hashes).toHaveLength(1);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('calls settle_refund on the treasury with the approver, domain and nonce', async () => {
    const { refund, call, sent } = setup();
    await expect(refund.settleRefund(6, NONCE)).resolves.toEqual({ hash: 'hash1', settled: true });
    expect(sent).toHaveLength(1);
    expect(call(0)).toEqual({
      type: 'invokeHostFunction',
      contract: TREASURY,
      method: 'settle_refund',
      args: [signer.publicKey(), 6, Uint8Array.from(Buffer.from('12'.repeat(32), 'hex'))],
    });
  });

  it('reports the hash of a credit before it is sent', async () => {
    const { refund } = setup();
    const hashes: string[] = [];
    await refund.settleCredit(0, NONCE, 43n, (h) => hashes.push(h));
    expect(hashes).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
  });

  it('calls settle_credit with the customer id as well', async () => {
    const { refund, call } = setup();
    await refund.settleCredit(0, NONCE, 43n);
    expect(call(0)).toMatchObject({
      method: 'settle_credit',
      args: [signer.publicKey(), 0, expect.any(Uint8Array), 43n],
    });
  });

  it('calls release_paid with the arrival and the address to pay, and no approver', async () => {
    const { refund, call } = setup();
    const to = Keypair.random().publicKey();
    await refund.releasePaid(6, NONCE, to);
    expect(call(0)).toMatchObject({
      method: 'release_paid',
      args: [6, Uint8Array.from(Buffer.from('12'.repeat(32), 'hex')), to],
    });
  });

  it('calls release_unrecorded with the approver, amount, address and deposit', async () => {
    const { refund, call } = setup();
    const to = Keypair.random().publicKey();
    await refund.releaseUnrecorded(5_000_000n, to, 'ab'.repeat(32));
    expect(call(0)).toMatchObject({
      method: 'release_unrecorded',
      args: [signer.publicKey(), 5_000_000n, to, Uint8Array.from(Buffer.from('ab'.repeat(32), 'hex'))],
    });
  });
});
