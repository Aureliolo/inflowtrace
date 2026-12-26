import { StrKey } from '@stellar/stellar-sdk/base';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FORWARDERS } from '../guard/check.ts';
import { muxedContractAddress } from '../strkey.ts';
import { runMemos } from './cli.ts';
import type { AccountRecord, GetFetch, Listing } from './horizon.ts';
import { address, answer, fakeWorld } from './send-back.fake.ts';
import { checkWithdrawal, type Withdrawal } from './withdrawal.ts';

interface Recorded {
  address: string;
  account: AccountRecord;
  listing: Listing;
}

const { kraken, binance, kucoin, scam } = JSON.parse(
  readFileSync(new URL('../../test/fixtures/withdrawal/mainnet.json', import.meta.url), 'utf8'),
) as Record<'kraken' | 'binance' | 'kucoin' | 'scam', Recorded>;

const muxed = (of: string): string =>
  StrKey.encodeMed25519PublicKey(Buffer.concat([StrKey.decodeEd25519PublicKey(of), Buffer.alloc(8, 1)]));

interface World {
  account?: AccountRecord | undefined;
  listing?: Listing | undefined;
  failing?: 'horizon' | 'directory';
}

function net({ account, listing, failing }: World) {
  const urls: string[] = [];
  const fetch: GetFetch = (url) => {
    urls.push(url);
    const service = url.includes('stellar.expert') ? 'directory' : 'horizon';
    if (failing === service) return answer({}, 503);
    const body = service === 'directory' ? listing : account;
    return body ? answer(body) : answer({}, 404);
  };
  return { urls, options: { fetch, sleep: () => Promise.resolve() } };
}

async function check(world: Recorded, asked: Partial<Withdrawal> = {}, changes: World = {}) {
  const { options } = net({ account: world.account, listing: world.listing, ...changes });
  const { ok, refusals, warnings } = await checkWithdrawal({ address: world.address, ...asked }, options);
  return { ok, refusals: refusals.map((r) => r.code), warnings: warnings.map((w) => w.code) };
}

const line = (changes: object): AccountRecord => ({
  ...binance.account,
  balances: binance.account.balances.map((b) => (b.asset_code === 'USDC' ? { ...b, ...changes } : b)),
});

const pass = { ok: true, refusals: [], warnings: [] };

