import { Account, Address, Keypair, Networks, scValToNative, type Transaction, type rpc, type xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { createPayClient } from './stellar.ts';

const signer = Keypair.random();
const RECEIVER = 'CDLNHKGQTXR2P4A4GR5IG4UIXIHJ7D5U4AGEGNH3ORQ2G72PSQMD3CXF';

describe('createPayClient', () => {
  it('calls pay on the receiver with the signer as payer, the customer and the amount', async () => {
    const sent: Transaction[] = [];
    const server = {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: (tx: Transaction) => { sent.push(tx); return Promise.resolve({ status: 'PENDING', hash: 'h1' }); },
      pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
    } as unknown as rpc.Server;
    const hash = await createPayClient({ server, signer, networkPassphrase: Networks.TESTNET, receiver: RECEIVER }).pay(43n, 25_000_000n);
    const op = sent[0]?.operations[0];
    if (op?.type !== 'invokeHostFunction') throw new Error('not a contract call');
    const call = op.func.value as xdr.InvokeContractArgs;
    expect(hash).toBe('h1');
    expect(Address.fromScAddress(call.contractAddress).toString()).toBe(RECEIVER);
    expect(call.functionName.toString()).toBe('pay');
    expect(call.args.map((a): unknown => scValToNative(a))).toEqual([signer.publicKey(), 43n, 25_000_000n]);
  });

  it('names a refused transaction by its hex hash, even when the server hands the hash back as bytes', async () => {
    const server = {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: () => Promise.resolve({ status: 'ERROR', hash: Uint8Array.from([125, 207, 228]) }),
    } as unknown as rpc.Server;
    const failure = await createPayClient({ server, signer, networkPassphrase: Networks.TESTNET, receiver: RECEIVER }).pay(43n, 25_000_000n).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/^Stellar rejected the transaction [0-9a-f]{64}$/);
  });
});
