import { describe, expect, it, vi } from 'vitest';
import { run } from '../cli.ts';
import { runMemos } from './cli.ts';
import { horizon, NETWORKS, type GetFetch } from './horizon.ts';
import { historiesBySender, ownerOfDeposit } from './rows.ts';
import { OWN_KEYS } from '../recovery/own-keys.ts';
import { address, answer, paymentsPage } from './send-back.fake.ts';
import { short } from '../recovery/format.ts';

const DESK = address(1);
const [ALICE, BOB, CAROL, DAVE, ERIN] = [2, 3, 4, 5, 6].map(address) as [string, string, string, string, string];
const ISSUER = NETWORKS.public.usdcIssuer;

interface Sent {
  from?: string;
  to?: string;
  amount?: string;
  day?: number;
  memo?: string | undefined;
  memoType?: string;
  muxed?: boolean;
  type?: string;
  failed?: boolean;
  asset?: string;
  issuer?: string;
  at?: string;
  tx?: string;
}

const opened = (account: string): Sent => ({ type: 'create_account', from: ERIN, to: account, day: 1 });

function operation(sent: Sent, index: number) {
  const { from = ALICE, to = DESK, amount = '5.0000000', day = 20, memo, asset, issuer = ISSUER } = sent;
  return {
    paging_token: String((BigInt(day) << 32n) + BigInt(index)),
    type: sent.type ?? 'payment',
    transaction_successful: sent.failed !== true,
    created_at: `2026-12-${String(day).padStart(2, '0')}T${sent.at ?? '10:00:00'}Z`,
    transaction_hash: sent.tx ?? `tx${String(index)}`,
    from,
    to,
    ...(sent.muxed && { to_muxed: 'M' }),
    ...(sent.type === 'create_account' && { account: to }),
    amount,
    ...(asset === undefined
      ? { asset_type: 'native' }
      : { asset_type: 'credit', asset_code: asset, asset_issuer: issuer }),
    transaction: {
      memo_type: sent.memoType ?? (memo === undefined ? 'none' : 'text'),
      ...(memo !== undefined && { memo }),
    },
  };
}

function ledger(sent: Sent[], refusals: number[] = [], keptFrom = '2025-11-17T12:57:43Z') {
  const ops = sent.map(operation);
  const urls: string[] = [];
  const closed = (sequence: number) => ({
    sequence,
    closed_at: `2026-12-${String(sequence).padStart(2, '0')}T12:00:00Z`,
  });
  const fetch: GetFetch = (url) => {
    urls.push(url);
    const refused = refusals.shift();
    if (refused !== undefined) return answer({}, refused);
    const { pathname, searchParams } = new URL(url);
    const [, root, id] = pathname.split('/');
    if (searchParams.get('order') === 'asc') return answer({ _embedded: { records: [{ closed_at: keptFrom }] } });
    if (root === 'ledgers')
      return answer(id === undefined ? { _embedded: { records: [closed(23)] } } : closed(Number(id)));
    return answer({ _embedded: { records: paymentsPage(ops, id, searchParams) } });
  };
  const io = {
    fetch,
    say: vi.fn(),
    now: () => new Date('2026-12-22T15:00:00Z'),
    sleep: vi.fn(() => Promise.resolve()),
  };
  return { io, urls };
}

const listed = async (sent: Sent[]) => {
  const { out } = await runMemos([DESK, '--json'], ledger(sent).io);
  return (JSON.parse(out) as { deposits: { transaction: string; answer: string; owner?: string; memos: number }[] })
    .deposits;
};

const earlier = (from: string, memos: string[], day = 10): Sent[] => memos.map((memo) => ({ from, memo, day }));

const noise = (count: number, from = ALICE): Sent[] =>
  Array.from({ length: count }, () => ({ from, to: BOB, day: 15 }));

const answering = (io: ReturnType<typeof ledger>['io'], part: string, status: number): typeof io => ({
  ...io,
  fetch: (url, init) =>
    url.includes(part) ? Promise.resolve({ ok: false, status, json: () => Promise.resolve({}) }) : io.fetch(url, init),
});

