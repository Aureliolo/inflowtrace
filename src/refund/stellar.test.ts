import { Account, Address, Keypair, Networks, xdr, scValToNative, type Transaction, type rpc } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { createStellarRefund, TOKEN_MESSENGER } from './stellar.ts';

const signer = Keypair.random();
const TREASURY = 'CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF';
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const ASSET = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const SENDER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';

function setup() {
  const sent: Transaction[] = [];
  const server = {
    getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
    getLatestLedger: () => Promise.resolve({ sequence: 5000 }),
    prepareTransaction: (tx: unknown) => Promise.resolve(tx),
    sendTransaction: (tx: Transaction) => { sent.push(tx); return Promise.resolve({ status: 'PENDING', hash: `hash${String(sent.length)}` }); },
    pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
  } as unknown as rpc.Server;
  const refund = createStellarRefund({ server, signer, networkPassphrase: Networks.TESTNET, treasury: TREASURY, usdc: USDC, asset: ASSET });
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
    const refund = createStellarRefund({ server: { getTransaction: () => Promise.resolve(found) } as unknown as rpc.Server, signer, networkPassphrase: Networks.TESTNET, treasury: TREASURY, usdc: USDC, asset: ASSET });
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

describe('createStellarRefund', () => {
  it('reports the hash of the burn before it is sent', async () => {
    const { refund } = setup();
    const hashes: string[] = [];
    await refund.burn(1_000_000n, 0, SENDER, (h) => hashes.push(h));
    expect(hashes).toHaveLength(1);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sets the trustline, then withdraws the amount from the treasury to the signer', async () => {
    const { refund, call, sent } = setup();
    await expect(refund.withdraw(1_000_000n)).resolves.toBe('hash2');
    expect(sent.every((tx) => tx.signatures.length === 1)).toBe(true);
    expect(call(0).type).toBe('changeTrust');
    expect(call(1)).toEqual({ type: 'invokeHostFunction', contract: TREASURY, method: 'withdraw', args: [USDC, signer.publicKey(), 1_000_000n] });
  });

  it('approves the messenger, then burns to the EVM sender on the given domain with a zero destination caller', async () => {
    const { refund, call } = setup();
    await expect(refund.burn(1_000_000n, 6, SENDER)).resolves.toBe('hash2');
    expect(call(0)).toEqual({ type: 'invokeHostFunction', contract: USDC, method: 'approve', args: [signer.publicKey(), TOKEN_MESSENGER, 1_000_000n, 6000] });
    const burn = call(1);
    expect(burn.contract).toBe(TOKEN_MESSENGER);
    expect(burn.method).toBe('deposit_for_burn');
    expect(burn.args).toEqual([
      signer.publicKey(),
      1_000_000n,
      6,
      Uint8Array.from(Buffer.from(`${'00'.repeat(12)}${SENDER.slice(2).toLowerCase()}`, 'hex')),
      USDC,
      new Uint8Array(32),
      0n,
      2000,
    ]);
  });
});
