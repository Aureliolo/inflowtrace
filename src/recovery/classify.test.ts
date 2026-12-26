import { describe, expect, it } from 'vitest';
import { classify } from './classify.ts';
import { Asset, Networks } from '@stellar/stellar-sdk';
import {
  account,
  alice,
  bob,
  contract,
  deposit,
  evmSender,
  muxedAccount,
  muxedContract,
  treasury,
} from './fixtures.ts';
import type { Deposit, Reason } from './types.ts';

const customers = [alice, bob];
const run = (changes: Partial<Deposit>) => classify(deposit(changes), customers, treasury);

function expectReason(changes: Partial<Deposit>, reason: Reason): void {
  const result = run(changes);
  expect(result.status).toBe('exception');
  if (result.status === 'exception') {
    expect(result.reason).toBe(reason);
    expect(result.explanation.length).toBeGreaterThan(0);
  }
}

describe('attribution', () => {
  it('attributes an id memo that was issued', () => {
    expect(run({ memo: { type: 'id', value: '258' } })).toEqual({
      status: 'attributed',
      customerId: 258n,
      via: 'memo',
    });
  });
  it('attributes a text memo that is an open invoice reference', () => {
    expect(run({ memo: { type: 'text', value: 'INV-1042' } })).toEqual({
      status: 'attributed',
      customerId: 258n,
      via: 'memo',
    });
  });
  it('attributes an M address with an issued id', () => {
    expect(run({ destination: muxedAccount(777n) })).toEqual({ status: 'attributed', customerId: 777n, via: 'muxed' });
  });
  it('attributes a W address with an issued id', () => {
    expect(run({ destination: muxedContract(258n) })).toEqual({ status: 'attributed', customerId: 258n, via: 'muxed' });
  });
  it('attributes a hook recipient that is a customer', () => {
    expect(run({ hookCustomerId: 777n })).toEqual({ status: 'attributed', customerId: 777n, via: 'hook' });
  });
});

describe('asset forms', () => {
  it('reads an id memo with leading zeros as the same id', () => {
    expect(run({ memo: { type: 'id', value: '00258' } })).toMatchObject({ status: 'attributed', customerId: 258n });
  });

  it('attributes USDC given as its contract id', () => {
    const [code = '', issuer = ''] = (treasury.assets[0] ?? '').split(':');
    const sac = new Asset(code, issuer).contractId(Networks.TESTNET);
    const both = { ...treasury, assets: [...treasury.assets, sac] };
    const result = classify(deposit({ asset: sac, memo: { type: 'id', value: '258' } }), customers, both);
    expect(result.status).toBe('attributed');
  });
});