describe('what the sender history can carry', () => {
  const old = earlier(ALICE, ['a', 'a', 'a', 'a']);

  it('reads five pages of the sender back', async () => {
    const [found] = await listed([opened(ALICE), ...old, ...noise(995), {}]);
    expect(found).toMatchObject({ answer: 'likely', owner: 'a', earlier: 4 });
    expect(found).not.toHaveProperty('historyCutOffAt');
  });

  it('never says likely when the history of a sender of over 1,000 payments was cut off', async () => {
    const sent = [...old, ...noise(1001), ...earlier(ALICE, ['b', 'b', 'b', 'b'], 17), {}];
    const [found] = await listed(sent);
    expect(found).toMatchObject({ answer: 'possible', owner: 'b', historyCutOffAt: '2026-12-15T10:00:00Z' });
    const { out } = await runMemos([DESK], ledger(sent).io);
    expect(out).toContain(
      `possible owner: 4 earlier deposits with a memo from this sender, all with memo "b". The sender's history was cut off: its payments were read back to 2026-12-15T10:00:00Z only. A person confirms.`,
    );
  });

  it('says how far back it read for an unknown sender', async () => {
    const { out } = await runMemos([DESK], ledger([...old, ...noise(1001), {}]).io);
    expect(out).toContain(
      `unknown sender: No earlier deposit with a memo from this sender was seen. The sender's history was cut off: its payments were read back to 2026-12-15T10:00:00Z only.`,
    );
  });

  it("joins the account's own window with a cut history", async () => {
    const [found] = await listed([{ memo: 'x', day: 17 }, ...noise(1001), { memo: 'y', day: 17 }, {}]);
    expect(found).toMatchObject({ answer: 'shared', earlier: 2, memos: 2 });
  });

  it('takes a sender history Horizon no longer has as cut off', async () => {
    const { io } = ledger([...earlier(ALICE, ['a', 'a', 'a', 'a'], 17), {}]);
    const { code, out } = await runMemos([DESK, '--json'], answering(io, `/accounts/${ALICE}/`, 410));
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({
      deposits: [{ answer: 'possible', owner: 'a', historyCutOffAt: '2026-12-16T00:00:00Z' }],
    });
  });

  it('takes pages that run out before the account was opened as cut off', async () => {
    const [found] = await listed([...old, {}]);
    expect(found).toMatchObject({ answer: 'possible', owner: 'a', historyCutOffAt: '2026-12-10T10:00:00Z' });
  });

  it('takes an account it opened for another as no start of its own history', async () => {
    const [found] = await listed([{ type: 'create_account', from: ALICE, to: BOB, day: 1 }, ...old, {}]);
    expect(found).toMatchObject({ answer: 'possible', historyCutOffAt: '2026-12-01T10:00:00Z' });
  });

  it("leaves the account's payments to itself out of the list and the history", async () => {
    const found = await listed([opened(DESK), ...earlier(BOB, ['b', 'b', 'b', 'b'], 17), { from: DESK }]);
    expect(found).toEqual([]);
  });

  it('counts no memoed payment to itself', async () => {
    const { out } = await runMemos(
      [DESK, '--check-from', '2026-12-20', '--json'],
      ledger([{ from: DESK, memo: 'a' }]).io,
    );
    expect(JSON.parse(out)).toMatchObject({ total: { checked: 0 } });
  });

  it("keeps other senders' memos out of a sender's history", async () => {
    const [found] = await listed([...earlier(BOB, ['b', 'b', 'b', 'b'], 17), {}]);
    expect(found).toMatchObject({ answer: 'unknown', earlier: 0, memos: 0 });
  });

  it('counts transactions, not the payments in them', async () => {
    const [found] = await listed([...[1, 2, 3, 4].map(() => ({ memo: 'a', day: 17, tx: 'one' })), {}]);
    expect(found).toMatchObject({ answer: 'possible', earlier: 1 });
  });

  it('answers for a sender that is one of our own keys', async () => {
    const own = OWN_KEYS.find((key) => key.startsWith('G'));
    if (own === undefined) throw new Error('no Stellar own key');
    const [found] = await listed([opened(own), ...earlier(own, ['a', 'a', 'a', 'a'], 17), { from: own }]);
    expect(found).toMatchObject({ answer: 'likely', owner: 'a' });
  });

  it('prints a memo with control and direction characters escaped', async () => {
    const memo = 'a\u{9b}\u{202e}1';
    const backslash = String.fromCharCode(92);
    const sent = [{ memo, day: 17 }, {}];
    for (const flags of [[], ['--json']]) {
      const { out } = await runMemos([DESK, ...flags], ledger(sent).io);
      expect(out).toContain(`a${backslash}u009b${backslash}u202e1`);
      expect(out).not.toMatch(/[\u{9b}\u{202e}]/u);
    }
    expect(await listed(sent)).toMatchObject([{ owner: memo }]);
  });

  it('does not retry a request Horizon rejects', async () => {
    const { io, urls } = ledger([], [400]);
    const { code, out } = await runMemos([DESK], io);
    expect({ code, requests: urls.length }).toEqual({ code: 1, requests: 1 });
    expect(out).toContain('Horizon answered 400');
  });

  it('prints a failed read as JSON when --json asks for it', async () => {
    const { code, out } = await runMemos([DESK, '--json'], ledger([], [400]).io);
    expect(code).toBe(1);
    expect((JSON.parse(out) as { error: string }).error).toContain('Horizon answered 400');
  });

  it('reads from the newest payment when --to is past the newest ledger', async () => {
    const { io, urls } = ledger([{ day: 25 }]);
    const { out } = await runMemos([DESK, '--from', '2026-12-20', '--to', '2026-12-30'], io);
    expect(out).toContain('1 deposit with no memo');
    expect(urls.filter((url) => url.includes('cursor=') && url.includes(`/accounts/${DESK}/`))).toEqual([]);
  });
});

