import { Account, Address, Keypair, Networks, scValToNative, type Transaction, type rpc, type xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { muxedContractAddress } from '../strkey.ts';
import type { Freighter } from './freighter.ts';
import { NO_FREIGHTER, connectFreighter, sendUsdc } from './pay-stellar.ts';
import { config } from './testing.ts';

const payer = Keypair.random().publicKey();
const USDC = config.deployments.usdc;
const W = muxedContractAddress(config.deployments.treasury.id, 43n);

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
    await expect(connectFreighter(freighter({ isConnected: () => Promise.resolve({ isConnected: false }) }))).rejects.toThrow(NO_FREIGHTER);
  });

  it('passes on a refusal', async () => {
    await expect(connectFreighter(freighter({ requestAccess: () => Promise.resolve({ address: '', error: { message: 'User declined access' } }) }))).rejects.toThrow('User declined access');
  });
});

describe('sendUsdc', () => {
  it('has Freighter sign a USDC transfer from the payer to the W address', async () => {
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
    const hash = await sendUsdc(freighter(), { from: payer, to: W, units: 25_000_000n, usdc: USDC }, { server, networkPassphrase: Networks.TESTNET });
    const op = sent[0]?.operations[0];
    if (op?.type !== 'invokeHostFunction') throw new Error('not a contract call');
    const call = op.func.value as xdr.InvokeContractArgs;
    expect(hash).toBe('h9');
    expect(Address.fromScAddress(call.contractAddress).toString()).toBe(USDC);
    expect(call.functionName.toString()).toBe('transfer');
    expect(call.args.map((a): unknown => scValToNative(a))).toEqual([payer, W, 25_000_000n]);
  });
});
