import { StrKey } from '@stellar/stellar-sdk/base';
import { describe, expect, it, vi } from 'vitest';
import { NETWORKS, type HorizonIo } from '../memos/horizon.ts';
import { icon } from './icons.ts';
import { shortId } from './shared.ts';
import {
  bodyHtml,
  EXAMPLES,
  fieldErrorHtml,
  firstRow,
  memosShellHtml,
  panelHtml,
  refundSaid,
  readMemos,
  statusText,
  stripHtml,
  type MemoRead,
} from './memos-model.ts';

const address = (seed: number): string => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, seed));
const [DESK, ALICE, BOB, CAROL] = [1, 2, 3, 4].map(address) as [string, string, string, string];

interface Sent {
  from?: string;
  day?: number;
  memo?: string;
  opens?: boolean;
  amount?: string;
}

const records = (sent: Sent[]) =>
  sent.map(({ from = ALICE, day = 23, memo, opens = false, amount = '1000.5000000' }, i) => ({
    paging_token: String((BigInt(day) << 32n) + BigInt(i)),
    type: opens ? 'create_account' : 'payment',
    ...(opens && { account: DESK }),
    transaction_successful: true,
    created_at: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`,
    transaction_hash: `hash${String(i)}`,
    from,
    to: DESK,
    amount,
    asset_type: 'native',
    transaction: { memo_type: memo === undefined ? 'none' : 'text', ...(memo !== undefined && { memo }) },
  }));

const opening = (account: string) => ({
  paging_token: '1',
  type: 'create_account',
  transaction_successful: true,
  created_at: '2026-12-01T00:00:00Z',
  transaction_hash: 'open',
  account,
  transaction: { memo_type: 'none' },
});

function horizonOf(sent: Sent[], status: (url: URL, asked: number) => number = () => 200) {
  const ops = records(sent).reverse();
  const urls: string[] = [];
  const io: HorizonIo = {
    fetch: (href) => {
      urls.push(href);
      const url = new URL(href);
      const code = status(url, urls.length);
      if (code === 0) return Promise.reject(new TypeError('Failed to fetch'));
      const of = url.pathname.split('/')[2] ?? '';
      const before = url.searchParams.get('cursor');
      const found = [
        ...ops.filter((op) => op.from === of || op.to === of),
        ...(of === DESK ? [] : [opening(of)]),
      ].filter((op) => before === null || BigInt(op.paging_token) < BigInt(before));
      const page = found.slice(0, 200);
      return Promise.resolve({
        ok: code === 200,
        status: code,
        json: () => Promise.resolve({ _embedded: { records: page } }),
      });
    },
    now: () => new Date('2026-12-24T12:00:00Z'),
    sleep: () => Promise.resolve(),
    say: () => undefined,
  };
  return { io, urls };
}

async function read(sent: Sent[], status?: Parameters<typeof horizonOf>[1]) {
  const { io, urls } = horizonOf(sent, status);
  const seen: MemoRead[] = [];
  const last = await readMemos(
    DESK,
    io,
    () => true,
    (state) => seen.push(state),
  );
  return { last, urls, seen, body: bodyHtml(last), strip: stripHtml(last) };
}

const newestFirst = (state: MemoRead) =>
  state.deposits.filter((d) => d.memo === null).toSorted((a, b) => Number(b.token - a.token));
const panes = (state: MemoRead): string =>
  newestFirst(state)
    .map((d) => bodyHtml(state, { selected: d.token }))
    .join('');
const paneOfMemo = (state: MemoRead, memo: string): string =>
  bodyHtml(state, { selected: state.deposits.find((d) => d.memo === memo)?.token });
const past = (from: string, memos: string[]): Sent[] => memos.map((memo) => ({ from, memo, day: 19 }));
const text = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('the missing memos page', () => {
  it('leads with the count and both amounts, and names owners', async () => {
    const { strip, last } = await read([
      ...past(ALICE, ['a', 'a', 'a', 'a']),
      ...past(BOB, ['b']),
      ...past(CAROL, ['c', 'd']),
      {},
      { from: BOB },
      { from: CAROL },
      { from: address(9) },
    ]);
    expect(text(strip)).toContain(
      `No memo on ${shortId(DESK)}, last 7 days 4 Of 11 deposits. 4,002.00 XLM and 0.00 USDC.`,
    );
    expect(text(strip)).toContain(
      'Refund check Not checked 1 likely, 1 possible owners. 1 from a shared sender, 1 from an unknown sender.',
    );
    expect(panes(last)).toContain(`${icon('user')}Unknown sender`);
    const shown = text(panes(last));
    expect(shown).toContain('Memo "a". 4 earlier deposits with a memo from this sender, all with it.');
    expect(shown).not.toContain('were right');
    expect(shown).toContain('Memo "b", on 1 earlier deposit with a memo.');
    expect(shown).toContain('What to do Confirm before crediting.');
    expect(shown).toContain('This sender used 2 memos in the deposits read.');
    expect(shown).toContain('A shared sender is one account that pays for several customers.');
    expect(shown).toContain('What to do Ask before refunding.');
    expect(shown).toContain('No earlier deposit with a memo from this sender was seen.');
    expect(shown).toContain('What to do Ask the sender.');
    expect(text(strip)).toContain(
      'Tested on 10,148 deposits 657 of 665 likely owners right ' +
        'A separate test of owner naming, 20 to 22 December. Possible owners 422 of 518. ' +
        'One rule was added after seeing these results. Without it, possible owners were 422 of 570. How we tested',
    );
    expect(statusText(last)).toBe('Done. 11 deposits read, back to 17 Dec 2026, 12:00 UTC.');
  });

  it('counts the other senders when no owner is named', async () => {
    const { strip } = await read([...past(ALICE, ['a', 'b']), {}, {}, { from: BOB }]);
    expect(text(strip)).toContain('Refund check Not checked 2 from shared senders, 1 from an unknown sender.');
  });

  it('shows no zero count before the read ends', () => {
    const deposit = { token: 1n, time: '2026-12-23T10:00:00Z', sender: ALICE, amount: 10_000_000n, hash: 'h' };
    const strip = stripHtml({
      network: NETWORKS.public,
      phase: 'reading',
      now: Date.UTC(2026, 11, 24),
      deposits: [{ ...deposit, asset: 'XLM', memo: '7' }],
      owners: new Map(),
      capped: false,
    });
    expect(strip).toContain('class="skel"');
    expect(strip).not.toContain('0 <small>named');
    expect(strip).not.toContain('<div class="kpi-v">0</div>');
  });

  it('counts unknown senders when there is nothing else to show', async () => {
    const { strip } = await read([{ from: BOB }, { from: CAROL }]);
    expect(text(strip)).toContain('Refund check Not checked 2 from unknown senders.');
    expect(strip).not.toContain('0 named');
  });

  it('asks nothing about a sender that used two memos in the week', async () => {
    const { urls } = await read([...past(ALICE, ['a', 'b']), {}]);
    expect(urls).toHaveLength(2);
  });

  it('withdraws a name when a later deposit uses a second memo', async () => {
    const { last } = await read([{ memo: 'a', day: 18 }, { day: 20 }, { memo: 'b', day: 21 }]);
    expect(text(panes(last))).toContain('This sender used 2 memos in the deposits read.');
  });

  it('withdraws a name when a memo from before the week is contradicted later in it', async () => {
    const { body } = await read([{ memo: 'a', day: 10 }, { day: 20 }, { memo: 'b', day: 21 }]);
    expect(text(body)).toContain('Shared sender');
  });

  it('gives no name from a later deposit alone', async () => {
    const { body } = await read([{ day: 20 }, { memo: 'b', day: 21 }]);
    expect(text(body)).toContain('Unknown sender');
  });

  it('names nobody on one earlier memo where every order has a new one', async () => {
    const orders = past(
      BOB,
      Array.from({ length: 30 }, (_, i) => `order${String(i)}`),
    );
    const { body, strip } = await read([...orders, ...past(ALICE, ['a']), {}]);
    expect(text(body)).toContain('No owner named New memos each time . Ask the sender.');
    expect(text(strip)).toContain('Refund check Not checked 1 with no owner named.');
  });

  it('reads each deposit a few times to draw a large table, not once per row', () => {
    let reads = 0;
    const deposits = Array.from({ length: 200 }, (_, i) => ({
      token: BigInt(i),
      time: '2026-12-23T10:00:00Z',
      get sender() {
        reads += 1;
        return ALICE;
      },
      amount: 10_000_000n,
      asset: 'XLM' as const,
      memo: null,
      hash: `hash${String(i)}`,
    }));
    const owners = new Map(deposits.map(({ token }) => [token, { answer: 'unknown' as const, earlier: 0, memos: 0 }]));
    bodyHtml({
      phase: 'done',
      now: Date.parse('2026-12-24T12:00:00Z'),
      deposits,
      owners,
      capped: false,
      network: NETWORKS.public,
    });
    expect(reads).toBeLessThan(2000);
  });

  it('renders a hostile memo harmless', async () => {
    const { body } = await read([...past(ALICE, ['<img src=x>\u{202e}']), {}]);
    expect(body).not.toContain('<img');
    expect(body).not.toContain('\u{202e}');
    expect(body).toContain(`&lt;img src=x&gt;${String.fromCharCode(92)}u202e`);
  });

  it('runs the check with the memo hidden', async () => {
    const { body } = await read([...past(ALICE, ['a', 'a', 'a', 'a']), { memo: 'a' }, { memo: 'z', from: BOB }]);
    expect(text(body)).toContain('We hid the memo of 2 deposits from the last 3 days');
    expect(text(body)).toContain('Likely owner 1 0');
    expect(text(body)).toContain(
      "We hid the memo of this account's deposits that have one, last 3 days, and checked our guess: Likely owner 1 right, 0 wrong.",
    );
    expect(text(body)).not.toContain('Possible owner 0 right');
    expect(text(body)).toContain('We named nobody for the other 1.');
  });

  it('shows no check when it had no deposit to hide', async () => {
    const { body } = await read([{ memo: 'a', day: 19 }]);
    expect(body).not.toContain('memo hidden');
  });

  it('counts a deposit on an account of new memos among those it named nobody for', async () => {
    const orders = Array.from({ length: 30 }, (_, i) => `order${String(i)}`);
    const { body } = await read([...past(BOB, orders), ...past(ALICE, ['a']), { memo: 'a' }]);
    expect(text(body)).toContain('no owner was named. We hid');
    expect(text(body)).toContain('Deposits checked with no owner named: 1.');
  });

  it('refuses a bad address before any request', async () => {
    const { io, urls } = horizonOf([]);
    const last = await readMemos(
      'GNOPE',
      io,
      () => true,
      () => undefined,
    );
    expect(urls).toEqual([]);
    expect(fieldErrorHtml(last)).toContain('class="res bad" role="alert"');
    expect(fieldErrorHtml(last)).toContain('An account address has 56 characters, and this has 5.');
    expect(bodyHtml(last)).not.toContain('role="alert"');
    expect(statusText(last)).toBe('');
  });

  it.each([
    ['', 'Enter an account address.'],
    [StrKey.encodeContract(Buffer.alloc(32, 1)), 'That is a contract address, not an account address.'],
    ['hello', 'An account address starts with G.'],
    [`${DESK.slice(0, -1)}${DESK.endsWith('A') ? 'B' : 'A'}`, 'At least one character in this address is wrong.'],
  ])('says what is wrong with "%s"', async (account, fault) => {
    const last = await readMemos(
      account,
      horizonOf([]).io,
      () => true,
      () => undefined,
    );
    expect(text(fieldErrorHtml(last))).toContain(fault);
  });

  it('heads the lists one level under the title', async () => {
    const { body } = await read([{}]);
    expect(body).toContain('<h2 class="memo-group">Past case, paid to Binance</h2>');
    expect(body).not.toContain('<h3 class="memo-group">');
  });

  it('says so for an account that does not exist', async () => {
    const { body } = await read([], () => 404);
    expect(body).toContain('There is no account with this address on Stellar mainnet.');
  });

  it('shows no check for a week with no deposits', async () => {
    const { body, strip } = await read([]);
    expect(text(body)).toContain('No XLM or USDC deposits in the last 7 days.');
    expect(body).not.toContain('memo hidden');
    expect(strip).not.toContain('No memo');
    expect(strip).toContain('657 of 665');
  });

  it('keeps the check when every deposit has a memo', async () => {
    const { body } = await read([{ memo: 'a' }, { memo: 'a' }]);
    expect(text(body)).toContain('None. All 2 deposits in the last 7 days carry a memo.');
    expect(body).toContain('We hid the memo of');
  });

  it('lists memos that are not a number once the whole read is in', async () => {
    const sent = [...Array.from({ length: 200 }, (_, i) => ({ memo: String(i % 5) })), { memo: 'kraken' }];
    expect((await read(sent)).body).toContain('Memos that are not a number');
    const cut = await read(sent, (_, asked) => (asked <= 2 ? 200 : 500));
    expect(cut.body).not.toContain('Memos that are not a number');
  });

  const nine = Array.from({ length: 500 }, (_, i) => ({ from: BOB, memo: String(100_000_000 + (i % 50)) }));
  const typed = [{ memo: '399245431', amount: '0.3000000', day: 10 }, ...nine, { memo: '3992454321' }];

  it('reads the sender of a number with an unusual length, small payments included', async () => {
    const { last } = await read(typed);
    expect(paneOfMemo(last, '3992454321')).toContain(
      "This sender's only 9 digit number before was 399245431, one typo away.",
    );
  });

  it('shows no name once the sender requests are used up', async () => {
    const missing = Array.from({ length: 200 }, (_, i) => ({ from: address(10 + i) }));
    const { body, last } = await read([...typed, ...missing]);
    expect(paneOfMemo(last, '3992454321')).toContain('10 digits. Almost every number here has 9.');
    expect(body).not.toContain('only 9 digit number');
    expect(body).toContain('This read used all its sender requests. Some deposits are not checked.');
  });

  it('says so, with Retry, when the sender of a memo that does not fit could not be read', async () => {
    const { body } = await read(typed, (url) => (url.pathname.includes(ALICE) ? 500 : 200));
    expect(body).toContain('Could not check every sender.');
    expect(body).toContain('data-memo-retry');
  });

  it('says what a missing memo costs in one grey line', () => {
    expect(memosShellHtml()).toContain(
      '<p class="hint">A deposit with no memo does not say which customer it is for.</p>',
    );
    expect(memosShellHtml()).not.toContain('class="lead"');
  });

  it('warns when most deposits carry no memo', async () => {
    expect((await read([{}, {}, { memo: 'a' }])).body).toContain('may not be a pooled account');
    expect((await read([{}, { memo: 'a' }])).body).not.toContain('may not be a pooled account');
  });

  it.each([
    [429, "Stellar's server is busy."],
    [503, "Stellar's server is busy."],
    [0, "Could not reach Stellar's server."],
  ])('keeps the rows already read when a later page answers %i', async (code, message) => {
    const { body, strip, urls } = await read(
      Array.from({ length: 201 }, () => ({})),
      (_, asked) => (asked <= 2 ? 200 : code),
    );
    expect(urls).toHaveLength(4);
    expect(body).toContain(message);
    expect(body).toContain('data-memo-retry');
    expect(body).toContain('Incomplete');
    expect(body).toContain('Not checked');
    expect(body).not.toContain('memo hidden');
    expect(text(strip)).toContain('200 Of 200 deposits.');
  });

  it('marks only the row whose sender could not be looked up', async () => {
    const { body, strip } = await read([{ from: BOB }, { from: CAROL }], (url) =>
      url.pathname.includes(BOB) ? 500 : 200,
    );
    expect(body).toContain('Not checked');
    expect(body).toContain('Unknown sender');
    expect(text(strip)).toContain('1 not checked');
  });

  it('stops and offers a retry when Horizon limits the sender checks', async () => {
    const { body, urls, last } = await read(
      Array.from({ length: 100 }, (_, i) => ({ from: address(10 + i) })),
      (_, asked) => (asked <= 2 ? 200 : 429),
    );
    expect(body).toContain("Stellar's server is busy.");
    expect(body).toContain('data-memo-retry');
    expect(body).toContain('Not checked');
    expect(panes(last)).toContain('The sender is not checked.');
    expect(panes(last)).not.toContain('not checked yet');
    expect(statusText(last)).toBe('');
    expect(urls.length).toBeLessThan(10);
  });

  it('asks once about a sender whose whole history was read', async () => {
    const { urls, strip } = await read([...Array.from({ length: 30 }, () => ({})), ...past(ALICE, ['a'])]);
    expect(urls).toHaveLength(3);
    expect(text(strip)).toContain('30 possible');
  });

  it('draws a handful of times for 300 deposits from one sender', async () => {
    const { seen, strip } = await read([...Array.from({ length: 300 }, () => ({})), ...past(ALICE, ['a'])]);
    expect(seen.length).toBeLessThan(10);
    expect(text(strip)).toContain('300 possible');
  });

  it('counts only payments before a deposit when it reuses a sender', async () => {
    const { body } = await read([{ day: 20 }, { memo: 'a', day: 21 }, { day: 22 }]);
    expect(text(body)).toContain('Unknown sender');
    expect(text(body)).toContain('Possible owner');
  });

  it('stops asking about senders at the limit of one read, and says so', async () => {
    const { body, strip, urls } = await read(Array.from({ length: 250 }, (_, i) => ({ from: address((i % 250) + 5) })));
    expect(urls).toHaveLength(203);
    expect(body).toContain('This read used all its sender requests. Some deposits are not checked.');
    expect(text(strip)).toContain('50 not checked');
  });

  it('says how far a very busy account was read, and skips the check', async () => {
    const { body, strip, urls } = await read(Array.from({ length: 4200 }, () => ({ memo: 'a' })));
    expect(urls).toHaveLength(21);
    expect(body).toContain('Very busy account. Read back to 23 Dec 2026, 10:00 UTC only.');
    expect(body).toContain('Not enough history was read to run this check.');
    expect(strip).toContain(`No memo on ${shortId(DESK)}, since 23 Dec`);
  });

  it('takes an account opened this week as read in full, even on the last page', async () => {
    const sent: Sent[] = [{ opens: true }, ...Array.from({ length: 3899 }, () => ({ memo: 'a' }))];
    const { body, urls } = await read(sent);
    expect(urls).toHaveLength(21);
    expect(body).not.toContain('Very busy account');
  });

  it('reports progress while it reads and checks', async () => {
    const { seen } = await read([{ day: 19, from: BOB }]);
    expect(seen.map(statusText)).toEqual(
      expect.arrayContaining([
        'Reading the last 7 days.',
        'Reading the last 7 days. Back to 19 Dec 2026, 10:00 UTC.',
        'Checking deposit 1 of 1.',
      ]),
    );
  });

  it('stops a replaced run and shows nothing more from it', async () => {
    const { io, urls } = horizonOf(Array.from({ length: 201 }, () => ({})));
    let current = true;
    const show = vi.fn((state: MemoRead) => {
      if (state.deposits.length > 0) current = false;
    });
    await readMemos(DESK, io, () => current, show);
    expect(urls).toHaveLength(2);
    expect(show).toHaveBeenCalledTimes(2);
  });

  it('names the refund button and says whether its answer is open', async () => {
    const { last } = await read([{ from: BOB }]);
    const token = last.deposits[0]?.token ?? 0n;
    const closed = bodyHtml(last, { selected: token });
    expect(closed).toContain(
      `aria-label="Check before refunding 1,000.50 XLM from ${shortId(BOB)}" aria-expanded="false"`,
    );
    const open = bodyHtml(last, { selected: token, panel: { token, html: '<h3>answer</h3>' } });
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('<div class="memo-result"><h3>answer</h3></div>');
    expect(closed).toContain(`data-memo-row="${String(token)}" aria-current="true"`);
  });

  it('shows the list, not the past case, when the open deposit is gone', async () => {
    const { last } = await read([{ from: BOB }]);
    expect(bodyHtml(last, { selected: 7n, detail: true })).toContain('data-m="list"');
    expect(bodyHtml(last, { detail: true })).toContain('data-m="detail"');
  });

  it('selects the past case first, outside the figures, and keeps its section when another row is picked', async () => {
    const { last, body, strip } = await read([{ from: BOB }]);
    expect(body).toContain('data-memo-row="case" aria-current="true"');
    expect(body).toContain('<section class="det" aria-label="One digit too many">');
    expect(body).toContain('20.14 USDC, memo 3992454321, one digit too many. Possible owner 399245431.');
    expect(text(strip)).toContain('last 7 days 1 Of 1 deposit.');
    const picked = bodyHtml(last, { selected: last.deposits[0]?.token, detail: true });
    expect(picked).toContain('aria-label="One digit too many" hidden');
    expect(picked).toContain('data-m="detail"');
  });

  it('picks the first row that names an owner, else the first row', async () => {
    const named = await read([...past(ALICE, ['a']), {}, { from: BOB }]);
    expect(firstRow(named.last)).toBe(newestFirst(named.last)[1]?.token);
    const unnamed = await read([{}, { from: BOB }]);
    expect(firstRow(unnamed.last)).toBe(newestFirst(unnamed.last)[0]?.token);
    expect(firstRow((await read([])).last)).toBeUndefined();
  });

  it('counts a likely or possible owner and says how many more need asking', async () => {
    const { strip } = await read([...past(ALICE, ['a']), {}, { from: BOB }, { from: CAROL }]);
    expect(text(strip)).toContain('Refund check Not checked 1 possible owner. 2 from unknown senders.');
  });

  it('raises an alert for an error and not for a note', async () => {
    const note = await read(Array.from({ length: 4200 }, () => ({ memo: 'a' })));
    expect(note.body).toContain('Very busy account.');
    expect(note.body).not.toContain('role="alert"');
    expect((await read([], () => 429)).body).toContain('role="alert"');
  });

  it('shows the wrong digit payments before any read, after the account form', () => {
    const shell = memosShellHtml();
    const panel = shell.slice(shell.indexOf('id="memo-form"'));
    for (const part of [
      'One digit too many, 13 December 2026',
      '0.30 USDC, memo 399245431',
      '20.14 USDC, memo 3992454321, one digit too many',
      '19.14 USDC came back, 1 USDC less',
      'names 399245431 as the possible owner',
      'docs/reference.md#memos-that-do-not-fit"',
      '/public/tx/fad696a6e128cbcc9737f861acd2275a2afc597ab95b96e2cf735e65897394d1"',
      '/public/tx/20654beaae4e3592fa8c5fa86c5f89e734ab24c34c1fb0f752e9140b46a00e54"',
      '/public/tx/7f0210362e79eb29421e775b8cef7e977bbe36c7fd9e60834a29b3b2e6686e28"',
    ])
      expect(panel).toContain(part);
  });

  it('gives the closed case nothing to do', () => {
    expect(memosShellHtml()).not.toContain('What to do');
  });

  it('says why an owner is likely or only possible', async () => {
    const likely = await read([...past(ALICE, ['a', 'a', 'a', 'a']), {}]);
    expect(text(panes(likely.last))).toContain(
      "Likely, because there are 4 or more and all of the sender's payments were read.",
    );
    const possible = await read([...past(ALICE, ['a']), {}]);
    expect(text(panes(possible.last))).toContain('Only possible, because likely needs 4 or more.');
  });

  it('offers the four examples, Coinbase first', () => {
    expect(EXAMPLES.map(([name]) => name)).toEqual(['Coinbase', 'Bitpanda', 'Gate.io', 'Kraken']);
    for (const [, account] of EXAMPLES) expect(StrKey.isValidEd25519PublicKey(account)).toBe(true);
    expect(memosShellHtml()).toContain('No address is sent to us.');
  });
});

describe('what the missing memos page says it could not do', () => {
  const kept = (closedAt: string, status = 200) => {
    const { io } = horizonOf([{ from: BOB }, { from: CAROL, amount: '0.5000000' }]);
    const fetch: HorizonIo['fetch'] = (url, init) => {
      if (url.includes('order=asc'))
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ _embedded: { records: [{ closed_at: closedAt }] } }),
        });
      if (status !== 200) return Promise.resolve({ ok: false, status, json: () => Promise.resolve({}) });
      return io.fetch(url, init);
    };
    return readMemos(
      DESK,
      { ...io, fetch },
      () => true,
      () => undefined,
    );
  };

  it('counts what it did not check, and how earlier deposits without a memo stand', async () => {
    const { body, last } = await read([{ day: 19 }, {}, { from: CAROL, amount: '0.5000000' }]);
    expect(text(body)).toContain('Not checked: 1 deposit under 1 XLM or USDC (0.50 XLM from');
    expect(text(panes(last))).toContain('was seen, only 1 without one. What to do Ask the sender.');
  });

  it('counts earlier deposits without a memo on a sender known to be shared', async () => {
    const { last } = await read([{ day: 18 }, { memo: 'a', day: 19 }, { memo: 'b', day: 19 }, { day: 20 }]);
    expect(text(panes(last))).toContain('used 2 memos in the deposits read. 1 earlier deposit had no memo.');
  });

  it('does not say there were no deposits when some were left out', async () => {
    const { body } = await read([{ amount: '0.5000000' }]);
    expect(text(body)).toContain('No XLM or USDC deposits to check in the last 7 days.');
  });

  it('keeps the count of what it left out when the sender checks are refused', async () => {
    const { body } = await read([{ from: BOB }, { amount: '0.5000000' }], (_, asked) => (asked <= 2 ? 200 : 429));
    expect(text(body)).toContain('Not checked: 1 deposit under 1 XLM or USDC');
  });

  it('says from when payments are kept when the window starts before that', async () => {
    const shown = text(bodyHtml(await kept('2026-12-20T00:00:00Z')));
    expect(shown).toContain('keeps payments only from 20 Dec 2026, 00:00 UTC, so nothing before it was read.');
    expect(shown).not.toContain('in the last 7 days');
  });

  it('says the window cannot be read on a 410, not that there is no account', async () => {
    const shown = text(bodyHtml(await kept('2026-12-25T00:00:00Z', 410)));
    expect(shown).toContain('keeps payments only from 25 Dec 2026, so this window cannot be read.');
    expect(shown).not.toContain('no account');
  });
});

describe('a passed refund check', () => {
  it('asks for the named customer first and folds what was checked', () => {
    const deposit = {
      token: 1n,
      hash: 'ab'.repeat(32),
      time: '2026-12-23T10:00:00Z',
      sender: ALICE,
      amount: 10_000_000n,
      asset: 'XLM' as const,
      memo: null,
    };
    const owner = { answer: 'possible' as const, owner: '7', earlier: 1, memos: 1 };
    const html = panelHtml({ ok: true, deposit, owner }, 1n, DESK, NETWORKS.public, new Date(0));
    expect(html).toContain('<h3>Ask that customer before refunding</h3><p>The sender used memo');
    expect(html).toContain('<details class="dt"><summary>');
    expect(html.indexOf('This is not proof')).toBeGreaterThan(html.indexOf('<details'));
    expect(html.indexOf('This is not proof')).toBeLessThan(html.indexOf('</details>'));
    expect(html.indexOf('Return memo')).toBeGreaterThan(html.indexOf('</details>'));
  });
});

describe('the refund check figure and rows', () => {
  it('counts the checked rows and gives each its verdict', async () => {
    const { last } = await read([{ from: BOB }, { from: CAROL }, { from: BOB }]);
    const [first, second] = newestFirst(last);
    if (!first || !second) throw new Error('No rows.');
    const at = new Date(0);
    const owner = { answer: 'unknown' as const, earlier: 0, memos: 0 };
    const checks = new Map([
      [first.token, { at, result: { ok: false as const, code: 'maybe' as const, text: 'x', ask: false } }],
      [second.token, { at, result: { ok: true as const, deposit: second, owner } }],
    ]);
    expect(text(stripHtml(last, { checks, running: false }))).toContain(
      'Refund check 1 of 2 not clear to refund 3 from unknown senders. 2 newest checked.',
    );
    expect(text(stripHtml(last, { checks, running: true }))).toContain('Refund check Checking 3 from unknown senders.');
    const rows = bodyHtml(last, { checks });
    expect(rows).toContain('>Do not refund yet: may already be back</span>');
    expect(rows).toContain('>No sign against a refund</span>');
  });

  it('counts a sent back deposit and a named owner as not clear to refund', async () => {
    const { last } = await read([{ from: BOB }, { from: CAROL }, { from: BOB }]);
    const [first, second, third] = newestFirst(last);
    if (!first || !second || !third) throw new Error('No rows.');
    const at = new Date(0);
    const owner = { answer: 'unknown' as const, earlier: 0, memos: 0 };
    const named = { answer: 'possible' as const, owner: '7', earlier: 1, memos: 1 };
    const checks = new Map([
      [first.token, { at, result: { ok: false as const, code: 'already' as const, text: 'x', ask: false } }],
      [second.token, { at, result: { ok: true as const, deposit: second, owner: named } }],
      [third.token, { at, result: { ok: true as const, deposit: third, owner } }],
    ]);
    expect(text(stripHtml(last, { checks, running: false }))).toContain('Refund check 2 of 3 not clear to refund');
    expect(refundSaid(last, checks)).toBe('Refund check done. 2 of 3 not clear to refund.');
  });
});