describe('memos lists deposits whose memo does not fit', () => {
  const sent: Sent[] = [
    opened(ALICE),
    { memo: '399245431', amount: '0.3000000', asset: 'USDC', day: 10 },
    ...Array.from({ length: 500 }, (_, i) => ({ from: BOB, memo: String(100_000_000 + (i % 50)), day: 19 })),
    { memo: '3992454321', amount: '20.1372045', asset: 'USDC' },
  ];

  it('names a possible owner from a payment under 1 unit', async () => {
    const { code, out } = await runMemos([DESK], ledger(sent).io);
    expect(code).toBe(0);
    expect(out).toContain('memo that does not fit: "3992454321" has 10 digits, almost every number here has 9');
    expect(out).toContain(
      "possible owner: this sender's only 9 digit number before was 399245431, one typo away. A person confirms.",
    );
    expect(out).toContain('1 deposit with a memo that does not fit from 2026-12-16 up to 2026-12-23.');
  });

  it('adds oddMemos to the JSON beside deposits', async () => {
    const { out } = await runMemos([DESK, '--json'], ledger(sent).io);
    expect(JSON.parse(out)).toMatchObject({
      deposits: [],
      oddMemos: [
        {
          account: DESK,
          amount: '20.1372045',
          asset: 'USDC',
          sender: ALICE,
          memo: '3992454321',
          digits: 10,
          usualDigits: 9,
          possibleOwner: '399245431',
          oneTypo: true,
          transaction: 'tx502',
        },
      ],
    });
  });

  it('asks the sender of a word memo it cannot name, and counts no small payment as a missing memo', async () => {
    const words = [...sent.slice(2, -1), { from: CAROL, memo: 'kraken' }, { from: CAROL, amount: '0.3000000' }];
    const { out } = await runMemos([DESK], ledger(words).io);
    expect(out).toContain('memo that does not fit: "kraken" is not a number\n  no owner named: ask the sender');
    expect(out).toContain('0 deposits with no memo');
  });
});