describe('exception reasons', () => {
  it('NO_MEMO for a bare account address without a memo', () => {
    expectReason({}, 'NO_MEMO');
  });
  it('UNKNOWN_MEMO for an id memo nobody holds', () => {
    expectReason({ memo: { type: 'id', value: '999' } }, 'UNKNOWN_MEMO');
  });
  it('UNKNOWN_MEMO for a text memo that matches no invoice', () => {
    expectReason({ memo: { type: 'text', value: 'thanks' } }, 'UNKNOWN_MEMO');
  });
  it('MEMO_WRONG_TYPE for a hash memo', () => {
    expectReason({ memo: { type: 'hash', value: 'ff'.repeat(32) } }, 'MEMO_WRONG_TYPE');
  });
  it('MEMO_WRONG_TYPE for an issued id written as a text memo', () => {
    expectReason({ memo: { type: 'text', value: '258' } }, 'MEMO_WRONG_TYPE');
  });
  it('MEMO_WRONG_TYPE for an issued id written as a text memo with leading zeros', () => {
    expectReason({ memo: { type: 'text', value: '00258' } }, 'MEMO_WRONG_TYPE');
  });
  it('UNKNOWN_MUXED_ID for an M address with an id never issued', () => {
    expectReason({ destination: muxedAccount(5n) }, 'UNKNOWN_MUXED_ID');
  });
  it('UNKNOWN_MUXED_ID for a W address with an id never issued', () => {
    expectReason({ destination: muxedContract(2n ** 63n) }, 'UNKNOWN_MUXED_ID');
  });
  it('WRONG_ASSET for another asset', () => {
    expectReason({ asset: 'EURC:' + account, memo: { type: 'id', value: '258' } }, 'WRONG_ASSET');
  });
  it('PLAIN_TREASURY_ADDRESS for the bare contract address', () => {
    expectReason({ destination: contract }, 'PLAIN_TREASURY_ADDRESS');
  });
  it('HOOK_MALFORMED, naming the length, for a hook that is not 8 bytes, never PLAIN_TREASURY_ADDRESS', () => {
    const cctp = { sourceDomain: 0, nonce: '0x01', sender: evmSender, hookLength: 4 };
    const result = run({ destination: contract, chain: { network: 'testnet', ledger: 1, eventId: 'e', cctp } });
    expect(result.status === 'exception' && result.reason).toBe('HOOK_MALFORMED');
    expect(result.status === 'exception' && result.explanation).toContain('It was 4 bytes, not 8.');
  });
  it('PLAIN_TREASURY_ADDRESS when the burn carried no hook at all', () => {
    const cctp = { sourceDomain: 0, nonce: '0x01', sender: evmSender, hookLength: 0 };
    expectReason(
      { destination: contract, chain: { network: 'testnet', ledger: 1, eventId: 'e', cctp } },
      'PLAIN_TREASURY_ADDRESS',
    );
  });
  it('HOOK_RECIPIENT_INVALID for a hook naming nobody we issued', () => {
    expectReason({ hookCustomerId: 31337n }, 'HOOK_RECIPIENT_INVALID');
  });
  it('names the id a hook asked for in the reason text', () => {
    const result = run({ hookCustomerId: 443n });
    expect(result.status === 'exception' && result.explanation).toBe(
      'The payment named customer ID 443, which does not exist.',
    );
  });
  it('names the id a muxed address carried in the reason text', () => {
    const result = run({ destination: muxedAccount(999n) });
    expect(result.status === 'exception' && result.explanation).toBe(
      'The deposit went to a muxed address carrying unknown customer ID 999.',
    );
  });
  it('names the id an id memo asked for in the reason text', () => {
    const result = run({ memo: { type: 'id', value: '259' } });
    expect(result.status === 'exception' && result.explanation).toBe('The memo named unknown customer ID 259.');
  });
  it('keeps the named id when the amount is dust', () => {
    const result = run({ hookCustomerId: 443n, amount: treasury.minAmount - 1n });
    expect(result.status === 'exception' && result.reason).toBe('AMOUNT_DUST');
    expect(result.status === 'exception' && result.explanation).toContain('unknown customer ID 443');
  });
  it('keeps the named id when the asset is wrong', () => {
    const result = run({ hookCustomerId: 443n, asset: 'XLM' });
    expect(result.status === 'exception' && result.reason).toBe('WRONG_ASSET');
    expect(result.status === 'exception' && result.explanation).toContain('unknown customer ID 443');
  });
  it('AMOUNT_DUST below the minimum', () => {
    expectReason({ amount: treasury.minAmount - 1n, memo: { type: 'id', value: '258' } }, 'AMOUNT_DUST');
  });
  it('PLAIN_TREASURY_ADDRESS for a dust amount to the bare contract address, since the route wins', () => {
    expectReason({ destination: contract, amount: treasury.minAmount - 1n }, 'PLAIN_TREASURY_ADDRESS');
  });
  it('says a dust deposit reached the customer, instead of claiming it was held back', () => {
    const result = run({ amount: treasury.minAmount - 1n, destination: muxedContract(258n) });
    expect(result.status === 'exception' && result.explanation).toBe(
      'The deposit reached customer 258, but 0.9999999 USDC is below the 1.00 USDC minimum we attribute, so it is held for review.',
    );
  });
  it('keeps the plain dust wording when the dust reached no customer', () => {
    const result = run({ amount: treasury.minAmount - 1n });
    expect(result.status === 'exception' && result.explanation).toBe(
      'The amount is below the minimum we attribute, so it is held for review.',
    );
  });
  it('accepts an amount exactly at the minimum', () => {
    expect(run({ amount: treasury.minAmount, memo: { type: 'id', value: '258' } }).status).toBe('attributed');
  });
});
