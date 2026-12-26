import { StrKey } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  checkBurn,
  checkTrustline,
  FORWARDERS,
  TESTNET_RECEIVERS,
  type BurnPlan,
  type RefusalCode,
  type Route,
} from './check.ts';
import { STELLAR_USDC_ISSUER } from '../cctp.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { formatUsdc } from '../recovery/format.ts';
import { buildCustomerHook, buildHookData } from './hook.ts';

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

const M7 = StrKey.encodeMed25519PublicKey(Buffer.from([...new Uint8Array(32).fill(1), 0, 0, 0, 0, 0, 0, 0, 7]));
const clean: Partial<BurnPlan> = { hookData: buildHookData({ recipient: M7 }), hasTrustline: true };

const fwd: Route = { kind: 'forwarder' };
const RECEIVER = StrKey.encodeContract(new Uint8Array(32).fill(9));
const receiverBytes = StrKey.decodeContract(RECEIVER);
const own: Route = { kind: 'inflowtrace', receiver: RECEIVER };
const codes = (plan: BurnPlan, route: Route = fwd): RefusalCode[] => checkBurn(plan, route).refusals.map((r) => r.code);
const goodOwn = (over: Partial<BurnPlan> = {}): BurnPlan =>
  good({ mintRecipient: receiverBytes, destinationCaller: receiverBytes, hookData: buildCustomerHook(7n), ...over });

describe('the fee, finality and token of a plan', () => {
  const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
  const fast = (over: Partial<BurnPlan>): BurnPlan => good({ minFinalityThreshold: 1000, ...over });

  it('accepts the real USDC of the source chain, in any letter case', () => {
    expect(codes(good({ burnToken: USDC }))).toEqual([]);
    expect(codes(good({ burnToken: USDC.toLowerCase() }))).toEqual([]);
  });

  it('refuses another burnToken and names the right one', () => {
    const result = checkBurn(good({ burnToken: '0x' + '11'.repeat(20) }), fwd);
    expect(result.refusals.map((r) => r.code)).toEqual(['BURN_TOKEN_NOT_USDC']);
    expect(result.refusals[0]?.fix).toContain(USDC);
  });

  it('warns when it has no address to compare with', () => {
    const main = good({
      network: 'mainnet',
      mintRecipient: forwarder('mainnet'),
      destinationCaller: forwarder('mainnet'),
      burnToken: USDC,
    });
    expect(checkBurn(main, fwd).warnings.map((w) => w.code)).toContain('BURN_TOKEN_UNCHECKED');
  });

  it('refuses a fast fee that can leave less than the minimum, also with no threshold given', () => {
    expect(codes(goodOwn({ amount: '1', maxFee: '0.5', minFinalityThreshold: 1000 }), own)).toEqual([
      'MAX_FEE_BELOW_MINIMUM',
    ]);
    expect(codes(goodOwn({ amount: '1', maxFee: '0.5' }), own)).toEqual(['MAX_FEE_BELOW_MINIMUM']);
    expect(codes(fast({ amount: '1', maxFee: '0.5' }))).toEqual([]);
  });

  it('accepts a fee that leaves the minimum, and any fee on a standard transfer', () => {
    expect(codes(fast({ amount: '1.5', maxFee: '0.5' }))).toEqual([]);
    expect(codes(good({ amount: '1', maxFee: '0.5', minFinalityThreshold: 2000 }))).toEqual([]);
  });

  it.each(['5', '6'])('refuses a maxFee of %s on a standard transfer of 5, which Circle rejects', (maxFee) => {
    expect(codes(good({ amount: '5', maxFee, minFinalityThreshold: 2000 }))).toEqual(['MAX_FEE_INVALID']);
  });

  it.each([
    ['a fast', { minFinalityThreshold: 1000 }],
    ['an unset', {}],
  ])('refuses a maxFee equal to the amount at %s threshold', (_name, over) => {
    expect(codes(good({ amount: '5', maxFee: '5', ...over }))).toEqual(['MAX_FEE_INVALID']);
  });

  it('refuses a zero amount once, whatever the maxFee', () => {
    expect(codes(good({ amount: '0', maxFee: '0' }))).toEqual(['AMOUNT_ZERO']);
  });

  it('refuses a maxFee that is not a USDC amount', () => {
    expect(codes(fast({ maxFee: '-1' }))).toEqual(['MAX_FEE_INVALID']);
    expect(codes(fast({ maxFee: '0.0000001' }))).toEqual(['MAX_FEE_INVALID']);
  });

  it('reports a field it does not read, in the plan and in the route', () => {
    const plan = { ...good({ ...clean, issuedCustomerIds: [7n] }), maxfee: '1' };
    const result = checkBurn(plan, { kind: 'forwarder', extra: 1 } as Route);
    expect(result.warnings.map((w) => [w.code, w.message.split(' field ')[1]?.split(',')[0]])).toEqual([
      ['UNKNOWN_FIELD', 'maxfee'],
      ['UNKNOWN_FIELD', 'route.extra'],
    ]);
  });
});