describe('memos lists deposits with no memo', () => {
  it('gives each of the four answers', async () => {
    const sent: Sent[] = [
      opened(ALICE),
      ...earlier(ALICE, ['a', 'a', 'a', 'a']),
      ...earlier(BOB, ['b', 'b', 'b']),
      ...earlier(CAROL, ['c', 'd']),
      { from: ALICE },
      { from: BOB },
      { from: CAROL },
      { from: DAVE },
    ];
    expect((await listed(sent)).map(({ answer, owner, memos }) => ({ answer, owner, memos }))).toEqual([
      { answer: 'likely', owner: 'a', memos: 1 },
      { answer: 'possible', owner: 'b', memos: 1 },
      { answer: 'shared', owner: undefined, memos: 2 },
      { answer: 'unknown', owner: undefined, memos: 0 },
    ]);
  });

  it('says it in words with the totals', async () => {
    const { code, out } = await runMemos(
      [DESK],
      ledger([
        opened(BOB),
        ...earlier(BOB, ['77']),
        { from: BOB, amount: '12.5000000', asset: 'USDC' },
        { from: CAROL },
      ]).io,
    );
    expect(code).toBe(0);
    expect(out).toContain(`12.50 USDC  from ${BOB.slice(0, 10)}`);
    expect(out).toContain(
      'possible owner: 1 earlier deposit with a memo from this sender, with memo "77". A person confirms.',
    );
    expect(out).toContain('unknown sender: No earlier deposit with a memo from this sender was seen.');
    expect(out).toContain('transaction tx2');
    expect(out).toContain('2 deposits with no memo from 2026-12-16 up to 2026-12-23: likely owner 0, possible owner 1');
  });

  it('counts only deposits of at least 1 that name nobody', async () => {
    const found = await listed([
      { from: ALICE, amount: '0.9999999' },
      { from: ALICE, muxed: true },
      { from: ALICE, memo: 'aGk=', memoType: 'hash' },
      { from: ALICE, memo: 'aGk=', memoType: 'return' },
      { from: ALICE, asset: 'USDC', issuer: address(9) },
      { from: ALICE, failed: true },
      { from: ALICE, type: 'create_account' },
      { from: DESK, to: BOB },
      { from: ALICE, amount: '1.0000000', type: 'path_payment_strict_receive' },
      { from: BOB, asset: 'USDC', type: 'path_payment_strict_send' },
    ]);
    expect(found.map((d) => d.transaction)).toEqual(['tx8', 'tx9']);
  });

  it('takes id and text memos as history and never a small or muxed payment', async () => {
    const [found] = await listed([
      { memo: '5', memoType: 'id', day: 10 },
      { memo: '5', day: 11 },
      { memo: 'x', amount: '0.5000000', day: 11 },
      { memo: 'y', muxed: true, day: 11 },
      { memo: 'z', to: BOB, day: 11 },
      {},
    ]);
    expect(found).toMatchObject({ answer: 'possible', owner: '5', earlier: 2 });
  });

  it('uses only the payments the sender made before the deposit', async () => {
    const [found] = await listed([{ day: 20 }, { memo: 'later', day: 21 }]);
    expect(found).toMatchObject({ answer: 'unknown' });
  });

  it('warns that a period under seven days can name a wrong owner', async () => {
    const run = async (...dates: string[]) => (await runMemos([DESK, ...dates], ledger([{ day: 20 }]).io)).out;
    const warning = 'This period is under seven days';
    expect(await run('--from', '2026-12-20', '--to', '2026-12-21')).toContain(warning);
    expect(await run('--from', '2026-12-20', '--to', '2026-12-21', '--check-from', '2026-12-20')).toContain(warning);
    expect(await run('--from', '2026-12-16', '--to', '2026-12-23')).not.toContain(warning);
    expect(await run()).not.toContain(warning);
  });

  it('pages back to --from and stops there', async () => {
    const { io, urls } = ledger([
      { day: 1, from: BOB },
      ...Array.from({ length: 201 }, () => ({ from: ALICE, day: 20 })),
    ]);
    const { out } = await runMemos([DESK, '--from', '2026-12-20', '--to', '2026-12-21', '--json'], io);
    expect((JSON.parse(out) as { deposits: unknown[] }).deposits).toHaveLength(201);
    expect(urls).toContain(
      `https://horizon.stellar.org/accounts/${DESK}/payments?order=desc&limit=200&join=transactions&cursor=${String(21n << 32n)}`,
    );
  });

  it('lists nothing at or after --to when --to is past the newest ledger', async () => {
    const { io } = ledger([{ day: 29 }, { day: 30, at: '00:00:00' }]);
    const { out } = await runMemos([DESK, '--from', '2026-12-20', '--to', '2026-12-30', '--json'], io);
    expect((JSON.parse(out) as { deposits: { transaction: string }[] }).deposits).toMatchObject([
      { transaction: 'tx0' },
    ]);
  });

  it('shows progress on a long read but keeps the JSON clean', async () => {
    const sent = Array.from({ length: 1001 }, () => ({ memo: 'a' }));
    const words = ledger(sent).io;
    await runMemos([DESK], words);
    expect(words.say).toHaveBeenCalledWith(`Read 5 pages of ${DESK}, back to 2026-12-20T10:00:00Z.`);
    const json = ledger(sent).io;
    await runMemos([DESK, '--json'], json);
    expect(json.say).not.toHaveBeenCalled();
  });

  it('retries a 429 and a 503, one request a second', async () => {
    const { io, urls } = ledger([], [429, 503]);
    expect((await runMemos([DESK], io)).code).toBe(0);
    expect(urls.slice(0, 3)).toEqual(Array(3).fill('https://horizon.stellar.org/ledgers?order=asc&limit=1'));
    expect(io.sleep.mock.calls.slice(0, 4)).toEqual([[5000], [1000], [15_000], [1000]]);
  });

  it('gives up after a few tries with a clear message', async () => {
    const { io, urls } = ledger([], [429, 429, 429, 429]);
    expect(await runMemos([DESK], io)).toEqual({
      code: 1,
      out: 'Horizon gave no answer after 4 tries, it answered 429. Try again later.',
    });
    expect(urls).toHaveLength(4);
  });

  it('reads testnet with its own USDC issuer', async () => {
    const { io, urls } = ledger([{ asset: 'USDC', issuer: NETWORKS.testnet.usdcIssuer }, { asset: 'USDC' }]);
    const { out } = await runMemos([DESK, '--testnet'], io);
    expect(out).toContain('1 deposit with no memo');
    expect(urls.every((url) => url.startsWith('https://horizon-testnet.stellar.org/'))).toBe(true);
  });

  it.each([
    [[], 'Name at least one account.'],
    [['GNOPE'], 'GNOPE is not a Stellar G address.'],
    [[DESK, '--from', '2026-12-32'], '--from must be a date'],
    [[DESK, '--from', '2026-12-20', '--to', '2026-12-20'], '--from must be before --to.'],
    [[DESK, '--check-from', '2026-12-01'], '--check-from must lie between --from and --to.'],
  ])('refuses %j before any request', async (args, message) => {
    const { io, urls } = ledger([]);
    const result = await runMemos(args, io);
    expect(result.code).toBe(2);
    expect(result.out).toContain(message);
    expect(urls).toEqual([]);
  });

  it('is a command of the CLI', async () => {
    expect((await run(['memos', '--help'])).out).toContain('inflowtrace memos <G address>');
  });
});

