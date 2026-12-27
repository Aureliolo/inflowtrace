import { Networks, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk/base';
import { describe, expect, it } from 'vitest';
import { runMemos } from './cli.ts';
import { horizon, NETWORKS, type Network, type Payment } from './horizon.ts';
import { checkSendBack as exported } from './index.ts';
import {
  BALANCE,
  CLAIM_TX,
  DEPOSIT,
  fakeWorld,
  HASH,
  HASH_BASE64,
  OTHER,
  POOL,
  address,
  record,
  SENDER,
  type Claimed,
  type Open,
  type Sent,
  type World,
} from './send-back.fake.ts';
import { checkSendBack, refundXdr } from './send-back.ts';

const DEFAULT: Network = NETWORKS.public;
const MUXED = 'MA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAAAAAAAAAPCICBKU';

async function check(changes: Partial<World> = {}, network: Network = DEFAULT, hash = HASH) {
  const fake = fakeWorld(changes);
  const result = await checkSendBack(horizon(network, fake.io), fake.io, network, POOL, hash);
  return { ...fake, result };
}

const back = (sent: Sent = {}): Sent => ({ from: POOL, to: SENDER, day: 21, tx: 'back', ...sent });
const listing = (tags: string[] = [], name = 'Binance') => ({ status: 200, body: { name, tags } });

const deposit: Payment = {
  token: 1n,
  time: '2026-12-20T10:00:00Z',
  sender: SENDER,
  amount: 50_000_000n,
  asset: 'XLM',
  memo: null,
  hash: HASH,
};

describe('checking a refund', () => {
  it('passes a clean sender', async () => {
    const { result } = await check();
    expect(result).toMatchObject({ ok: true, deposit: { sender: SENDER, amount: 50_000_000n, hash: HASH } });
  });

  it.each(['XLM', 'USDC'] as const)('builds an unsigned %s refund of the deposit and nothing else', (asset) => {
    const xdr = refundXdr({ ...deposit, asset }, POOL, '100', NETWORKS.testnet, new Date('2026-12-22T15:00:00Z'));
    const tx = TransactionBuilder.fromXdr(xdr, Networks.TESTNET) as Transaction;
    const [payment] = tx.operations;
    expect(tx.operations).toHaveLength(1);
    expect(payment).toMatchObject({ type: 'payment', destination: SENDER, amount: '5.0000000' });
    expect(payment?.type === 'payment' && payment.asset.getCode()).toBe(asset);
    expect(tx.source).toBe(POOL);
    expect(tx.sequence).toBe('101');
    expect(tx.fee).toBe('10000');
    expect(tx.memo.type).toBe('return');
    expect(Buffer.from(tx.memo.value as Uint8Array).toString('hex')).toBe(HASH);
    expect(tx.timeBounds).toEqual({ minTime: '0', maxTime: String(Date.parse('2026-12-22T16:00:00Z') / 1000) });
    expect(tx.signatures).toHaveLength(0);
  });

  it('cannot type a mainnet refund', () => {
    const mainnet = (): string =>
      // @ts-expect-error mainnet has no passphrase
      refundXdr(deposit, POOL, '100', NETWORKS.public, new Date());
    expect(mainnet).toBeTypeOf('function');
  });

  const two = (from: string): Sent[] => ['a', 'b'].map((memo) => ({ from, to: OTHER, memo, day: 10 }));
  const spread = Array.from({ length: 21 }, (_, i) => ({ to: address(10 + i), day: 10 }));

  it.each<[string, Partial<World>, string, string]>([
    [
      'no such deposit',
      { sent: [] },
      'not-found',
      `Horizon shows no deposit of 1 unit or more without a memo to this account in transaction ${HASH}.`,
    ],
    [
      'already sent back',
      { sent: [DEPOSIT, back({ memoType: 'return', memo: HASH_BASE64 })] },
      'already',
      'Sent back 5.00 XLM on 2026-12-21 10:00 UTC in transaction back.',
    ],
    [
      'sent back in the other asset',
      { sent: [DEPOSIT, back({ asset: 'USDC', memoType: 'return', memo: HASH_BASE64 })] },
      'already',
      'Sent back 5.00 USDC on 2026-12-21 10:00 UTC in transaction back.',
    ],
    [
      'sent back in part',
      { sent: [DEPOSIT, back({ amount: '2.0000000', memoType: 'return', memo: HASH_BASE64 })] },
      'already',
      'Sent back 2.00 XLM on 2026-12-21 10:00 UTC in transaction back. Only 2.00 of 5.00 XLM came back.',
    ],
    [
      'a sender with its own muxed addresses',
      { sent: [DEPOSIT, { to: OTHER, muxed: MUXED, day: 10 }] },
      'shared',
      'The sender uses muxed addresses, so it may pay for several customers.',
    ],
    [
      'several payments',
      { sent: [DEPOSIT, DEPOSIT] },
      'several',
      'This transaction holds several payments to this account. Handle it by hand.',
    ],
    [
      'a muxed sender',
      { sent: [{ ...DEPOSIT, muxed: MUXED }] },
      'muxed',
      `The sender paid from ${MUXED}, one customer of a shared account.`,
    ],
    ['a closed sender', { accounts: { [POOL]: record() } }, 'closed', "The sender's account no longer exists."],
    [
      'a listed exchange with no memo flag',
      { directory: listing() },
      'listed',
      'StellarExpert lists the sender as Binance. Its customers may share that account.',
    ],
    [
      'a listed exchange that needs a memo',
      { directory: listing(['exchange', 'memo-required']) },
      'listed',
      'StellarExpert lists the sender as Binance. Its customers may share that account. It needs a memo, and we do not know which one.',
    ],
    [
      'a memo flag',
      { accounts: { [SENDER]: record([], { 'config.memo_required': 'MQ==' }) } },
      'flag',
      "The sender's account needs a memo, and we do not know which one.",
    ],
    [
      'two memos at one address',
      { sent: [DEPOSIT, ...two(SENDER)] },
      'shared',
      'The sender used 2 memos at one address, so it may pay for several customers.',
    ],
    [
      'two memos at this account, one older than the last 200 payments',
      {
        sent: [
          { memo: 'a', day: 10 },
          ...Array.from({ length: 199 }, () => ({ to: OTHER, day: 11 })),
          DEPOSIT,
          { memo: 'b', day: 22 },
        ],
      },
      'shared',
      'The sender used 2 memos at one address, so it may pay for several customers.',
    ],
    [
      'two memos received',
      { sent: [DEPOSIT, ...two(OTHER).map((sent) => ({ ...sent, to: SENDER }))] },
      'shared',
      'The sender receives payments with 2 different memos, so customers may share it.',
    ],
    [
      'many addresses paid',
      { sent: [DEPOSIT, ...spread] },
      'shared',
      'The sender paid 22 addresses in its last 200 payments, so customers may share it.',
    ],
    [
      'no USDC line',
      { sent: [{ ...DEPOSIT, asset: 'USDC' }] },
      'trustline',
      'The sender cannot receive 5.00 USDC now.',
    ],
    [
      'a payment back with no return memo',
      { sent: [DEPOSIT, back({ amount: '4.9000000' })] },
      'maybe',
      'This account paid the sender 4.90 XLM on 2026-12-21 10:00 UTC, after the deposit. That may be the refund. Check transaction back.',
    ],
    [
      'a history that stops short',
      { sent: [DEPOSIT, ...Array.from({ length: 200 }, () => ({ to: OTHER, day: 22 }))] },
      'busy',
      "The sender's recent payments do not include this deposit, so an earlier refund could be missed. Trying again will not help. Check by hand.",
    ],
    [
      'a refund from another account (c30f10c6)',
      {
        sent: [{ ...DEPOSIT, amount: '15712.6866561' }, back({ from: OTHER, amount: '15712.6826561', tx: 'aa29' })],
      },
      'maybe',
      `Another account, ${OTHER}, paid the sender 15712.6826561 XLM on 2026-12-21 10:00 UTC, after the deposit. That may be the refund. Check transaction aa29.`,
    ],
    [
      'another account naming this deposit in its return memo',
      { sent: [DEPOSIT, back({ from: OTHER, amount: '3.0000000', memoType: 'return', memo: HASH_BASE64 })] },
      'maybe',
      `Another account, ${OTHER}, paid the sender 3.00 XLM on 2026-12-21 10:00 UTC, after the deposit. That may be the refund. Check transaction back.`,
    ],
    [
      'the closest of two later payments (e85e8816)',
      {
        sent: [
          { ...DEPOSIT, amount: '998.9001166' },
          back({ amount: '998.8001166', tx: 'caad' }),
          back({ amount: '299.9994100', day: 22 }),
        ],
      },
      'maybe',
      'This account paid the sender 998.8001166 XLM on 2026-12-21 10:00 UTC, after the deposit. That may be the refund. Check transaction caad. 1 other later payment may be it too.',
    ],
    [
      'a contract transfer (869281a9)',
      { sent: [{ tx: HASH, type: 'invoke_host_function', amount: '87.5000000', asset: 'USDC' }] },
      'not-found',
      'This money came by a contract call, which this check does not cover.',
    ],
    [
      'an account merge',
      { sent: [{ tx: HASH, type: 'account_merge' }] },
      'not-found',
      'This money came by an account merge, which this check does not cover.',
    ],
    [
      'a sender marked malicious',
      { directory: listing(['malicious']) },
      'malicious',
      'StellarExpert marks the sender as malicious.',
    ],
    [
      'a sender marked unsafe',
      { directory: listing(['unsafe']) },
      'malicious',
      'StellarExpert marks the sender as malicious.',
    ],
    [
      'a sender under the domain of this account',
      {
        directory: { status: 200, body: { name: 'Withdrawals', domain: 'bitpanda.com' } },
        pooledListing: { status: 200, body: { name: 'Deposits', domain: 'bitpanda.com' } },
      },
      'own',
      'StellarExpert lists the sender and this account under bitpanda.com. This may be your own transfer.',
    ],
  ])('refuses %s', async (_, changes, code, text) => {
    const { result } = await check(changes);
    expect(result).toMatchObject({ ok: false, code, text });
  });

  it.each(['malicious', 'own'])('offers no question for %s', async (kind) => {
    const domain = { status: 200, body: { name: 'A', domain: 'a.com', tags: kind === 'own' ? [] : [kind] } };
    const { result } = await check({ directory: domain, ...(kind === 'own' && { pooledListing: domain }) });
    expect(result).toMatchObject({ ok: false, code: kind, ask: false });
    const muxed = await check({
      directory: domain,
      sent: [{ ...DEPOSIT, muxed: MUXED }],
      ...(kind === 'own' && { pooledListing: domain }),
    });
    expect(muxed.result).toMatchObject({ ok: false, code: 'muxed', ask: false });
  });

  it.each<[string, Partial<World>]>([
    ['listed', { directory: listing() }],
    ['flagged', { accounts: { [SENDER]: record([], { 'config.memo_required': 'MQ==' }) } }],
    ['closed', { accounts: { [POOL]: record() } }],
    ['shared', { sent: [DEPOSIT, ...two(SENDER), back({ amount: '4.0000000' })] }],
    ['without a trustline', { sent: [{ ...DEPOSIT, asset: 'USDC' }, back({ asset: 'USDC', from: OTHER })] }],
  ])('says money went back before it says the sender is %s', async (_, changes) => {
    const { result } = await check({ sent: [DEPOSIT, back()], ...changes });
    expect(result).toMatchObject({ ok: false, code: 'maybe', ask: false });
  });

  it('keeps the question for a listed sender when another account paid it', async () => {
    const { result } = await check({ sent: [DEPOSIT, back({ from: OTHER })], directory: listing() });
    expect(result).toMatchObject({ ok: false, code: 'maybe', ask: true });
  });

  it('asks about a listed sender when the later payment from this account is another amount', async () => {
    const { result } = await check({ sent: [DEPOSIT, back({ amount: '1.0000000' })], directory: listing() });
    expect(result).toMatchObject({ ok: false, code: 'listed' });
  });

  it.each<[string, Sent]>([
    ['more than the deposit', back({ from: OTHER, amount: '5.0000001' })],
    ['more than 1 unit less', back({ from: OTHER, amount: '3.9999999' })],
    ['in the other asset', back({ from: OTHER, asset: 'USDC' })],
    ['before the deposit', back({ from: OTHER, day: 19 })],
    [
      'for another transaction',
      back({ from: OTHER, memoType: 'return', memo: Buffer.alloc(32, 7).toString('base64') }),
    ],
  ])('passes when another account paid %s', async (_, sent) => {
    const { result } = await check({ sent: [DEPOSIT, sent] });
    expect(result.ok).toBe(true);
  });

  it('names a memo the sender used only after the deposit (f24ef447)', async () => {
    const paid = (day: number, amount: string): Sent => ({ amount, asset: 'USDC', memo: '402487233', day });
    const line = {
      asset_code: 'USDC',
      asset_issuer: DEFAULT.usdcIssuer,
      balance: '0',
      limit: '100',
      buying_liabilities: '0',
      is_authorized: true,
    };
    const changes = {
      sent: [{ ...DEPOSIT, asset: 'USDC' as const }, paid(21, '5.0000000'), paid(22, '20.0000000')],
      accounts: { [POOL]: record(), [SENDER]: record([line]) },
    };
    const { out } = await runMemos([POOL, '--send-back', HASH], fakeWorld(changes).io);
    expect(out).toContain(
      'The sender used a memo after this deposit\nThe sender used memo "402487233" after this deposit, maybe for a new order. Crediting that customer may be the better step. Ask first.',
    );
    expect(out).not.toContain('No sign against a refund');
  });

  it('puts the advice to credit a likely owner before the limits', async () => {
    const before = [10, 12, 14, 18].map((day) => ({ memo: '7', day }));
    const { out } = await runMemos([POOL, '--send-back', HASH], fakeWorld({ sent: [DEPOSIT, ...before] }).io);
    expect(out).toContain(
      'No sign against a refund\nThe sender used memo "7" before. Crediting that customer may be the better step. Ask first.',
    );
  });

  it.each<[string, Sent[]]>([
    [
      'a memo before',
      [
        { memo: '7', day: 10 },
        { memo: '7', day: 21 },
      ],
    ],
    ['one memo after, at another address', [{ memo: '8', day: 22, to: OTHER }]],
  ])('adds no later memo after %s', async (_, sent) => {
    const { result } = await check({ sent: [DEPOSIT, ...sent] });
    expect(result).not.toHaveProperty('after');
  });

  it.each<[string, Sent]>([
    ['names another deposit', back({ memoType: 'return', memo: Buffer.alloc(32, 7).toString('base64') })],
    ['came before the deposit', back({ day: 19 })],
    ['was in the other asset', back({ asset: 'USDC' })],
  ])('passes when a payment back %s', async (_, sent) => {
    const { result } = await check({ sent: [DEPOSIT, sent] });
    expect(result.ok).toBe(true);
  });

  it('refuses when the list of the sender does not hold the deposit', async () => {
    const { io } = fakeWorld();
    const fetch: typeof io.fetch = (url, init) =>
      url.includes(`/accounts/${SENDER}/payments`)
        ? Promise.resolve(Response.json({ _embedded: { records: [] } }))
        : io.fetch(url, init);
    const short = { ...io, fetch };
    const result = await checkSendBack(horizon(DEFAULT, short), short, DEFAULT, POOL, HASH);
    expect(result).toMatchObject({ ok: false, code: 'busy' });
  });

  it('passes a deposit that shares its transaction with a payment elsewhere', async () => {
    const { result } = await check({ sent: [{ to: OTHER, tx: HASH }, DEPOSIT] });
    expect(result.ok).toBe(true);
  });

  it('is unfinished when the directory answers 200 with nothing', async () => {
    const { result } = await check({ directory: { status: 200, body: null } });
    expect(result).toMatchObject({ ok: false, code: 'unread' });
  });

  it('ignores dust when it looks for a shared sender', async () => {
    const dust = Array.from({ length: 10 }, (_, i) => ({ to: OTHER, amount: '0.0000001', memo: String(i), day: 10 }));
    const { result } = await check({ sent: [DEPOSIT, ...dust] });
    expect(result.ok).toBe(true);
  });

  it.each([
    ['/accounts/', 500, 'Horizon'],
    ['/transactions/', 500, 'Horizon'],
    ['stellar.expert', 500, 'StellarExpert'],
    ['stellar.expert', 0, 'StellarExpert'],
  ])('is unfinished when %s answers %i', async (part, status, service) => {
    const { result } = await check({ failing: { part, status } });
    expect(result).toMatchObject({
      ok: false,
      code: 'unread',
      text: `${service} gave no answer, so the check is not finished.`,
    });
  });

  it('reads the sequence before the payments of the sender, and asks no directory on testnet', async () => {
    const { urls, result } = await check({}, NETWORKS.testnet);
    const at = (part: string): number => urls.findIndex((url) => url.includes(part));
    expect(result).toMatchObject({ ok: true, sequence: '100' });
    expect(at(`/accounts/${POOL}`)).toBeGreaterThanOrEqual(0);
    expect(at(`/accounts/${POOL}`)).toBeLessThan(at(`/accounts/${SENDER}/payments`));
    expect(at('stellar.expert')).toBe(-1);
  });
});

describe('open offers', () => {
  const text =
    'An offer of 5.00 XLM to the sender, made on 2026-12-21 10:00 UTC, is open and not accepted yet. ' +
    `It is balance ${BALANCE}.`;

  it.each([NETWORKS.public, NETWORKS.testnet])('stop a refund on $url', async (network) => {
    const { result } = await check({ offers: [{}] }, network);
    expect(result).toMatchObject({
      ok: false,
      code: 'offered',
      text,
      link: `claimable-balance/${BALANCE}`,
      ask: false,
    });
  });

  it('come after a refund already sent', async () => {
    const sent = [DEPOSIT, back({ memoType: 'return', memo: HASH_BASE64 })];
    const { result } = await check({ sent, offers: [{}] });
    expect(result).toMatchObject({ code: 'already' });
  });

  it.each<[string, Open]>([
    ['made before the deposit', { day: 19 }],
    ['in another asset', { asset: 'USDC' }],
    ['from another account', { from: OTHER }],
    ['to another account', { to: OTHER }],
  ])('pass when %s', async (_name, offer) => {
    const { result } = await check({ offers: [offer] });
    expect(result.ok).toBe(true);
  });

  it.each([0, 404, 500])('are unread when Horizon answers %s', async (status) => {
    const { result } = await check({ failing: { part: '/claimable_balances', status } });
    expect(result).toMatchObject({ ok: false, code: 'unread' });
  });
});

describe('accepted offers', () => {
  const returned: Claimed = { memo: HASH_BASE64 };
  const lookedUp = (urls: string[]): boolean => urls.some((url) => url.includes('/claimable_balances/0'));

  it.each([NETWORKS.public, NETWORKS.testnet])('stop a second refund on $url', async (network) => {
    const { result } = await check({ claimed: [returned] }, network);
    expect(result).toMatchObject({
      ok: false,
      code: 'already',
      text: `The sender accepted an offer of 5.00 XLM on 2026-12-21 11:00 UTC, so it was sent back. Check transaction ${CLAIM_TX}.`,
      link: `tx/${CLAIM_TX}`,
      ask: false,
    });
  });

  it('are found after an offer that was taken back', async () => {
    const { result } = await check({ claimed: [{ ...returned, by: 'business' }, returned] });
    expect(result).toMatchObject({ code: 'already', link: 'tx/claim1' });
  });

  it('may be the refund when they name no deposit', async () => {
    const { result } = await check({ claimed: [{}] });
    expect(result).toMatchObject({
      ok: false,
      code: 'maybe',
      text: `The sender accepted an offer of 5.00 XLM from this account on 2026-12-21 11:00 UTC, after the deposit. That may be the refund. Check transaction ${CLAIM_TX}.`,
      ask: false,
    });
  });

  it.each<[string, Claimed]>([
    ['the business took it back', { ...returned, by: 'business' }],
    ['it names another deposit', { memo: Buffer.alloc(32, 7).toString('base64') }],
    ['it is another asset with no return memo', { asset: 'USDC' }],
    ['another account made it', { ...returned, from: OTHER }],
    ['it is a token that is neither XLM nor USDC', { ...returned, asset: 'JUNK' }],
  ])('pass when %s', async (_name, claimed) => {
    const { result } = await check({ claimed: [claimed] });
    expect(result.ok).toBe(true);
  });

  it('pass when the offer was made before the deposit and accepted after', async () => {
    const { result } = await check({ claimed: [{ ...returned, made: 19 }, { by: 'business' }] });
    expect(result.ok).toBe(true);
  });

  it('name the asset that came back, also when it is not the one deposited', async () => {
    const { result } = await check({ claimed: [{ ...returned, asset: 'USDC' }] });
    expect(result).toMatchObject({
      code: 'already',
      text: `The sender accepted an offer of 5.00 USDC on 2026-12-21 11:00 UTC, so it was sent back. Check transaction ${CLAIM_TX}.`,
    });
  });

  it('say how much came back when it is not all of it', async () => {
    const { result } = await check({ claimed: [{ ...returned, amount: '2.0000000' }] });
    expect(result).toMatchObject({
      code: 'already',
      text: `The sender accepted an offer of 2.00 XLM on 2026-12-21 11:00 UTC, so it was sent back. Check transaction ${CLAIM_TX}. Only 2.00 of 5.00 XLM came back.`,
    });
  });

  it.each<[string, Partial<World>]>([
    ['already', { claimed: [{ ...returned, asset: 'USDC' }] }],
    ['maybe', { claimed: [{ asset: 'USDC' }] }],
    ['offered', { offers: [{ asset: 'USDC' }] }],
  ])('answer %s for a USDC deposit', async (code, changes) => {
    const { result } = await check({ sent: [{ ...DEPOSIT, asset: 'USDC' }], ...changes });
    expect(result).toMatchObject({ ok: false, code });
  });

  it('are not looked up without both an offer and its acceptance', async () => {
    const { urls } = await check({ claimed: [{ ...returned, by: 'business' }] });
    expect(urls.some((url) => url.includes(`/accounts/${SENDER}/operations`))).toBe(true);
    expect(lookedUp(urls)).toBe(false);
  });

  it.each(
    [`${SENDER}/operations`, '/claimable_balances/0'].flatMap((part) =>
      [0, 404, 500].map((status) => [part, status] as const),
    ),
  )('are unread when %s answers %s', async (part, status) => {
    const { result } = await check({ claimed: [returned], failing: { part, status } });
    expect(result).toMatchObject({ ok: false, code: 'unread' });
  });
});

describe('memos --send-back', () => {
  const run = (extra: string[] = [], changes: Partial<World> = {}) =>
    runMemos([POOL, '--send-back', HASH, ...extra], fakeWorld(changes).io);

  it('prints the four fields and no transaction on mainnet', async () => {
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out).toContain(`No sign against a refund\nThe sender's account exists`);
    expect(out).toContain(`Pay to: ${SENDER}\nAsset: XLM\nAmount: 5.00\nReturn memo: ${HASH}\nEnter these`);
    expect(out).not.toContain('Unsigned transaction');
    expect(out).not.toContain('AAAA');
    expect(out).toContain('apart from any payment whose return memo names another transaction.');
    expect(out).toContain('no account has paid it the same amount or up to 1 XLM less');
    expect(out).toContain(
      "This check sees an open offer from this account in the same asset, unless another account pays its reserve. It sees an accepted one only where the sender's last 200 operations show both the offer and its acceptance. It does not see offers from other accounts, or refunds to other accounts.",
    );
  });

  it('keeps an earlier memo on its own line', async () => {
    const forged = { memo: '1\nAmount: 5000.00', day: 10 };
    const { out } = await run([], { sent: [DEPOSIT, forged] });
    expect(out).not.toContain('\nAmount: 5000.00');
  });

  it('suggests crediting on four earlier memos, not on one', async () => {
    const paid = (times: number) => ({
      sent: [DEPOSIT, ...Array.from({ length: times }, () => ({ memo: '7', day: 10 }))],
    });
    expect((await run([], paid(1))).out).not.toContain('Crediting');
    expect((await run(['--json'], paid(1))).out).not.toContain('Crediting');
    expect((await run([], paid(4))).out).toContain('The sender used memo "7" before. Crediting');
  });

  it('names no earlier memo under the bar without the account history', async () => {
    const changes = { sent: [DEPOSIT, { memo: '7', day: 10 }] };
    const json = await run(['--json'], changes);
    expect(json.out).not.toContain('Crediting');
    const { fetch } = fakeWorld(changes).io;
    const result = await exported({ account: POOL, hash: HASH }, { fetch, sleep: () => Promise.resolve() });
    expect(result).toMatchObject({ ok: true, owner: { answer: 'unnamed' } });
    expect(result).not.toHaveProperty('owner.owner');
  });

  it('ends at the unsigned transaction on testnet', async () => {
    const { code, out } = await run(['--testnet']);
    expect(code).toBe(0);
    expect(out).toContain('Unsigned transaction:\nAAAA');
    expect(out).toContain('Valid until 2026-12-22 16:00 UTC.');
  });

  it('refuses with a question and exit 1', async () => {
    const { code, out } = await run([], { directory: listing() });
    expect(code).toBe(1);
    expect(out).toContain('Do not refund yet\nStellarExpert lists the sender as Binance.');
    expect(out).toContain(
      `Question:\nOn 2026-12-20 10:00 UTC we received 5.00 XLM with no memo from your account ${SENDER}, transaction ${HASH}.`,
    );
  });

  it('prints a refusal as JSON with its code and the amount as text', async () => {
    const { code, out } = await run(['--json'], { directory: listing() });
    expect(code).toBe(1);
    expect(JSON.parse(out)).toEqual({
      ok: false,
      code: 'listed',
      text: 'StellarExpert lists the sender as Binance. Its customers may share that account.',
      ask: true,
      deposit: { time: '2026-12-20T10:00:00Z', amount: '5.00', asset: 'XLM', sender: SENDER, transaction: HASH },
    });
  });

  it('prints a pass as JSON with the code pass', async () => {
    const { code, out } = await run(['--json']);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ ok: true, code: 'pass', ask: false, deposit: { amount: '5.00' } });
  });

  it.each<[string, Partial<World>]>([
    ['unread', { failing: { part: '/transactions/', status: 500 } }],
    ['not-found', { sent: [] }],
  ])('prints %s as JSON with no deposit', async (code, changes) => {
    expect(JSON.parse((await run(['--json'], changes)).out)).toMatchObject({ ok: false, code, deposit: null });
  });

  it.each([
    [[POOL, OTHER, '--send-back', HASH]],
    [[POOL, '--send-back', HASH, '--from', '2026-12-01']],
    [[POOL, '--send-back', 'abc']],
  ])('is a usage error for %j', async (args) => {
    const { code } = await runMemos(args, fakeWorld().io);
    expect(code).toBe(2);
  });
});
