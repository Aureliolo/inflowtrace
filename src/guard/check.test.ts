import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { checkBurn, checkTrustline, FORWARDERS, type BurnPlan, type RefusalCode } from './check.js';
import { buildHookData } from './hook.js';

const G = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1));
const M = StrKey.encodeMed25519PublicKey(new Uint8Array(40).fill(2));
const C = StrKey.encodeContract(new Uint8Array(32).fill(3));
const W = StrKey.encodeMuxedContract(new Uint8Array(40).fill(4));

const forwarder = (network: 'testnet' | 'mainnet') => StrKey.decodeContract(FORWARDERS[network]);

const good = (over: Partial<BurnPlan> = {}): BurnPlan => ({
  sourceDomain: 6,
  destinationDomain: 27,
  mintRecipient: forwarder('testnet'),
  destinationCaller: forwarder('testnet'),
  amount: '12.5',
  sourceDecimals: 6,
  hookData: buildHookData({ recipient: C, customerId: 7n }),
  network: 'testnet',
  ...over,
});

const codes = (plan: BurnPlan): RefusalCode[] => checkBurn(plan).refusals.map((r) => r.code);

describe('checkBurn', () => {
  it('accepts a correct plan on both networks', () => {
    expect(checkBurn(good())).toEqual({ ok: true, refusals: [], warnings: [] });
    const main = good({ network: 'mainnet', mintRecipient: forwarder('mainnet'), destinationCaller: forwarder('mainnet') });
    expect(checkBurn(main).ok).toBe(true);
  });

  it('refuses DESTINATION_NOT_STELLAR', () => {
    expect(codes(good({ destinationDomain: 6 }))).toEqual(['DESTINATION_NOT_STELLAR']);
  });

  it('refuses MINT_RECIPIENT_NOT_FORWARDER, including the other network forwarder', () => {
    expect(codes(good({ mintRecipient: new Uint8Array(32) }))).toEqual(['MINT_RECIPIENT_NOT_FORWARDER']);
    expect(codes(good({ mintRecipient: forwarder('mainnet') }))).toEqual(['MINT_RECIPIENT_NOT_FORWARDER']);
  });

  it('refuses DESTINATION_CALLER_NOT_FORWARDER, including a zero caller', () => {
    expect(codes(good({ destinationCaller: new Uint8Array(32) }))).toEqual(['DESTINATION_CALLER_NOT_FORWARDER']);
  });

  it('refuses W_TO_FORWARDER', () => {
    expect(codes(good({ hookData: buildHookData({ recipient: W }) }))).toEqual(['W_TO_FORWARDER']);
  });

  it('refuses RECIPIENT_INVALID for a bad checksum and for another strkey type', () => {
    const bad = G.slice(0, -1) + (G.endsWith('A') ? 'B' : 'A');
    expect(codes(good({ hookData: buildHookData({ recipient: bad }) }))).toEqual(['RECIPIENT_INVALID']);
    expect(codes(good({ hookData: buildHookData({ recipient: 'hello' }) }))).toEqual(['RECIPIENT_INVALID']);
    expect(codes(good({ hookData: buildHookData({ recipient: StrKey.encodeSha256Hash(new Uint8Array(32)) }) }))).toEqual([
      'RECIPIENT_INVALID',
    ]);
  });

  it('refuses HOOK_MALFORMED', () => {
    expect(codes(good({ hookData: new Uint8Array(5) }))).toEqual(['HOOK_MALFORMED']);
  });

  it('refuses AMOUNT_ZERO', () => {
    expect(codes(good({ amount: '0.000' }))).toEqual(['AMOUNT_ZERO']);
  });

  it('refuses AMOUNT_INVALID', () => {
    expect(codes(good({ amount: '-1' }))).toEqual(['AMOUNT_INVALID']);
  });

  it('refuses AMOUNT_PRECISION by source decimals', () => {
    expect(codes(good({ amount: '1.1234567' }))).toEqual(['AMOUNT_PRECISION']);
    expect(codes(good({ amount: '1.1234567', sourceDecimals: 7 }))).toEqual(['SOURCE_DECIMALS_MISMATCH', 'AMOUNT_PRECISION']);
  });

  it('derives decimals from the source domain, never from the plan', () => {
    expect(codes(good({ sourceDomain: 0, sourceDecimals: 7, amount: '1.1234567' }))).toEqual(['SOURCE_DECIMALS_MISMATCH', 'AMOUNT_PRECISION']);
    expect(codes(good({ sourceDomain: 0, sourceDecimals: 18, amount: '1.123456789012345678' }))).toEqual(['SOURCE_DECIMALS_MISMATCH', 'AMOUNT_PRECISION']);
  });

  it('refuses a Stellar source domain', () => {
    expect(codes(good({ sourceDomain: 27, sourceDecimals: 7 }))).toEqual(['SOURCE_DOMAIN_STELLAR']);
  });

  it('refuses a hook recipient equal to the forwarder', () => {
    expect(codes(good({ hookData: buildHookData({ recipient: FORWARDERS.testnet, customerId: 7n }) }))).toEqual(['HOOK_RECIPIENT_IS_FORWARDER']);
  });

  it('refuses a hook with no customer id when a list is given', () => {
    expect(codes(good({ hookData: buildHookData({ recipient: C }), issuedCustomerIds: [7n] }))).toEqual(['UNKNOWN_CUSTOMER_ID']);
  });

  it('refuses UNKNOWN_CUSTOMER_ID only when a list is given', () => {
    expect(codes(good({ issuedCustomerIds: [1n, 2n] }))).toEqual(['UNKNOWN_CUSTOMER_ID']);
    expect(codes(good({ issuedCustomerIds: [7n] }))).toEqual([]);
    expect(codes(good())).toEqual([]);
  });

  it('lists every problem at once with a plain message and a fix', () => {
    const result = checkBurn(good({ destinationDomain: 0, amount: '0', hookData: new Uint8Array(1) }));
    expect(result.refusals.map((r) => r.code)).toEqual(['DESTINATION_NOT_STELLAR', 'AMOUNT_ZERO', 'HOOK_MALFORMED']);
    for (const r of result.refusals) expect([r.message, r.fix].every((s) => s.length > 0)).toBe(true);
  });

  it('warns about a trustline for a G recipient without refusing', () => {
    const plan = good({ hookData: buildHookData({ recipient: G }) });
    const result = checkBurn(plan);
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.code)).toEqual(['TRUSTLINE_REQUIRED']);
    expect(checkBurn({ ...plan, hasTrustline: true }).warnings).toEqual([]);
  });
});

describe('checkTrustline', () => {
  it('only concerns G addresses and a missing trustline', () => {
    expect(checkTrustline(G, false)?.code).toBe('TRUSTLINE_REQUIRED');
    expect(checkTrustline(G, true)).toBeUndefined();
    expect(checkTrustline(M, false)).toBeUndefined();
    expect(checkTrustline(C, undefined)).toBeUndefined();
  });
});