describe('an account that gives every order a new memo', () => {
  const orders = (total: number, reused: number): Sent[] =>
    Array.from({ length: total - 1 }, (_, i) => ({
      from: BOB,
      memo: `order${String(i % (total - 1 - reused))}`,
      day: 17,
    }));

  it.each([
    [30, 0, 'unnamed'],
    [30, 2, 'unnamed'],
    [30, 3, 'possible'],
    [29, 0, 'possible'],
  ])('with %i earlier deposits, %i reusing a memo, answers %s', async (total, reused, answer) => {
    const sent = [...orders(total, reused), ...earlier(ALICE, ['a'], 17), {}];
    const [found] = await listed(sent);
    expect(found).toMatchObject({ answer, earlier: 1 });
    expect(found?.owner).toBe(answer === 'possible' ? 'a' : undefined);
    const { out } = await runMemos(
      [DESK, '--check-from', '2026-12-20', '--json'],
      ledger([...orders(total, reused), ...earlier(ALICE, ['a'], 17), { from: ALICE, memo: 'a' }]).io,
    );
    expect(JSON.parse(out)).toMatchObject({
      total: { unknown: 0, unnamed: answer === 'unnamed' ? 1 : 0, possible: { right: answer === 'unnamed' ? 0 : 1 } },
    });
  });

  it('says why it names nobody', async () => {
    const { out } = await runMemos([DESK], ledger([...orders(30, 0), ...earlier(ALICE, ['a'], 17), {}]).io);
    expect(out).toContain(
      'no owner named: This account gets a new memo for almost every deposit, so an earlier one names nobody.',
    );
    expect(out).toContain('unknown sender 0, no owner named 1.');
  });

  it('prints how many deposits it named no owner for', async () => {
    const sent = [...orders(30, 0), ...earlier(ALICE, ['a'], 17), { from: ALICE, memo: 'a' }];
    const { out } = await runMemos([DESK, '--check-from', '2026-12-20'], ledger(sent).io);
    expect(out).toContain('no owner named: 1\n');
  });

  it.each([
    [3, 'unnamed'],
    [4, 'possible'],
  ])('with %i earlier deposits from a sender whose history was cut off, answers %s', async (count, answer) => {
    const [found] = await listed([...orders(30, 0), ...earlier(ALICE, Array<string>(count).fill('a'), 17), {}]);
    expect(found).toMatchObject({ answer, earlier: count, historyCutOffAt: expect.any(String) as string });
    expect(found?.owner).toBe(answer === 'possible' ? 'a' : undefined);
  });

  it('keeps a likely owner', async () => {
    const [found] = await listed([opened(ALICE), ...orders(60, 0), ...earlier(ALICE, ['a', 'a', 'a', 'a'], 17), {}]);
    expect(found).toMatchObject({ answer: 'likely', owner: 'a' });
  });

  it('counts the whole period, so an early deposit is answered like a late one', async () => {
    const [found] = await listed([
      ...earlier(ALICE, ['a'], 17),
      { day: 18 },
      ...orders(30, 0).map((o) => ({ ...o, day: 19 })),
    ]);
    expect(found).toMatchObject({ answer: 'unnamed', earlier: 1 });
  });

  it('counts two payments of one transaction as one deposit', async () => {
    const pairs = orders(30, 0).flatMap((order, i) => [0, 1].map(() => ({ ...order, tx: `pair${String(i)}` })));
    const sent = [...pairs, ...earlier(ALICE, ['a'], 17)];
    const [found] = await listed([...sent, {}]);
    expect(found).toMatchObject({ answer: 'unnamed' });
    const { out } = await runMemos([DESK, '--check-from', '2026-12-20', '--json'], ledger([...sent, { memo: 'a' }]).io);
    expect(JSON.parse(out)).toMatchObject({ total: { unnamed: 1, possible: { right: 0 } } });
  });
});