describe('checking a withdrawal', () => {
  it('refuses an address the directory tags memo-required when no memo is given', async () => {
    expect(await check(kraken)).toEqual({ ok: false, refusals: ['MEMO_REQUIRED'], warnings: [] });
    expect(await check(kraken, { memo: '' })).toMatchObject({ refusals: ['MEMO_REQUIRED'] });
  });

  it('passes it with a memo or a muxed address', async () => {
    expect(await check(kraken, { memo: '123456' })).toEqual(pass);
  });

  it('warns that a memo-required exchange may not support an M address', async () => {
    const warned = { ok: true, refusals: [], warnings: ['MUXED_ADDRESS_MAY_BE_UNSUPPORTED'] };
    expect(await check(kraken, { address: muxed(kraken.address) })).toEqual(warned);
  });
  it('refuses an account that sets config.memo_required and has no USDC trustline', async () => {
    expect(await check(kucoin, {}, { listing: undefined })).toMatchObject({
      refusals: ['TRUSTLINE_MISSING', 'MEMO_REQUIRED'],
    });
    expect(await check(kucoin, { asset: 'XLM', memo: '7' })).toEqual(pass);
  });

  it.each(['exchange', 'custodian', 'anchor', 'wallet'])(
    'refuses an address listed as %s without a memo, with no memo-required tag',
    async (tag) => {
      const listing = { name: 'Binance', tags: [tag] };
      expect(await check(binance, {}, { listing })).toMatchObject({ ok: false, refusals: ['POOLED_WITHOUT_MEMO'] });
      expect(await check(binance, { memo: '7' }, { listing })).toEqual(pass);
      expect(await check(binance, { address: muxed(binance.address) }, { listing })).toEqual({
        ok: true,
        refusals: [],
        warnings: ['MUXED_ADDRESS_MAY_BE_UNSUPPORTED'],
      });
    },
  );

  it('passes an address the directory does not list', async () => {
    expect(await check(binance, {}, { listing: undefined })).toEqual(pass);
  });

  it('refuses an address listed as malicious or unsafe, whatever the memo', async () => {
    const refused = { ok: false, refusals: ['LISTED_AS_UNSAFE'] };
    expect(await check(scam, { asset: 'XLM' })).toMatchObject(refused);
    expect(await check(scam, { asset: 'XLM', memo: '7' })).toMatchObject(refused);
    expect(await check(scam, { asset: 'XLM', address: muxed(scam.address) })).toMatchObject(refused);
    const listing = { name: 'Cryptomover', tags: ['unsafe'] };
    expect(await check(binance, { memo: '7' }, { listing })).toMatchObject(refused);
  });

  it.each([null, ' ', '\n', '\u{200B}', '\0'])('reads a memo of %j as no memo', async (memo) => {
    const asked = { memo } as unknown as Partial<Withdrawal>;
    expect(await check(kraken, asked)).toMatchObject({ ok: false, refusals: ['MEMO_REQUIRED'] });
  });

  it('refuses a trustline with no room, with or without an amount', async () => {
    const full = { account: line({ limit: '100.0000000', balance: '100.0000000' }) };
    expect(await check(binance, { memo: '1' }, full)).toMatchObject({ refusals: ['TRUSTLINE_LIMIT_TOO_LOW'] });
  });

  it.each([FORWARDERS.mainnet, muxedContractAddress(FORWARDERS.mainnet, 43n)])(
    'says only a token contract transfer reaches %s',
    async (to) => {
      const { refusals } = await checkWithdrawal({ address: to }, net({}).options);
      expect(refusals[0]?.text).toContain('Only a token contract transfer can, and this check does not cover');
    },
  );

  it('refuses a memo beside a muxed address', async () => {
    expect(await check(kraken, { address: muxed(kraken.address), memo: '7' })).toMatchObject({
      refusals: ['MEMO_WITH_MUXED_ADDRESS'],
    });
  });

  it.each<[string, Partial<Withdrawal>, boolean]>([
    ['28 bytes of text', { memo: 'é'.repeat(14) }, true],
    ['text with a line break at the end', { memo: '123456\n' }, false],
    ['29 bytes of text', { memo: `${'é'.repeat(14)}a` }, false],
    ['the largest id', { memo: '18446744073709551615', memoType: 'id' }, true],
    ['an id over u64', { memo: '18446744073709551616', memoType: 'id' }, false],
    ['an id that is not a number', { memo: '12a', memoType: 'id' }, false],
  ])('judges a memo of %s', async (_, asked, ok) => {
    expect(await check(kraken, asked)).toMatchObject({ ok, refusals: ok ? [] : ['BAD_MEMO'] });
  });

  it('refuses a missing account', async () => {
    const { options } = net({});
    const { refusals } = await checkWithdrawal({ address: address(9), asset: 'XLM' }, options);
    expect(refusals.map((r) => r.code)).toEqual(['ACCOUNT_MISSING']);
  });

  it('refuses an unauthorised or full trustline', async () => {
    expect(await check(binance, {}, { account: line({ is_authorized: false }) })).toMatchObject({
      refusals: ['TRUSTLINE_NOT_AUTHORIZED'],
    });
    const nearlyFull = { account: line({ limit: '100.0000000', balance: '90.0000000' }) };
    expect(await check(binance, { amount: '10', memo: '1' }, nearlyFull)).toEqual(pass);
    expect(await check(binance, { amount: '10.0000001', memo: '1' }, nearlyFull)).toMatchObject({
      refusals: ['TRUSTLINE_LIMIT_TOO_LOW'],
    });
  });

  it.each([
    ['a C address', FORWARDERS.mainnet, 'CONTRACT_ADDRESS'],
    ['a W address', muxedContractAddress(FORWARDERS.mainnet, 43n), 'CONTRACT_ADDRESS'],
    ['a typo', `${kraken.address.slice(0, -1)}A`, 'BAD_ADDRESS'],
  ])('refuses %s without a read', async (_, to, code) => {
    const { urls, options } = net({});
    const { ok, refusals } = await checkWithdrawal({ address: to }, options);
    expect({ ok, codes: refusals.map((r) => r.code) }).toEqual({ ok: false, codes: [code] });
    expect(urls).toEqual([]);
  });

  it.each(['horizon', 'directory'] as const)('throws when %s cannot be read', async (failing) => {
    await expect(check(binance, {}, { failing })).rejects.toThrow();
  });

  it('reads testnet by option and asks no directory there', async () => {
    const { urls, options } = net({ account: binance.account });
    await checkWithdrawal({ address: binance.address, asset: 'XLM' }, { ...options, network: 'testnet' });
    expect(urls).toEqual([`https://horizon-testnet.stellar.org/accounts/${binance.address}`]);
  });

  it.each([
    { amount: '1,5' },
    { amount: '1.00000001' },
    { amount: '0' },
    { amount: '0.0000000' },
    { asset: 'EURC' },
    { memo: 7 },
    { memo: 'abc', memoType: 'hash' },
    { memo: '12a', memoType: 'ID' },
  ])('throws for %j', async (asked) => {
    await expect(check(binance, asked as unknown as Partial<Withdrawal>)).rejects.toThrow(TypeError);
  });
});

