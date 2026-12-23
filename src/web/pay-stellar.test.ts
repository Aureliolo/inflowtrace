import {
  Account,
  Address,
  Keypair,
  Networks,
  scValToNative,
  type Transaction,
  type rpc,
  type xdr,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import type { Freighter } from './freighter.ts';
import {
  NO_FREIGHTER,
  UnconfirmedError,
  connectFreighter,
  freighterMissing,
  payViaReceiver,
  sentOutcome,
} from './pay-stellar.ts';
import { config } from './testing.ts';

const payer = Keypair.random().publicKey();
const RECEIVER = config.deployments.receiver.id;

const freighter = (over: Partial<Freighter> = {}): Freighter => ({
  isConnected: () => Promise.resolve({ isConnected: true }),
  requestAccess: () => Promise.resolve({ address: payer }),
  signTransaction: (xdr) => Promise.resolve({ signedTxXdr: xdr }),
  ...over,
});

describe('connectFreighter', () => {
  it('returns the account Freighter grants', async () => {
    expect(await connectFreighter(freighter())).toBe(payer);
  });

  it('says Freighter is missing when the extension is not there', async () => {
    await expect(
      connectFreighter(freighter({ isConnected: () => Promise.resolve({ isConnected: false }) })),
    ).rejects.toThrow(NO_FREIGHTER);
  });

  it('tells a missing extension from any other failure', () => {
    expect(freighterMissing(new Error(NO_FREIGHTER))).toBe(true);
    expect(freighterMissing(new Error('User declined access'))).toBe(false);
    expect(freighterMissing('x')).toBe(false);
  });

  it('passes on a refusal', async () => {
    await expect(
      connectFreighter(
        freighter({
          requestAccess: () => Promise.resolve({ address: '', error: { message: 'User declined access' } }),
        }),
      ),
    ).rejects.toThrow('User declined access');
  });
});

describe('payViaReceiver', () => {
  it('has Freighter sign a pay call on the receiver for the customer', async () => {
    const sent: Transaction[] = [];
    const server = {
      getAccount: () => Promise.resolve(new Account(payer, '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: (tx: Transaction) => {
        sent.push(tx);
        return Promise.resolve({ status: 'PENDING', hash: 'h9' });
      },
      pollTransaction: () => Promise.resolve({ status: 'SUCCESS', events: { contractEventsXdr: [[]] } }),
    } as unknown as rpc.Server;
    const hash = await payViaReceiver(
      freighter(),
      { from: payer, receiver: RECEIVER, customerId: 43n, units: 25_000_000n },
      { server, networkPassphrase: Networks.TESTNET },
    );
    const op = sent[0]?.operations[0];
    if (op?.type !== 'invokeHostFunction') throw new Error('not a contract call');
    const call = op.func.value as xdr.InvokeContractArgs;
    expect(hash).toBe('h9');
    expect(Address.fromScAddress(call.contractAddress).toString()).toBe(RECEIVER);
    expect(call.functionName.toString()).toBe('pay');
    expect(call.args.map((a): unknown => scValToNative(a))).toEqual([payer, 43n, 25_000_000n]);
  });

  const unseen = (status: string): rpc.Server =>
    ({
      getAccount: () => Promise.resolve(new Account(payer, '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: () => Promise.resolve({ status: 'PENDING', hash: 'h1' }),
      pollTransaction: () => Promise.resolve({ status }),
    }) as unknown as rpc.Server;

  it('reports a sent transaction that is not yet seen as unconfirmed, with its hash', async () => {
    const error = await payViaReceiver(
      freighter(),
      { from: payer, receiver: RECEIVER, customerId: 43n, units: 1n },
      { server: unseen('NOT_FOUND'), networkPassphrase: Networks.TESTNET },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnconfirmedError);
    expect((error as UnconfirmedError).signed.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reports the hash as soon as the transaction is signed, before it is confirmed', async () => {
    const signed: string[] = [];
    await payViaReceiver(
      freighter(),
      { from: payer, receiver: RECEIVER, customerId: 43n, units: 1n },
      { server: unseen('NOT_FOUND'), networkPassphrase: Networks.TESTNET },
      (s) => signed.push(s.hash),
    ).catch(() => undefined);
    expect(signed).toHaveLength(1);
    expect(signed[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps a plain error when the wallet refuses before anything is signed', async () => {
    const refusing = freighter({ signTransaction: () => Promise.reject(new Error('declined')) });
    const error = await payViaReceiver(
      refusing,
      { from: payer, receiver: RECEIVER, customerId: 43n, units: 1n },
      { server: unseen('NOT_FOUND'), networkPassphrase: Networks.TESTNET },
    ).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(UnconfirmedError);
  });
});

describe('sentOutcome', () => {
  const server = (status: string): Pick<rpc.Server, 'getTransaction'> => ({
    getTransaction: () => Promise.resolve({ status }) as unknown as ReturnType<rpc.Server['getTransaction']>,
  });
  const signed = { hash: 'h', expires: 1000 };

  it.each([
    ['SUCCESS', 1000, 'success'],
    ['FAILED', 1000, 'failed'],
    ['NOT_FOUND', 1000, 'pending'],
    ['NOT_FOUND', 1031, 'expired'],
  ] as const)('reads %s at %i as %s', async (status, now, outcome) => {
    expect(await sentOutcome(server(status), signed, now)).toBe(outcome);
  });
});