describe('memos --check-from', () => {
  const check = async (sent: Sent[]) => {
    const { out } = await runMemos([DESK, '--check-from', '2026-12-20', '--json'], ledger(sent).io);
    return (JSON.parse(out) as { total: Record<string, unknown> }).total;
  };

  it('counts each answer against the hidden memo, beside the two simple rules', async () => {
    const sent: Sent[] = [
      ...earlier(ALICE, ['a', 'a', 'a', 'a'], 17),
      ...earlier(BOB, ['b'], 17),
      ...earlier(CAROL, ['c', 'd'], 17),
      { from: ALICE, memo: 'a' },
      { from: ALICE, memo: 'other', day: 21 },
      { from: BOB, memo: 'b' },
      { from: CAROL, memo: 'd' },
      { from: DAVE, memo: 'e' },
      { from: ERIN },
    ];
    expect(await check(sent)).toEqual({
      checked: 5,
      likely: { right: 1, wrong: 1 },
      possible: { right: 1, wrong: 0 },
      shared: 1,
      unknown: 1,
      unnamed: 0,
      lastMemo: { right: 3, wrong: 1, silent: 1 },
      refundEverything: { right: 0, wrong: 5 },
      likelySenders: [ALICE],
    });
  });

  it('never lets a deposit see itself or a later one of the same second', async () => {
    expect(await check([{ memo: 'a' }, { memo: 'a' }])).toMatchObject({
      checked: 2,
      unknown: 1,
      possible: { right: 1, wrong: 0 },
    });
  });

  it('checks a deposit made at the first second of --check-from', async () => {
    expect(await check([{ memo: 'a', at: '00:00:00' }])).toMatchObject({ checked: 1 });
  });

  it('never lets a deposit see its own transaction', async () => {
    const six = [1, 2, 3, 4, 5, 6].map(() => ({ memo: 'new', tx: 'one' }));
    expect(await check(six)).toMatchObject({
      checked: 6,
      unknown: 6,
      possible: { right: 0, wrong: 0 },
      lastMemo: { silent: 6 },
    });
  });

  it('prints each account and the total in words', async () => {
    const { out } = await runMemos([DESK, '--check-from', '2026-12-20'], ledger([{ memo: 'a' }]).io);
    expect(out).toContain(`${DESK}\n  deposits checked: 1`);
    expect(out).toContain('Total\n  deposits checked: 1');
    expect(out).toContain("the sender's last memo: 0 right, 0 wrong, 1 silent");
  });
});