describe('checkBurn', () => {
  it('accepts a correct plan on both networks', () => {
    expect(checkBurn(good({ ...clean, issuedCustomerIds: [7n] }), fwd)).toEqual({
      ok: true,
      refusals: [],
      warnings: [],
    });
    const main = good({
      network: 'mainnet',
      mintRecipient: forwarder('mainnet'),
      destinationCaller: forwarder('mainnet'),
    });
    expect(checkBurn(main, fwd).ok).toBe(true);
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
    expect(
      codes(good({ hookData: buildHookData({ recipient: StrKey.encodeSha256Hash(new Uint8Array(32)) }) })),
    ).toEqual(['RECIPIENT_INVALID']);
  });

  it('refuses HOOK_MALFORMED', () => {
    expect(codes(good({ hookData: new Uint8Array(5) }))).toEqual(['HOOK_MALFORMED']);
  });

  it('refuses AMOUNT_ZERO', () => {
    expect(codes(good({ amount: '0.000' }))).toEqual(['AMOUNT_ZERO']);
  });

  it('refuses AMOUNT_BELOW_MINIMUM only on the inflowtrace route, where the desk is', () => {
    expect(codes(goodOwn({ amount: '0.999999' }), own)).toEqual(['AMOUNT_BELOW_MINIMUM']);
    expect(codes(goodOwn({ amount: formatUsdc(MIN_ATTRIBUTABLE) }), own)).toEqual([]);
    expect(codes(good({ amount: '0.1' }))).toEqual([]);
  });

  it('warns about first bytes that are not zero and about extra bytes, which the forwarder ignores', () => {
    const marked = new Uint8Array(buildHookData({ recipient: C }));
    marked.set([99, 99]);
    const tail = new Uint8Array([...buildHookData({ recipient: C }), 1, 2, 3]);
    for (const [hookData, code] of [
      [marked, 'HOOK_PADDING_IGNORED'],
      [tail, 'HOOK_EXTRA_IGNORED'],
    ] as const) {
      const result = checkBurn(good({ hookData }), fwd);
      expect([result.ok, result.warnings.map((w) => w.code)]).toEqual([true, [code]]);
    }
    expect(codes(good({ hookData: marked.subarray(0, -1) }))).toEqual(['HOOK_MALFORMED']);
    expect(codes(good({ hookData: tail.subarray(0, 40) }))).toEqual(['HOOK_MALFORMED']);
  });

  it('warns about a source domain Circle does not list, and about more than one burn can hold', () => {
    const listed = (over: Partial<BurnPlan>) => good({ ...clean, issuedCustomerIds: [7n], ...over });
    const warned = (over: Partial<BurnPlan>) => checkBurn(listed(over), fwd).warnings.map((w) => w.code);
    expect(warned({ sourceDomain: 99 })).toEqual(['SOURCE_DOMAIN_UNKNOWN']);
    expect(warned({ sourceDomain: 8 })).toEqual(['SOURCE_DOMAIN_UNKNOWN']);
    expect(warned({ sourceDomain: 9 })).toEqual(['SOURCE_DOMAIN_UNKNOWN']);
    const over = checkBurn(listed({ amount: '10000000.000001' }), fwd).warnings;
    expect(over.map((w) => w.code)).toEqual(['AMOUNT_OVER_BURN_LIMIT']);
    expect(over[0]?.message).toContain('This one from Base is larger');
    expect(warned({ amount: '10000000' })).toEqual([]);
  });

  it('refuses AMOUNT_INVALID', () => {
    expect(codes(good({ amount: '-1' }))).toEqual(['AMOUNT_INVALID']);
  });

  it('refuses AMOUNT_PRECISION by source decimals', () => {
    expect(codes(good({ amount: '1.1234567' }))).toEqual(['AMOUNT_PRECISION']);
    expect(codes(good({ amount: '1.1234567', sourceDecimals: 7 }))).toEqual([
      'SOURCE_DECIMALS_MISMATCH',
      'AMOUNT_PRECISION',
    ]);
  });

  it('derives decimals from the source domain, never from the plan', () => {
    expect(codes(good({ sourceDomain: 0, sourceDecimals: 7, amount: '1.1234567' }))).toEqual([
      'SOURCE_DECIMALS_MISMATCH',
      'AMOUNT_PRECISION',
    ]);
    expect(codes(good({ sourceDomain: 0, sourceDecimals: 18, amount: '1.123456789012345678' }))).toEqual([
      'SOURCE_DECIMALS_MISMATCH',
      'AMOUNT_PRECISION',
    ]);
  });

  it('refuses a Stellar source domain', () => {
    expect(codes(good({ sourceDomain: 27, sourceDecimals: 7 }))).toEqual(['SOURCE_DOMAIN_STELLAR']);
  });

  it('refuses a hook recipient equal to the forwarder', () => {
    expect(codes(good({ hookData: buildHookData({ recipient: FORWARDERS.testnet, customerId: 7n }) }))).toEqual([
      'HOOK_RECIPIENT_IS_FORWARDER',
    ]);
  });

  it('refuses a hook with no customer id when a list is given', () => {
    expect(codes(good({ hookData: buildHookData({ recipient: C }), issuedCustomerIds: [7n] }))).toEqual([
      'UNKNOWN_CUSTOMER_ID',
    ]);
  });

  it('refuses UNKNOWN_CUSTOMER_ID only when a list is given', () => {
    expect(codes(good({ issuedCustomerIds: [1n, 2n] }))).toEqual(['UNKNOWN_CUSTOMER_ID']);
    expect(codes(good({ issuedCustomerIds: [7n] }))).toEqual([]);
    expect(codes(good())).toEqual([]);
  });

  it('lists every problem at once with a plain message and a fix', () => {
    const result = checkBurn(good({ destinationDomain: 0, amount: '0', hookData: new Uint8Array(1) }), fwd);
    expect(result.refusals.map((r) => r.code)).toEqual(['DESTINATION_NOT_STELLAR', 'AMOUNT_ZERO', 'HOOK_MALFORMED']);
    for (const r of result.refusals) expect([r.message, r.fix].every((s) => s.length > 0)).toBe(true);
  });

  it('refuses a plan that says the account has no trustline', () => {
    const plan = good({ hookData: buildHookData({ recipient: G }), hasTrustline: false });
    expect(codes(plan)).toEqual(['TRUSTLINE_MISSING']);
  });

  it('warns about an unknown trustline for a G recipient without refusing', () => {
    const plan = good({ hookData: buildHookData({ recipient: G }) });
    const result = checkBurn(plan, fwd);
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.code)).toEqual(['TRUSTLINE_REQUIRED']);
    expect(checkBurn({ ...plan, hasTrustline: true }, fwd).warnings).toEqual([]);
  });
});