describe('a withdrawal with inputs of the wrong type', () => {
  it.each([
    [{ amount: 25 }, {}, /amount must be a string/],
    [{ address: undefined }, {}, /address must be a string/],
    [{}, { network: 'public' }, /network must be testnet or mainnet/],
  ])('names what is wrong in %j %j and reads nothing', async (asked, options, message) => {
    const { urls, options: io } = net({});
    const withdrawal = { address: binance.address, ...asked } as unknown as Withdrawal;
    await expect(checkWithdrawal(withdrawal, { ...io, ...(options as object) })).rejects.toThrow(message);
    expect(urls).toEqual([]);
  });
});

describe('memos --before-sending', () => {
  const run = (to: Recorded, extra: string[] = [], changes: World = {}) => {
    const { options } = net({ account: to.account, listing: to.listing, ...changes });
    return runMemos(['--before-sending', to.address, ...extra], { ...fakeWorld().io, ...options });
  };

  it('prints a warning in place of a plain clear', async () => {
    const { options } = net({ account: kraken.account, listing: kraken.listing });
    const args = ['--before-sending', muxed(kraken.address)];
    const { code, out } = await runMemos(args, { ...fakeWorld().io, ...options });
    expect(code).toBe(0);
    expect(out).toMatch(/^Not refused, but check this first\.\n- warning MUXED_ADDRESS_MAY_BE_UNSUPPORTED: /);
  });

  it('exits 0 when clear and 1 when refused, with the codes', async () => {
    expect(await run(kraken, ['--memo', '7', '--amount', '25'])).toEqual({
      code: 0,
      out: 'Clear on these checks only. The account exists and its USDC trustline can take the payment. Whether the memo or the number in the address is the right one was not checked. StellarExpert does not mark it unsafe. It does not list every exchange.',
    });
    const refused = await run(kraken);
    expect(refused.code).toBe(1);
    expect(refused.out).toMatch(/^Refused: do not send this payment\.\n- MEMO_REQUIRED: StellarExpert lists/);
    expect(await run(binance, ['--memo', ' '])).toMatchObject({ code: 1 });
    expect((await run(binance)).out).toContain('\n- POOLED_WITHOUT_MEMO: ');
  });

  it('prints the result as JSON', async () => {
    const { out } = await run(kucoin, ['--asset', 'XLM', '--json']);
    expect(JSON.parse(out)).toMatchObject({ ok: false, refusals: [{ code: 'MEMO_REQUIRED' }], warnings: [] });
  });

  it('says so in its own words when a read fails', async () => {
    const { code, out } = await run(binance, [], { failing: 'directory' });
    expect(code).toBe(2);
    expect(out).toBe('The lookup failed and nothing was confirmed: StellarExpert did not answer.');
  });

  it.each([
    [['--before-sending']],
    [['--before-sending', address(1), address(2)]],
    [['--before-sending', address(1), '--from', '2026-12-01']],
    [['--before-sending', address(1), '--asset', 'EURC']],
    [['--before-sending', address(1), '--amount', '-1']],
    [[address(1), '--memo', '7']],
  ])('is a usage error for %j', async (args) => {
    const { code, out } = await runMemos(args, fakeWorld().io);
    expect(code).toBe(2);
    expect(out).toContain('Usage: inflowtrace memos');
  });
});