describe('reading for a caller that draws as it goes', () => {
  const week = async (sent: Sent[]) => {
    const { io, urls } = ledger(sent);
    const read = await horizon(NETWORKS.public, io).deposits(DESK, DESK, { cursor: undefined });
    return { io, urls, payments: read?.payments ?? [] };
  };

  it('hands over each page as it is read, before the read ends', async () => {
    const { io, urls } = ledger(Array.from({ length: 201 }, (_, i) => ({ day: i === 0 ? 19 : 20 })));
    const pages: unknown[] = [];
    await horizon(NETWORKS.public, io).deposits(DESK, DESK, {
      cursor: undefined,
      onPage: (payments, oldestAt) =>
        pages.push({ requests: urls.length, count: payments.length, first: payments[0]?.hash, oldestAt }),
    });
    expect(pages).toEqual([
      { requests: 1, count: 200, first: 'tx1', oldestAt: '2026-12-20T10:00:00Z' },
      { requests: 2, count: 1, first: 'tx0', oldestAt: '2026-12-19T10:00:00Z' },
    ]);
  });

  it('keeps the pace and the waits it is given', async () => {
    const { io, urls } = ledger([], [429, 429]);
    const read = horizon(NETWORKS.public, io, { paceMs: 300, waitsMs: [2000] }).deposits(DESK, DESK, {
      cursor: undefined,
    });
    await expect(read).rejects.toThrow('after 2 tries');
    expect(urls).toHaveLength(2);
    expect(io.sleep.mock.calls).toEqual([[2000], [300]]);
  });

  it("counts a sender's memos in the week with no request", async () => {
    const { urls, payments } = await week([...earlier(ALICE, ['a', 'a', 'b']), ...earlier(BOB, ['c']), {}]);
    const senders = historiesBySender(payments);
    expect([ALICE, BOB, CAROL].map((sender) => senders.get(sender)?.memos.size)).toEqual([2, 1, undefined]);
    expect(urls).toHaveLength(1);
  });

  it("names the owner of one deposit from the sender's earlier payments only", async () => {
    const { io, payments } = await week([{ memo: 'a', day: 10 }, {}, { memo: 'b', day: 21 }]);
    const deposit = payments.find((payment) => payment.memo === null);
    if (deposit === undefined) throw new Error('no deposit without a memo');
    const found = await ownerOfDeposit(horizon(NETWORKS.public, io), DESK, '2026-12-16', payments, deposit);
    expect(found).toMatchObject({ answer: 'possible', owner: 'a', earlier: 1, memos: 1 });
  });
});

describe('what the list says it left out', () => {
  const contract = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
  const invoke = (changes: object[]) => ({ type: 'invoke_host_function', asset_balance_changes: changes });
  const withChanges = (changes: object[], sent: Sent[] = []) => {
    const { io, urls } = ledger(sent);
    const extra = {
      ...operation({ tx: 'byContract', day: 20 }, 999),
      from: undefined,
      to: undefined,
      amount: undefined,
      asset_type: undefined,
      ...invoke(changes),
    };
    const fetch: GetFetch = async (url, init) => {
      const response = await io.fetch(url, init);
      if (!url.includes(`/accounts/${DESK}/payments`)) return response;
      const body = (await response.json()) as { _embedded: { records: object[] } };
      return answer({ _embedded: { records: [extra, ...body._embedded.records] } });
    };
    return { io: { ...io, fetch }, urls };
  };

  it('names each arrival with no memo it did not check, when there are three or fewer', async () => {
    const sent = [
      { amount: '0.0010000', tx: 'tiny' },
      { asset: 'VELO', amount: '1233002.7726202', tx: 'velo' },
      { asset: 'EURC', memo: 'a' },
    ];
    const { out } = await runMemos([DESK], ledger(sent).io);
    expect(out).toContain(
      `Not checked: 1 deposit in another asset (1,233,002.7726202 VELO issued by ${short(ISSUER)} from ${short(ALICE)}, transaction velo), ` +
        `1 deposit under 1 XLM or USDC (0.001 XLM from ${short(ALICE)}, transaction tiny).`,
    );
  });

  it('counts contract transfers, hash and return memos, by asset above three', async () => {
    const change = { type: 'transfer', from: contract, to: DESK, amount: '2.0000000', asset_type: 'native' };
    const sent = [
      { asset: 'VELO', tx: 'a' },
      { asset: 'VELO', tx: 'b' },
      { asset: 'VELO', tx: 'c' },
      { memo: 'h', memoType: 'hash' },
      { memo: 'r', memoType: 'return', asset: 'VELO' },
    ];
    const { io } = withChanges([change, { ...change, to: BOB }, { ...change, from: DESK }], sent);
    const { out } = await runMemos([DESK], io);
    expect(out).toContain(
      `Not checked: 4 deposits in another asset or sent by a contract (3 VELO issued by ${short(ISSUER)}, 1 XLM), 2 deposits with a hash or return memo.`,
    );
    const json = JSON.parse((await runMemos([DESK, '--json'], io)).out) as { notChecked: { kind: string }[] };
    expect(json.notChecked.map(({ kind }) => kind).toSorted()).toEqual([
      'contract',
      'hashOrReturnMemo',
      'hashOrReturnMemo',
      'otherAsset',
      'otherAsset',
      'otherAsset',
    ]);
  });

  it('names three assets and counts the rest', async () => {
    const sent = ['VELO', 'VELO', 'AAA', 'BBB', 'CCC'].map((asset) => ({ asset }));
    const { out } = await runMemos([DESK], ledger(sent).io);
    expect(out).toContain(`1 BBB issued by ${short(ISSUER)} and 1 other asset).`);
  });

  it('says nothing when nothing was left out', async () => {
    const { out } = await runMemos([DESK], ledger([{}]).io);
    expect(out).not.toContain('Not checked');
  });
});