describe('checkBurn on the inflowtrace route', () => {
  it('accepts a plan that mints into the receiver with a bare customer id', () => {
    expect(checkBurn(goodOwn({ issuedCustomerIds: [7n] }), own)).toEqual({ ok: true, refusals: [], warnings: [] });
  });

  it('warns that it could not check the customer id when no list is given, without refusing', () => {
    const result = checkBurn(goodOwn(), own);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([
      {
        code: 'ISSUED_IDS_NOT_GIVEN',
        message: 'The guard could not check that customer id 7 was issued.',
        fix: 'Pass issuedCustomerIds with the ids you have issued.',
      },
    ]);
  });

  it('does not warn about issued ids when the hook holds no customer id', () => {
    expect(checkBurn(goodOwn({ hookData: new Uint8Array(3) }), own).warnings).toEqual([]);
  });

  it('refuses MINT_RECIPIENT_NOT_RECEIVER, including the forwarder', () => {
    expect(codes(goodOwn({ mintRecipient: forwarder('testnet') }), own)).toEqual(['MINT_RECIPIENT_NOT_RECEIVER']);
  });

  it('says where the USDC goes when mintRecipient is wrong, all zeros included', () => {
    for (const mintRecipient of [new Uint8Array(32), new Uint8Array(32).fill(7)]) {
      const [refusal] = checkBurn(goodOwn({ mintRecipient }), own).refusals;
      expect(refusal?.message).toContain('the USDC would not reach it and can be stuck for good');
      expect(refusal?.message).not.toMatch(/spend the message|anyone could deliver/);
    }
  });

  it('refuses a route whose receiver is the Circle forwarder', () => {
    for (const network of ['testnet', 'mainnet'] as const) {
      const bytes = forwarder(network);
      const plan = goodOwn({ mintRecipient: bytes, destinationCaller: bytes });
      expect(codes(plan, { kind: 'inflowtrace', receiver: FORWARDERS[network] })).toEqual(['RECEIVER_IS_FORWARDER']);
    }
  });

  it('refuses DESTINATION_CALLER_NOT_RECEIVER', () => {
    expect(codes(goodOwn({ destinationCaller: forwarder('testnet') }), own)).toEqual([
      'DESTINATION_CALLER_NOT_RECEIVER',
    ]);
  });

  it('refuses a zero destinationCaller and says anyone could deliver it unattributed', () => {
    const result = checkBurn(goodOwn({ destinationCaller: new Uint8Array(32) }), own);
    expect(result.refusals.map((r) => r.code)).toEqual(['DESTINATION_CALLER_NOT_RECEIVER']);
    expect(result.refusals[0]?.message).toContain('anyone could deliver');
    expect(result.refusals[0]?.message).toContain('unattributed');
  });

  it('refuses HOOK_NOT_CUSTOMER_ID unless the hook is exactly 8 bytes', () => {
    expect(codes(goodOwn({ hookData: new Uint8Array(7) }), own)).toEqual(['HOOK_NOT_CUSTOMER_ID']);
    expect(codes(goodOwn({ hookData: new Uint8Array(9) }), own)).toEqual(['HOOK_NOT_CUSTOMER_ID']);
    expect(codes(goodOwn({ hookData: buildHookData({ recipient: C, customerId: 7n }) }), own)).toEqual([
      'HOOK_NOT_CUSTOMER_ID',
    ]);
  });

  it('refuses UNKNOWN_CUSTOMER_ID only when a list is given', () => {
    expect(codes(goodOwn({ issuedCustomerIds: [1n] }), own)).toEqual(['UNKNOWN_CUSTOMER_ID']);
    expect(codes(goodOwn({ issuedCustomerIds: [7n] }), own)).toEqual([]);
  });

  it('keeps the shared domain, amount and precision refusals', () => {
    expect(codes(goodOwn({ destinationDomain: 6 }), own)).toEqual(['DESTINATION_NOT_STELLAR']);
    expect(codes(goodOwn({ amount: '0' }), own)).toEqual(['AMOUNT_ZERO']);
    expect(codes(goodOwn({ amount: '1.1234567' }), own)).toEqual(['AMOUNT_PRECISION']);
  });
});

