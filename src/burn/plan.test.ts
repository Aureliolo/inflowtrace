import { describe, expect, it } from 'vitest';
import { CHAINS } from './chains.ts';
import { planBurn } from './plan.ts';

const RECEIVER = 'CC2C5QDACCF6QQE5NFFUHTPU4HSG4ELXEAXKQXHILY55BIPJ5OPCTDVW';
const RECEIVER_BYTES = '0xb42ec060108be8409d694b43cdf4e1e46e1177202ea85ce85e3bd0a1e9eb9e29';
const request = { chain: 'ethereum-sepolia', amount: '1.5', receiver: RECEIVER, customerId: 43n } as const;

describe('planBurn', () => {
  it('builds the proven testnet call data', () => {
    const plan = planBurn(request);
    expect(plan).toEqual({
      ok: true,
      call: {
        chain: 'ethereum-sepolia',
        amount: 1_500_000n,
        destinationDomain: 27,
        mintRecipient: RECEIVER_BYTES,
        burnToken: CHAINS['ethereum-sepolia'].usdc,
        destinationCaller: RECEIVER_BYTES,
        maxFee: 0n,
        minFinalityThreshold: 2000,
        hookData: '0x000000000000002b',
      },
    });
  });

  it('uses the Base Sepolia domain and token, and a given max fee', () => {
    const plan = planBurn({ ...request, chain: 'base-sepolia', maxFee: 7n });
    expect(plan.ok && plan.call).toMatchObject({ burnToken: CHAINS['base-sepolia'].usdc, maxFee: 7n });
  });

  it('accepts the proven spike-3 inputs with the real guard', () => {
    const plan = planBurn({ ...request, amount: '10' });
    expect(plan.ok).toBe(true);
    expect(plan.ok && plan.call.hookData).toBe('0x000000000000002b');
  });

  it('refuses without building a call when the guard refuses', () => {
    const plan = planBurn({ ...request, amount: '0' });
    expect(plan.ok).toBe(false);
    expect(!plan.ok && plan.result.refusals.map((r) => r.code)).toContain('AMOUNT_ZERO');
  });

  it('throws on a receiver that is not a contract id', () => {
    expect(() => planBurn({ ...request, receiver: 'nope' })).toThrow();
  });
});
