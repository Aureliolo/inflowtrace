import { Account, Address, Keypair, Networks, xdr, scValToNative, type Transaction, type rpc } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { createSettler } from './stellar.ts';

const signer = Keypair.random();
const TREASURY = 'CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF';
const NONCE = `0x${'12'.repeat(32)}`;

function setup() {
  const sent: Transaction[] = [];
  const server = {
    getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
    getLatestLedger: () => Promise.resolve({ sequence: 5000 }),
    prepareTransaction: (tx: unknown) => Promise.resolve(tx),
    sendTransaction: (tx: Transaction) => { sent.push(tx); return Promise.resolve({ status: 'PENDING', hash: `hash${String(sent.length)}` }); },
    pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
  } as unknown as rpc.Server;
  const refund = createSettler({ server, signer, networkPassphrase: Networks.TESTNET, treasury: TREASURY });
  /** The contract, method and arguments of the nth transaction, or its classic operation type. */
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

describe('settle', () => {
  const settling = (found: object) => {
    const refund = createSettler({ server: { getTransaction: () => Promise.resolve(found) } as unknown as rpc.Server, signer, networkPassphrase: Networks.TESTNET, treasury: TREASURY });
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
    await expect(settling({ status: 'NOT_FOUND', latestLedgerCloseTime: 2000, oldestLedgerCloseTime: 940 })('h', 1000)).resolves.toBe('failed');
  });

  it('never calls a transaction without an expiry failed', async () => {
    await expect(settling({ status: 'NOT_FOUND', latestLedgerCloseTime: 2000, oldestLedgerCloseTime: 0 })('h', 0)).resolves.toBe('unknown');
  });

  it('reads a landed transaction as success or failed', async () => {
    await expect(settling({ status: 'SUCCESS', latestLedgerCloseTime: 1 })('h', 0)).resolves.toBe('success');
    await expect(settling({ status: 'FAILED', latestLedgerCloseTime: 1 })('h', 0)).resolves.toBe('failed');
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
    await expect(refund.settleRefund(6, NONCE)).resolves.toBe('hash1');
    expect(sent).toHaveLength(1);
    expect(call(0)).toEqual({ type: 'invokeHostFunction', contract: TREASURY, method: 'settle_refund', args: [signer.publicKey(), 6, Uint8Array.from(Buffer.from('12'.repeat(32), 'hex'))] });
  });

  it('calls settle_credit with the customer id as well', async () => {
    const { refund, call } = setup();
    await refund.settleCredit(0, NONCE, 43n);
    expect(call(0)).toMatchObject({ method: 'settle_credit', args: [signer.publicKey(), 0, expect.any(Uint8Array), 43n] });
  });
});