describe('a window Horizon no longer keeps', () => {
  const kept = '2026-12-10T12:57:43Z';
  const dates = (from: string, to: string) => [DESK, '--from', from, '--to', to];

  it('says from when payments are kept, and not that there is no account', async () => {
    const { code, out } = await runMemos(dates('2026-12-01', '2026-12-08'), ledger([], [], kept).io);
    expect({ code, out }).toEqual({
      code: 1,
      out: `Horizon keeps payments only from ${kept}, so this window cannot be read.`,
    });
    const gone = answering(ledger([], [], kept).io, `/accounts/${DESK}/`, 410);
    expect((await runMemos([DESK], gone)).out).toBe(
      `Horizon keeps payments only from ${kept}, so this window cannot be read.`,
    );
  });

  it('prints where a half covered window really starts', async () => {
    const run = (flags: string[]) =>
      runMemos([...dates('2026-12-01', '2026-12-20'), ...flags], ledger([], [], kept).io);
    const { out } = await run([]);
    expect(out).toContain(`Horizon keeps payments only from ${kept}, so nothing before it was read.`);
    expect(out).toContain(`0 deposits with no memo from ${kept} up to 2026-12-20`);
    expect(JSON.parse((await run(['--json'])).out)).toMatchObject({ from: '2026-12-01T00:00:00Z', readFrom: kept });
  });

  it('refuses a --check-from that leaves no history before it', async () => {
    const flags = [...dates('2026-12-01', '2026-12-20'), '--check-from', '2026-12-05'];
    const { code, out } = await runMemos(flags, ledger([], [], kept).io);
    expect({ code, out }).toEqual({
      code: 1,
      out: `--check-from must be after ${kept}, where the history Horizon keeps begins.`,
    });
  });

  it('refuses a --from after now', async () => {
    const { code, out } = await runMemos(dates('2027-01-01', '2027-01-08'), ledger([]).io);
    expect(code).toBe(2);
    expect(out).toContain('The period must not start after now.');
  });
});

describe('earlier deposits without a memo', () => {
  it('says they were there, beside the ones with a memo', async () => {
    const bare = [{ day: 9 }, { day: 9 }];
    const named = ledger([...earlier(ALICE, ['a', 'a', 'a', 'a'], 10), ...bare, {}]).io;
    const { out } = await runMemos([DESK, '--from', '2026-12-20'], named);
    expect(out).toContain('4 earlier deposits with a memo from this sender, all with memo "a", and 2 without one.');
    const unnamed = ledger([...bare, {}]).io;
    const json = JSON.parse((await runMemos([DESK, '--from', '2026-12-20', '--json'], unnamed)).out) as object;
    expect(json).toMatchObject({ deposits: [{ answer: 'unknown', earlier: 0, withoutMemo: 2 }] });
    expect((await runMemos([DESK, '--from', '2026-12-20'], unnamed)).out).toContain(
      'No earlier deposit with a memo from this sender was seen, only 2 without one.',
    );
  });

  it('counts them beside the memos of a shared sender', async () => {
    const sent = [{ day: 9 }, ...earlier(ALICE, ['a', 'b'], 10), {}];
    const { out } = await runMemos([DESK, '--from', '2026-12-20'], ledger(sent).io);
    expect(out).toContain('used 2 memos (1 more had none), so no owner is named.');
  });

  it('does not count a payment of the same transaction as earlier', async () => {
    const json = JSON.parse((await runMemos([DESK, '--json'], ledger([{ tx: 't' }, { tx: 't' }]).io)).out) as object;
    expect(json).toMatchObject({ deposits: [{ withoutMemo: 0 }, { withoutMemo: 0 }] });
  });
});