describe('issued ids on the forwarder route', () => {
  const warned = (plan: BurnPlan): string[] => checkBurn(plan, fwd).warnings.map((w) => w.code);

  it('warns when the hook carries a customer id and no list is given', () => {
    expect(warned(good(clean))).toEqual(['ISSUED_IDS_NOT_GIVEN']);
  });

  it('stays quiet when the hook carries no customer id', () => {
    expect(warned(good({ hookData: buildHookData({ recipient: C }) }))).toEqual([]);
  });
});

describe('a muxed recipient on the forwarder route', () => {
  const muxed = (id: bigint): string =>
    StrKey.encodeMed25519PublicKey(Buffer.from([...new Uint8Array(32).fill(1), ...buildCustomerHook(id)]));
  const to = (recipient: string, over: Partial<BurnPlan> = {}, customerId?: bigint): BurnPlan =>
    good({
      hookData: buildHookData(customerId === undefined ? { recipient } : { recipient, customerId }),
      hasTrustline: true,
      ...over,
    });
  const issuedCustomerIds = [7n, 43n];

  it('passes a listed number from the address', () => {
    expect(checkBurn(to(muxed(43n), { issuedCustomerIds }), fwd)).toEqual({ ok: true, refusals: [], warnings: [] });
  });

  it('refuses an unlisted number from the address', () => {
    const { refusals } = checkBurn(to(muxed(443n), { issuedCustomerIds }), fwd);
    expect(refusals.map((r) => [r.code, r.message])).toEqual([
      ['UNKNOWN_CUSTOMER_ID', 'Customer id 443 has not been issued.'],
    ]);
  });

  it('warns that it could not check the number when no list is given', () => {
    const { ok, warnings } = checkBurn(to(muxed(43n)), fwd);
    expect(ok).toBe(true);
    expect(warnings.map((w) => w.code)).toEqual(['ISSUED_IDS_NOT_GIVEN']);
  });

  it('warns about the trustline of the account inside the address', () => {
    const plan = good({ hookData: buildHookData({ recipient: muxed(43n) }), issuedCustomerIds });
    expect(checkBurn(plan, fwd).warnings.map((w) => w.code)).toEqual(['TRUSTLINE_REQUIRED']);
  });

  it('accepts id bytes that repeat the number and refuses ones that differ', () => {
    expect(codes(to(muxed(43n), { issuedCustomerIds }, 43n))).toEqual([]);
    expect(codes(to(muxed(43n), { issuedCustomerIds }, 7n))).toEqual(['CUSTOMER_ID_MISMATCH']);
    expect(codes(to(muxed(43n), {}, 7n))).toEqual(['CUSTOMER_ID_MISMATCH']);
    expect(codes(to(muxed(7n), { issuedCustomerIds }, 443n))).toEqual(['CUSTOMER_ID_MISMATCH']);
    expect(checkBurn(to(muxed(43n), {}, 7n), fwd).warnings[0]?.message).toContain('customer id 43');
  });

  it('still takes the number of a C recipient from the id bytes', () => {
    expect(codes(to(C, { issuedCustomerIds }, 43n))).toEqual([]);
    expect(codes(to(C, { issuedCustomerIds }))).toEqual(['UNKNOWN_CUSTOMER_ID']);
  });

  it('refuses id bytes after a G address, which the forwarder ignores', () => {
    expect(codes(to(G, { issuedCustomerIds }, 43n))).toEqual(['CUSTOMER_ID_IGNORED']);
    expect(codes(to(G, {}, 43n))).toEqual(['CUSTOMER_ID_IGNORED']);
  });

  it('refuses a byte order mark before the address, which the forwarder cannot parse', () => {
    expect(codes(to(`\u{FEFF}${muxed(43n)}`))).toEqual(['RECIPIENT_INVALID']);
  });

  it.each([
    ['testnet', 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'],
    ['mainnet', 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'],
  ] as const)('refuses the %s USDC token contract as recipient', (network, token) => {
    const plan = to(token, {
      network,
      mintRecipient: forwarder(network),
      destinationCaller: forwarder(network),
    });
    expect(codes(plan)).toEqual(['HOOK_RECIPIENT_IS_USDC']);
  });
});

describe('the wallet sentence for a wrong mintRecipient', () => {
  const message = (mintRecipient: Uint8Array): string | undefined =>
    checkBurn(good({ network: 'mainnet', mintRecipient }), fwd).refusals.find(
      (r) => r.code === 'MINT_RECIPIENT_NOT_FORWARDER',
    )?.message;
  const padded = new Uint8Array(32).fill(5).fill(0, 0, 12);

  it.each([
    ['all zeros', new Uint8Array(32)],
    ['a left-padded EVM address', padded],
  ])('is left out for %s', (_, value) => {
    expect(message(value)).not.toContain('wallet');
  });

  it("names the wrong network's forwarder instead", () => {
    expect(message(forwarder('testnet'))).toContain("the plan names the wrong network's forwarder");
    expect(message(forwarder('testnet'))).not.toContain('wallet');
  });

  it('is built without a global Buffer', () => {
    vi.stubGlobal('Buffer', undefined);
    const text = message(new Uint8Array(32).fill(1));
    expect(text).toContain(`the wallet ${G}`);
  });
});

describe('checkTrustline', () => {
  it('only concerns G addresses and a missing trustline', () => {
    expect(checkTrustline(G, false)?.code).toBe('TRUSTLINE_MISSING');
    expect(checkTrustline(G, undefined)?.code).toBe('TRUSTLINE_REQUIRED');
    expect(checkTrustline(G, true)).toBeUndefined();
    expect(checkTrustline(M, false)).toBeUndefined();
    expect(checkTrustline(C, undefined)).toBeUndefined();
  });
});

describe('a forwarder recipient that would lose the money', () => {
  const to = (recipient: string, over: Partial<BurnPlan> = {}) =>
    good({ hookData: buildHookData({ recipient }), ...over });

  it('refuses one of our receivers, which would never book the arrival', () => {
    for (const receiver of TESTNET_RECEIVERS) {
      const hookData = buildHookData({ recipient: receiver, customerId: 43n });
      expect(codes(good({ hookData, issuedCustomerIds: [43n] }))).toEqual(['HOOK_RECIPIENT_IS_RECEIVER']);
    }
  });

  it('warns that bytes after a C address are ignored, and passes it', () => {
    const result = checkBurn(good(), fwd);
    expect([result.ok, result.warnings.map((w) => w.code)]).toEqual([
      true,
      ['ISSUED_IDS_NOT_GIVEN', 'HOOK_EXTRA_IGNORED'],
    ]);
    expect(checkBurn(to(C), fwd).warnings).toEqual([]);
  });

  it('sends nobody to the receiver contract as hook recipient', () => {
    for (const recipient of [W, FORWARDERS.testnet]) {
      expect(checkBurn(to(recipient), fwd).refusals[0]?.fix).toContain(
        'a receiver contract you deployed as mint recipient',
      );
    }
  });

  it('refuses the USDC issuer, also muxed, and asks for no trustline', () => {
    for (const network of ['testnet', 'mainnet'] as const) {
      const issuer = STELLAR_USDC_ISSUER[network];
      const raw = [...StrKey.decodeEd25519PublicKey(issuer), 0, 0, 0, 0, 0, 0, 0, 7];
      const muxed = StrKey.encodeMed25519PublicKey(Buffer.from(raw));
      const fw = forwarder(network);
      for (const recipient of [issuer, muxed]) {
        const result = checkBurn(
          to(recipient, { network, mintRecipient: fw, destinationCaller: fw, hasTrustline: false }),
          fwd,
        );
        expect(result.refusals.map((r) => r.code)).toEqual(['HOOK_RECIPIENT_IS_USDC']);
      }
    }
  });
});

describe('a testnet receiver on mainnet', () => {
  const onMainnet = (receiver: string): RefusalCode[] => {
    const to = StrKey.decodeContract(receiver);
    return codes(goodOwn({ network: 'mainnet', mintRecipient: to, destinationCaller: to }), {
      kind: 'inflowtrace',
      receiver,
    });
  };

  it('lists every receiver of the record', () => {
    const found = new Set<string>();
    JSON.parse(readFileSync(new URL('../../data/deployments.json', import.meta.url), 'utf8'), (key, value: unknown) => {
      if (key === 'receiver') found.add((value as { id: string }).id);
      return value;
    });
    expect([...TESTNET_RECEIVERS].sort()).toEqual([...found].sort());
  });

  it('is refused on mainnet as the hook recipient of the forwarder route', () => {
    const [recipient = ''] = TESTNET_RECEIVERS;
    const to = forwarder('mainnet');
    const plan = good({
      network: 'mainnet',
      mintRecipient: to,
      destinationCaller: to,
      hookData: buildHookData({ recipient }),
    });
    expect(codes(plan)).toEqual(['RECEIVER_IS_TESTNET']);
  });

  it('is refused on mainnet and passes on testnet, and another receiver is left alone', () => {
    for (const receiver of TESTNET_RECEIVERS) expect(onMainnet(receiver)).toEqual(['RECEIVER_IS_TESTNET']);
    const [first = ''] = TESTNET_RECEIVERS;
    const to = StrKey.decodeContract(first);
    const testnet = goodOwn({ mintRecipient: to, destinationCaller: to });
    expect(codes(testnet, { kind: 'inflowtrace', receiver: first })).toEqual([]);
    expect(onMainnet(RECEIVER)).toEqual([]);
  });
});

describe('inputs of the wrong type from a caller without TypeScript', () => {
  const hex = `0x${'ab'.repeat(32)}`;

  it.each([
    ['network', 'public', /plan\.network must be 'testnet' or 'mainnet'/],
    ['network', undefined, /plan\.network must be/],
    ['mintRecipient', hex, /plan\.mintRecipient must be a Uint8Array/],
    ['destinationCaller', undefined, /plan\.destinationCaller must be a Uint8Array/],
    ['hookData', '0x000000000000002b', /plan\.hookData must be a Uint8Array/],
    ['amount', 25, /plan\.amount must be a string/],
    ['maxFee', 0, /plan\.maxFee must be a string/],
    ['sourceDomain', '6', /plan\.sourceDomain must be a whole number/],
    ['issuedCustomerIds', ['7', '43'], /plan\.issuedCustomerIds must be a list of bigint/],
    ['hasTrustline', 'false', /plan\.hasTrustline must be true or false/],
  ])('names the plan field %s given %j', (field, value, message) => {
    const plan = { ...good(), [field]: value } as BurnPlan;
    expect(() => checkBurn(plan, fwd)).toThrow(TypeError);
    expect(() => checkBurn(plan, fwd)).toThrow(message);
  });

  it.each([
    [{ kind: 'Forwarder' }, /route\.kind must be/],
    [{ kind: 'inflowtrace' }, /route\.receiver must be a contract address/],
    [{ kind: 'inflowtrace', receiver: RECEIVER.toLowerCase() }, /route\.receiver must be a contract address/],
    [{ kind: 'inflowtrace', receiver: G }, /route\.receiver must be a contract address/],
  ])('names the route field of %j', (route, message) => {
    expect(() => checkBurn(goodOwn(), route as Route)).toThrow(message);
  });
});
