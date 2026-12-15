import { describe, expect, it, vi } from 'vitest';
import type { BurnPlan, CheckResult } from '../guard/check.ts';
import { CHAINS } from './chains.ts';
import { planBurn } from './plan.ts';

const RECEIVER = 'CC2C5QDACCF6QQE5NFFUHTPU4HSG4ELXEAXKQXHILY55BIPJ5OPCTDVW';
const RECEIVER_BYTES = '0xb42ec060108be8409d694b43cdf4e1e46e1177202ea85ce85e3bd0a1e9eb9e29';
const request = { chain: 'ethereum-sepolia', amount: '1.5', receiver: RECEIVER, customerId: 43n } as const;
const accept = (): CheckResult => ({ ok: true, refusals: [], warnings: [] });

describe('planBurn', () => {
  it('builds the proven testnet call data', () => {
    const plan = planBurn(request, accept);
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
    const check = vi.fn<(plan: BurnPlan) => CheckResult>(accept);
    const plan = planBurn({ ...request, chain: 'base-sepolia', maxFee: 7n }, check);
    expect(check.mock.calls[0]?.[0]).toMatchObject({ sourceDomain: 6, destinationDomain: 27, sourceDecimals: 6, network: 'testnet' } satisfies Partial<BurnPlan>);
    expect(plan.ok && plan.call).toMatchObject({ burnToken: CHAINS['base-sepolia'].usdc, maxFee: 7n });
  });

  it('hands the guard the receiver bytes and the 8-byte id', () => {
    const check = vi.fn<(plan: BurnPlan) => CheckResult>(accept);
    planBurn(request, check);
    const given = check.mock.calls[0]?.[0];
    expect(Buffer.from(given?.mintRecipient ?? []).toString('hex')).toBe(RECEIVER_BYTES.slice(2));
    expect(given?.destinationCaller).toEqual(given?.mintRecipient);
    expect(Buffer.from(given?.hookData ?? []).toString('hex')).toBe('000000000000002b');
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
    expect(() => planBurn({ ...request, receiver: 'nope' }, accept)).toThrow();
  });
});
