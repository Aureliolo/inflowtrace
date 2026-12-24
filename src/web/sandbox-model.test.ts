import { Account, Keypair, Networks, xdr, type rpc } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSettler } from '../refund/stellar.ts';
import { RejectedError } from '../relayer/stellar.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import type { WebConfig } from './config.ts';
import { plainSettleError } from '../refund/stellar.ts';
import {
  EMPTY_SANDBOX,
  arrivedHtml,
  emptyHtml,
  matchPending,
  SANDBOX_DISABLED,
  balanceHtml,
  countCreated,
  hasOpenWork,
  isOpenStray,
  openSandboxStrays,
  pinAfterSettle,
  sandboxCards,
  sandboxChoices,
  sandboxConfig,
  sandboxOutcome,
  sandboxPanel,
  sandboxResult,
  readCards,
  balanceBreakdown,
  creditedHtml,
  sandboxBodyHtml,
  sandboxCardsHtml,
  type Pins,
} from './sandbox-model.ts';
import { formatRounded } from '../recovery/format.ts';
import type { DeskItem } from '../demo/demo.ts';
import { when } from '../demo/page.ts';
import { config, stray } from './testing.ts';
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };

const pair = { ...config.deployments };
delete pair.history;
delete pair.sandbox;
const unsandboxed: WebConfig = { ...config, deployments: pair };
const sandboxed: WebConfig = {
  ...config,
  deployments: { ...config.deployments, sandbox: { ...pair, customerIds: ['7', '43'] } },
};
const noEvents: RpcFetch = (_url, init) => {
  const { method } = JSON.parse(init.body) as { method: string };
  const result =
    method === 'getHealth'
      ? { oldestLedger: 10, latestLedger: 1000 }
      : { events: [], cursor: '1000-0', latestLedger: 1000 };
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
};

const tx = (c: string): string => c.repeat(64);
const hashed = (c: string, settled?: boolean) =>
  stray({ txHash: tx(c) }, settled ? { kind: 'credit', customerId: '7', txHash: tx('b') } : undefined);

describe('the sandbox cards after a settlement', () => {
  it('keeps the pressed card in its place, settled, while others stay open', () => {
    const [a, b, c] = [hashed('1'), hashed('2'), hashed('3')];
    const cards = sandboxCards([a, b, c], [a, hashed('2', true), c], new Map([[tx('2'), 'settled']]));
    expect(cards.map((i) => i.deposit.txHash)).toEqual([tx('1'), tx('2'), tx('3')]);
    expect(cards[1]?.deposit.chain?.settled?.kind).toBe('credit');
  });

  it('keeps the pressed card from before the read when the chain does not show it yet', () => {
    const [a, b] = [hashed('1'), hashed('2')];
    expect(sandboxCards([a, b], [a], new Map([[tx('2'), 'settled']])).map((i) => i.deposit.txHash)).toEqual([
      tx('1'),
      tx('2'),
    ]);
  });

  it('puts a new open stray above the cards already shown, and keeps a settled one as a resolved card', () => {
    const [a, b, c] = [hashed('1'), hashed('2'), hashed('3')];
    expect(sandboxCards([a, b], [a, hashed('2', true), c], new Map()).map((i) => i.deposit.txHash)).toEqual([
      tx('3'),
      tx('1'),
      tx('2'),
    ]);
  });

  it('shows only the three newest resolved cards on a first read, after the open ones', () => {
    const resolved = ['1', '2', '3', '4'].map((c, n) =>
      stray({ txHash: tx(c), ledgerTime: 1797333000 + n }, { kind: 'refund', txHash: tx('b') }),
    );
    const open = hashed('5');
    expect(sandboxCards([], [...resolved, open], new Map()).map((i) => i.deposit.txHash)).toEqual([
      tx('5'),
      tx('4'),
      tx('3'),
      tx('2'),
    ]);
  });

  it('says what happened on the card with the transaction link and no full stop after it', () => {
    const credit = sandboxResult(
      { kind: 'credit', customerId: 7n },
      { ok: true, hash: 'c', url: 'https://x.example/c' },
    );
    expect(credit).toMatch(
      /^<span>Credit booked to Customer 7\. <a href="https:\/\/x.example\/c"[^>]*>[^<]+<\/a><\/span>$/,
    );
    expect(sandboxResult({ kind: 'refund' }, { ok: true, hash: 'r', url: 'https://x.example/r' })).toContain(
      'Refund sent. <a',
    );
  });

  it('shows a settled card at once as a history row with its amount and no Sent badge, before the chain reads it settled', () => {
    const item = stray({ amount: 10_000_000n });
    const html = sandboxPanel(
      item,
      config.treasury,
      () => '7',
      new Map([[item.deposit.txHash, 'Credit booked.']]),
      true,
    );
    expect(html).toContain('<div class="hist-h"><span class="amt">1.00 USDC</span></div>');
    expect(html).not.toContain('Sent');
    expect(html).toContain('Credit booked.');
  });

  it('does not call a failed settle Sent', () => {
    const item = stray({ amount: 10_000_000n });
    const html = sandboxPanel(
      item,
      config.treasury,
      () => '7',
      new Map([[item.deposit.txHash, 'The transaction was signed and may have been sent, so its result is unknown']]),
      true,
    );
    expect(html).not.toContain('badge');
    expect(html).not.toContain('>Sent<');
  });

  it('names the known customer by company in the credit choice, the result and the history line', () => {
    const labels = sandboxChoices(stray({ hookCustomerId: 43n }), config.customers).map((c) => c.label);
    expect(labels).toContain('Credit Alice Ltd Customer 43');
    expect(
      sandboxResult(
        { kind: 'credit', customerId: 43n },
        { ok: true, hash: 'c', url: 'https://x.example/c' },
        config.customers,
      ),
    ).toContain('Credit booked to Alice Ltd Customer 43.');
    const done = stray({}, { kind: 'credit', customerId: '43', txHash: tx('b') });
    expect(
      sandboxPanel(done, config.treasury, () => '7', new Map(), false, false, undefined, 0, {
        customers: config.customers,
      }),
    ).toContain('Credited to Alice Ltd Customer 43');
  });

  it('offers approval with the post-quantum key beside Approve only when the pair lists one, and says so in the result and the history line', () => {
    const open = (postQuantum: boolean): string =>
      sandboxPanel(stray(), config.treasury, () => '4', new Map(), false, false, undefined, 0, {
        postQuantum,
        chosen: new Map([[stray().deposit.txHash, 'refund']]),
      });
    expect(open(true)).toMatch(
      /<button type="button" class="btn" data-sandbox="4" data-pq="true">Approve with post-quantum key<\/button>/,
    );
    expect(open(false)).not.toContain('data-pq');
    expect(sandboxResult({ kind: 'refund' }, { ok: true, hash: 'r', url: 'https://x.example/r' }, [], true)).toContain(
      'Refund sent, approved with the post-quantum key. <a',
    );
    const done = stray({}, { kind: 'refund', txHash: tx('b'), postQuantum: true });
    expect(sandboxPanel(done, config.treasury, () => '7')).toContain('with a post-quantum key. <a');
  });

  it('shows the arrival time of the deposit', () => {
    const panel = sandboxPanel(stray(), config.treasury, () => '0');
    expect(panel).toMatch(/Received<\/dt><dd>\d+ \w+, \d\d:\d\d UTC/);
  });

  it('lays the cards out in as many columns as fit, with no sandbox override in the stylesheet', () => {
    expect(readFileSync(new URL('./styles.css', import.meta.url), 'utf8')).not.toContain('#sandbox-desk .cards');
  });
});

describe('pinAfterSettle', () => {
  const a = hashed('a');
  const b = hashed('c');
  const signed = { hash: 'f'.repeat(64), url: 'https://stellar.expert/x' };

  it.each([
    ['a success', { ok: true, ...signed } as const],
    ['a signed failure', { ok: false, message: 'unknown', signed } as const],
  ])('keeps the pressed card after %s even when the chain already shows it settled', (_name, outcome) => {
    const pinned: Pins = new Map();
    const cards = pinAfterSettle([a, b], pinned, a.deposit.txHash, outcome);
    expect(cards.map((c) => c.deposit.txHash)).toEqual([a.deposit.txHash, b.deposit.txHash]);
    const read = sandboxCards(cards, [hashed('a', true), b], pinned);
    expect(read.map((c) => c.deposit.txHash)).toEqual([a.deposit.txHash, b.deposit.txHash]);
    expect(read[0]?.deposit.chain?.settled?.kind).toBe('credit');
  });

  it('keeps the earlier settled card and its pin when another card is pressed', () => {
    const pinned: Pins = new Map([[a.deposit.txHash, 'settled']]);
    const cards = pinAfterSettle([a, b], pinned, b.deposit.txHash, { ok: true, ...signed });
    expect(cards.map((c) => c.deposit.txHash)).toEqual([a.deposit.txHash, b.deposit.txHash]);
    expect([...pinned.keys()]).toEqual([a.deposit.txHash, b.deposit.txHash]);
  });

  it('gives the settle buttons back when the chain still reads the pinned stray as open', () => {
    const pinned: Pins = new Map();
    const cards = pinAfterSettle([a, b], pinned, a.deposit.txHash, { ok: false, message: 'unknown', signed });
    const read = readCards(cards, [a, b], pinned);
    expect(pinned.size).toBe(0);
    expect(read.filter((c) => !pinned.has(c.deposit.txHash) && isOpenStray(c))).toHaveLength(2);
    expect(sandboxPanel(a, config.treasury, () => '7', new Map(), pinned.has(a.deposit.txHash))).toContain(
      'class="btn primary"',
    );
  });

  it('keeps the buttons away while a sent transaction has no answer', () => {
    const pinned: Pins = new Map();
    const unanswered = { ok: false, message: 'late', signed, unanswered: true } as const;
    const cards = pinAfterSettle([a, b], pinned, a.deposit.txHash, unanswered);
    readCards(cards, [a, b], pinned);
    const panel = sandboxPanel(a, config.treasury, () => '7', new Map(), pinned.has(a.deposit.txHash));
    expect(panel).not.toContain('class="btn primary"');
    expect(panel).not.toContain('Approve');
  });

  it('keeps a pinned stray pinned while the chain reads it settled', () => {
    const pinned: Pins = new Map([[a.deposit.txHash, 'failed']]);
    readCards([a], [hashed('a', true), b], pinned);
    expect([...pinned.keys()]).toEqual([a.deposit.txHash]);
  });

  it('keeps a successful settle pinned when the next read still shows the stray open', () => {
    const pinned: Pins = new Map();
    const cards = pinAfterSettle([a, b], pinned, a.deposit.txHash, { ok: true, ...signed });
    const read = readCards(cards, [a, b], pinned);
    expect(pinned.has(a.deposit.txHash)).toBe(true);
    expect(sandboxPanel(a, config.treasury, () => '7', new Map(), pinned.has(a.deposit.txHash))).not.toContain(
      'class="btn primary"',
    );
    expect(read.filter((c) => !pinned.has(c.deposit.txHash) && isOpenStray(c))).toHaveLength(1);
  });

  it('pins nothing when nothing was signed', () => {
    const pinned: Pins = new Map();
    expect(pinAfterSettle([a], pinned, a.deposit.txHash, { ok: false, message: 'refused' })).toEqual([a]);
    expect(pinned.size).toBe(0);
  });
});

const suggestedRefund = (): ReturnType<typeof stray> => ({ ...stray(), choice: { kind: 'refund' } });

describe('the sandbox desk', () => {
  it('has no sandbox when none is recorded, and reads nothing', async () => {
    expect(sandboxConfig(unsandboxed)).toBeUndefined();
    await expect(openSandboxStrays(() => Promise.reject(new Error('no read')), unsandboxed)).resolves.toBeUndefined();
  });

  it('reads the sandbox treasury with only the issued customers as owners', async () => {
    const read = sandboxConfig(sandboxed);
    expect(read?.deployments.treasury.id).toBe(pair.treasury.id);
    expect(read?.customers.map((c) => c.id)).toEqual([7n, 43n]);
    const open = await openSandboxStrays(noEvents, sandboxed);
    expect(open?.strays).toEqual([]);
  });

  it('counts a stray as open until it is settled', () => {
    expect(isOpenStray(stray())).toBe(true);
    expect(isOpenStray(stray({}, { kind: 'refund', txHash: 'b'.repeat(64) }))).toBe(false);
  });

  it('offers a refund and a credit to the likely owner, with nothing preselected when review is needed', () => {
    const choices = sandboxChoices(stray());
    expect(choices[0]?.label).toBe('Refund sender');
    expect(choices[1]?.label).toMatch(/^Credit Customer \d+$/);
    expect(choices.map((c) => c.primary)).toEqual([false, false]);
    expect(sandboxPanel(stray(), config.treasury, () => '1')).toContain('disabled>Approve decision');
  });

  it('marks the refund when it is suggested, and the suggested customer when a credit is', () => {
    const refund = { ...stray(), choice: { kind: 'refund' } } as ReturnType<typeof stray>;
    expect(sandboxChoices(refund).map((c) => c.primary)).toEqual([true, false]);
    const credit = { ...stray(), choice: { kind: 'credit', customerId: 7n } } as ReturnType<typeof stray>;
    const choices = sandboxChoices(credit);
    expect(choices.map((c) => [c.label, c.primary])).toEqual([
      ['Refund sender', false],
      ['Credit Customer 7', true],
    ]);
    expect(sandboxPanel(credit, config.treasury, () => '1').match(/class="btn primary"/g)).toHaveLength(1);
  });

  it('credits customer 43 when no owner is likely', () => {
    const item = { ...stray(), candidates: [] };
    const credit = sandboxChoices(item).find((c) => c.action.kind === 'credit');
    expect(credit?.action).toEqual({ kind: 'credit', customerId: 43n });
    expect(credit?.label).toBe('Credit Customer 43');
  });

  it('lists the waiting deposit for ID 443 first', () => {
    const other = stray({ txHash: tx('1') });
    const waiting = stray({
      txHash: tx('2'),
      sender: sandboxSender.address,
      hookCustomerId: 443n,
      amount: 13_500_000n,
    });
    expect(sandboxCardsHtml([other, waiting], new Map(), (item) => item.deposit.txHash)).toBe(tx('2') + tx('1'));
  });

  it('offers nothing on a settled stray, and says so when no stray is open', () => {
    const done = stray({}, { kind: 'refund', txHash: 'b'.repeat(64) });
    expect(sandboxChoices(done)).toEqual([]);
    expect(EMPTY_SANDBOX).toBe('No open Test mode deposit');
  });

  it('counts a card settled and pinned this visit as no open work, and a pending payment or an open card as work', () => {
    const settled = stray({ txHash: tx('1') }, { kind: 'credit', customerId: '7', txHash: tx('b') });
    const open = stray({ txHash: tx('2') });
    const pins = new Map([
      [tx('1'), 'settled'],
      [tx('2'), 'settled'],
    ]);
    expect(hasOpenWork(0, [settled], pins)).toBe(false);
    expect(hasOpenWork(0, [open], pins)).toBe(false);
    expect(hasOpenWork(0, [open], new Map())).toBe(true);
    expect(hasOpenWork(1, [], new Map())).toBe(true);
  });

  it('points the empty state at the Send test payment button', () => {
    expect(emptyHtml()).toContain(EMPTY_SANDBOX);
    expect(emptyHtml()).toContain('is sent within a few minutes');
    expect(emptyHtml()).toContain('press "Send test payment", the flask button at the top');
  });

  it('shows a stored result beside the buttons, and keeps it with no buttons once settled', () => {
    const item = suggestedRefund();
    const results = new Map([[item.deposit.txHash, 'Settled on chain.']]);
    const open = sandboxPanel(item, config.treasury, () => '7', results);
    expect(open).toContain('data-sandbox="7"');
    expect(open).toContain(`data-tx="${item.deposit.txHash}" aria-live="polite">Settled on chain.</div>`);
    const done = sandboxPanel(item, config.treasury, () => '7', results, true);
    expect(done).not.toContain('data-sandbox');
    expect(done).toContain('Settled on chain.');
    expect(sandboxPanel(item, config.treasury, () => '7', new Map(), true)).not.toContain('data-sandbox');
  });

  it('disables the buttons of every card while a settle is still being read back', () => {
    const html = sandboxPanel(suggestedRefund(), config.treasury, () => '7', new Map(), false, true);
    expect(html).toMatch(/<button[^>]* data-sandbox="7" disabled>/);
    expect(sandboxPanel(suggestedRefund(), config.treasury, () => '7')).not.toContain('disabled');
  });

  it('shows the open deposit with its reason, one primary button and the warning right under the buttons', () => {
    const html = sandboxPanel(stray({ hookCustomerId: 999n, amount: 20_000_000n }), config.treasury, () => '7');
    expect(html).toContain('data-sandbox="7"');
    expect(html).toContain('Unknown customer ID 999');
    expect(html).toMatch(/Approve refund<\/button><\/div><div class="hint">Settles on Stellar\. Cannot be undone\./);
    expect(html.match(/class="btn primary"/g)).toHaveLength(1);
    expect(html).not.toContain('for real');
    expect(html).not.toMatch(/Reason code|Test mode treasury|Read ledgers/);
  });

  it('says to pick a decision, and not that it cannot be undone, while nothing is picked', () => {
    const html = sandboxPanel(stray(), config.treasury, () => '7');
    expect(html).toContain('<div class="hint">Pick a decision to check it.</div>');
    expect(html).not.toContain('Cannot be undone');
  });

  it('shows the amount, the memo customer and the resolution once settled', () => {
    const done = stray({ hookCustomerId: 999n, amount: 20_000_000n }, { kind: 'refund', txHash: 'b'.repeat(64) });
    const html = sandboxPanel(done, config.treasury, () => '7', new Map([[done.deposit.txHash, 'Refund sent.']]), true);
    for (const row of ['2.00 USDC', 'Named customer</dt><dd>Unknown customer ID 999', 'Refunded'])
      expect(html).toContain(row);
    for (const repeated of ['Amount</dt>', 'Resolution</dt>', 'Resolved</dt>']) expect(html).not.toContain(repeated);
  });

  it('shows the resolved time of a payout from its event, or says it is not recorded, never the deposit time', () => {
    const payout = (at?: number) =>
      stray({ ledgerTime: 1_797_333_000 }, { kind: 'payout', txHash: tx('b'), ...(at !== undefined && { at }) });
    const recorded = sandboxPanel(payout(1_797_340_200), config.treasury, () => '0', new Map(), true);
    expect(recorded).toContain(`<span>${when({ ledgerTime: 1_797_340_200 })} UTC</span>`);
    expect(recorded).not.toContain(`<span>${when({ ledgerTime: 1_797_333_000 })} UTC</span>`);
    expect(sandboxPanel(payout(), config.treasury, () => '0', new Map(), true)).toContain(
      '<span>Time not recorded</span>',
    );
  });

  it('shows Sender, Network and Received on an open card without opening Details', () => {
    const [shown = '', hidden = ''] = sandboxPanel(stray(), config.treasury, () => '0').split('<details');
    for (const label of ['Sender', 'Network', 'Received']) {
      expect(shown).toContain(`<dt>${label}</dt>`);
      expect(hidden).not.toContain(`<dt>${label}</dt>`);
    }
  });

  describe('the balance breakdown', () => {
    const paidItem = (c: string, amount: bigint) =>
      ({
        ...stray({ txHash: tx(c), amount }),
        status: 'paid',
        customerId: 7n,
        customer: 'Bob GmbH',
        via: 'hook',
      }) as unknown as Extract<DeskItem, { status: 'paid' }>;

    it('splits the chain balance into the open cards and the rest held for customers', () => {
      const open = stray({ amount: 10_000_000n });
      expect(balanceBreakdown(50_000_000n, [open, paidItem('c', 25_000_000n)])).toBe(
        '1.00 open unmatched, 4.00 held for customers',
      );
    });

    it('still adds up when most of the balance came from events outside the scan window', () => {
      const open = stray({ amount: 20_000_000n });
      const line = balanceBreakdown(130_000_000n, [open]);
      expect(line).toBe('2.00 open unmatched, 11.00 held for customers');
    });

    it('adds up to the rounded balance', () => {
      const open = stray({ amount: 10_049_999n });
      expect(balanceBreakdown(30_100_000n, [open])).toBe('1.00 open unmatched, 2.01 held for customers');
      expect(formatRounded(30_100_000n)).toBe('3.01');
    });

    it('never shows more open than the balance', () => {
      expect(balanceBreakdown(5_000_000n, [stray({ amount: 20_000_000n })])).toBe(
        '0.50 open unmatched, 0.00 held for customers',
      );
    });

    it('shows the line under the balance', () => {
      expect(balanceHtml(10_000_000n, '1.00 open unmatched')).toContain('<div class="kpi-c">1.00 open unmatched</div>');
    });

    it('lists the newest credited payments from the chain under a heading', () => {
      const [T, H] = [1_797_333_000, 3600];
      const credits = ['1', '2', '3', '4'].map((c, n) => {
        const item = paidItem(c, 9_999_000n + BigInt(n));
        return { ...item, deposit: { ...item.deposit, ledgerTime: T + n * H } };
      });
      const html = creditedHtml([...credits.reverse(), stray()]);
      expect(html).toMatch(
        /^<details class="dt sec frame-sec"><summary>.*Credited to customers<\/summary><dl class="kv cr">/,
      );
      expect(html.match(/<dt>/g)).toHaveLength(4);
      expect(html).toContain('<dt>Customer 7</dt><dd>1.00 USDC, received');
      expect(html).toContain(when({ ledgerTime: T }));
      expect(html.indexOf(when({ ledgerTime: T + 3 * H }))).toBeLessThan(html.indexOf(when({ ledgerTime: T })));
      expect(creditedHtml([stray()])).toBe('');
    });
  });

  describe('the held figure and the credited list', () => {
    const credited = (c: string, customerId: string, amount: bigint) =>
      stray({ txHash: tx(c), amount }, { kind: 'credit', customerId, txHash: tx('b'), at: 1_797_340_000 });
    const paid = (c: string, amount: bigint) =>
      ({
        ...stray({ txHash: tx(c), amount }),
        status: 'paid',
        customerId: 7n,
        customer: 'Bob GmbH',
        via: 'hook',
      }) as unknown as Extract<DeskItem, { status: 'paid' }>;

    it('lists a credit booked from the stray desk as well as a paid deposit', () => {
      const html = creditedHtml([paid('1', 10_000_000n), credited('2', '43', 10_000_000n)], 20_000_000n);
      expect(html).toContain('<dt>Customer 7</dt>');
      expect(html).toContain('<dt>Customer 43</dt><dd>1.00 USDC');
      expect(html).not.toContain('Earlier credits');
    });

    it('adds a line for the held money that the scanned events do not show, so the list sums to the figure', () => {
      const items = [paid('1', 10_000_000n), paid('2', 10_000_000n)];
      expect(balanceBreakdown(30_000_000n, items)).toBe('0.00 open unmatched, 3.00 held for customers');
      expect(creditedHtml(items, 30_000_000n)).toContain('<dt>Earlier credits</dt><dd>1.00 USDC');
    });

    it('lists every credit, with no cut-off', () => {
      const items = ['1', '2', '3', '4', '5'].map((c) => paid(c, 10_000_000n));
      expect(creditedHtml(items, 50_000_000n).match(/<dt>/g)).toHaveLength(5);
    });
  });

  it('groups settled deposits under one History heading after the open cards', () => {
    const open = stray({ txHash: tx('1') });
    const done = stray({ txHash: tx('2') }, { kind: 'refund', txHash: tx('b') });
    const html = sandboxCardsHtml([done, open], new Map(), (item) => `[${item.deposit.txHash[0] ?? ''}]`);
    expect(html).toBe(
      '[1]<section class="sec frame-sec" aria-labelledby="sandbox-history"><h2 id="sandbox-history">History</h2><div class="hist">[2]</div></section>',
    );
    expect(sandboxCardsHtml([open], new Map(), () => 'x')).toBe('x');
    expect(sandboxCardsHtml([open], new Map([[tx('1'), 'settled']]), () => 'x')).toContain('History');
  });

  it('puts the credited list after the cards', () => {
    expect(sandboxBodyHtml('W', 'E', 'C', 'R')).toBe('WECR');
  });

  describe('the open strays the test payment can fill', () => {
    it('counts only open strays burned from the relayer address', () => {
      const made = stray({ sender: sandboxSender.address });
      const lower = stray({ txHash: tx('b'), sender: sandboxSender.address.toLowerCase() });
      const outside = stray({ txHash: tx('c') });
      expect(countCreated([made, lower, outside], made.deposit.ledgerTime)).toBe(2);
    });

    it('ignores a deposit over 4 hours old once a newer one has landed, so the renewal leaves a free slot', () => {
      const old = stray({ sender: sandboxSender.address, ledgerTime: 1_000_000 });
      const fresh = stray({ txHash: tx('b'), sender: sandboxSender.address, ledgerTime: 1_000_000 + 4 * 3600 + 1200 });
      expect(countCreated([old, fresh], 1_000_000 + 4 * 3600 + 1300)).toBe(1);
      expect(countCreated([old], 1_000_000 + 4 * 3600 + 1300)).toBe(1);
      expect(countCreated([old, fresh], 1_000_000 + 4 * 3600)).toBe(2);
    });
  });

  it.each([
    ['a missing or merged account', 'Account not found: GABC'],
    ['a re-keyed account', 'Error(Auth, InvalidAction)'],
    ['an approver the treasury no longer lists', 'Error(Contract, #1)'],
    ['an account out of XLM', 'transaction failed: tx_insufficient_balance'],
  ])('says the key was disabled for %s', (_name, raw) => {
    expect(sandboxOutcome({ ok: false, message: plainSettleError(new Error(raw)) })).toEqual({
      ok: false,
      message: SANDBOX_DISABLED,
    });
  });

  const rejected = (result: xdr.TransactionResultResult) => {
    const signer = Keypair.random();
    const errorResult = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString('100'),
      result,
      ext: xdr.TransactionResultExt.v0(),
    });
    const server = {
      getAccount: () => Promise.resolve(new Account(signer.publicKey(), '1')),
      prepareTransaction: (tx: unknown) => Promise.resolve(tx),
      sendTransaction: () => Promise.resolve({ status: 'ERROR', hash: 'abc', errorResult }),
    } as unknown as rpc.Server;
    return createSettler({ server, signer, networkPassphrase: Networks.TESTNET, treasury: pair.treasury.id })
      .settleRefund(6, '0x12')
      .then(
        (): { message: string; code?: string } => ({ message: 'sent' }),
        (error: unknown): { message: string; code?: string } => ({
          message: plainSettleError(error),
          ...(error instanceof RejectedError && error.code !== undefined && { code: error.code }),
        }),
      );
  };

  it.each([
    ['txBadAuth', () => xdr.TransactionResultResult.txBadAuth()],
    ['txBadAuthExtra', () => xdr.TransactionResultResult.txBadAuthExtra()],
    ['txInsufficientBalance', () => xdr.TransactionResultResult.txInsufficientBalance()],
    ['txNoAccount', () => xdr.TransactionResultResult.txNoAccount()],
    ['opBadAuth', () => xdr.TransactionResultResult.txFailed([xdr.OperationResult.opBadAuth()])],
    ['opNoAccount', () => xdr.TransactionResultResult.txFailed([xdr.OperationResult.opNoAccount()])],
  ])('says the key was disabled when the send is rejected with %s, signed or not', async (_code, result) => {
    const failure = await rejected(result());
    expect(sandboxOutcome({ ok: false, ...failure, signed: { hash: 'abc', url: 'u' } })).toEqual({
      ok: false,
      message: SANDBOX_DISABLED,
    });
    expect(sandboxOutcome({ ok: false, ...failure })).toEqual({ ok: false, message: SANDBOX_DISABLED });
  });

  it('keeps the text of another rejection', async () => {
    const failure = await rejected(xdr.TransactionResultResult.txBadSeq());
    const { message } = failure;
    expect(message).toMatch(/^Stellar rejected the transaction [0-9a-f]{64} \(txBadSeq\)$/);
    expect(sandboxOutcome({ ok: false, ...failure, signed: { hash: 'abc', url: 'u' } })).toMatchObject({ message });
  });

  it('leaves other failures, signed results and successes alone', () => {
    const other = { ok: false, message: 'The treasury refused: the arrival was already settled.' } as const;
    const signed = { ok: false, message: 'Account not found', signed: { hash: 'a', url: 'u' } } as const;
    const done = { ok: true, hash: 'a', url: 'u' } as const;
    expect([sandboxOutcome(other), sandboxOutcome(signed), sandboxOutcome(done)]).toEqual([other, signed, done]);
  });
});

describe('the sandbox decision flow', () => {
  it('shows the reason code and the likely owners on the card, as the main desk does', () => {
    const base = stray({ hookCustomerId: 43n });
    const [first] = base.candidates;
    if (first === undefined) throw new Error('expected a candidate');
    const item = { ...base, candidates: [first] };
    const html = sandboxPanel(item, config.treasury, () => '7', new Map(), false, false, undefined, 0, {
      customers: config.customers,
    });
    const before = html.slice(0, html.indexOf('<details'));
    expect(before).not.toMatch(/<span class="chip">[A-Z_]+<\/span>/);
    expect(before).toContain('<h2>Likely owners</h2>');
    expect(before).toMatch(new RegExp(`<div class="own"><b>[^]*?Customer ${String(first.customerId)}`));
  });

  it('offers no approval from saved data', () => {
    const item = stray({ hookCustomerId: 999n, amount: 20_000_000n });
    const html = sandboxPanel(item, config.treasury, () => '7', new Map(), false, false, undefined, 0, {
      saved: true,
      chosen: new Map([[item.deposit.txHash, 'refund']]),
    });
    expect(html).not.toContain('data-sandbox="7"');
    expect(html).toContain('Needs a live read from the testnet.');
  });

  it('offers the pick and approve buttons, with no separate check, and keeps the transaction behind Details', () => {
    const html = sandboxPanel(stray({ hookCustomerId: 999n, amount: 20_000_000n }), config.treasury, () => '7');
    expect(html).not.toContain('>Check refund<');
    expect(html).toContain('>Approve refund</button>');
    expect(html.match(/data-pick=/g)).toHaveLength(2);
    expect(html).toMatch(/<details class="dt"><summary>.*Details<\/summary>.*Transaction/s);
    expect(html.slice(0, html.indexOf('<details'))).toContain('<dt>Sender</dt>');
  });

  it('follows the Unmatched order: amount and actions, the reason, the decision, the likely owners, the facts, then Details', () => {
    const html = sandboxPanel(stray({ hookCustomerId: 999n, amount: 20_000_000n }), config.treasury, () => '7');
    const at = [
      'class="amt"',
      '>Approve refund<',
      'class="sentence"',
      '<h2>Decision</h2>',
      '<h2>Likely owners</h2>',
      '<dt>Sender</dt>',
      '<details',
    ].map((part) => html.indexOf(part));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
    expect(html).not.toContain('class="badge');
  });

  it('names the approve button after the picked decision', () => {
    const item = stray();
    const html = sandboxPanel(item, config.treasury, () => '7', new Map(), false, false, undefined, 0, {
      chosen: new Map([[item.deposit.txHash, 'credit:43']]),
    });
    expect(html).not.toMatch(/Check credit|data-try/);
    expect(html).toContain('>Approve credit</button>');
    expect(html).toMatch(/aria-pressed="true"[^>]*data-key="credit:43"/);
  });

  it('highlights a fresh card', () => {
    expect(
      sandboxPanel(stray(), config.treasury, () => '7', new Map(), false, false, undefined, 0, { fresh: true }),
    ).toContain('class="det fresh"');
    expect(sandboxPanel(stray(), config.treasury, () => '7')).not.toContain('fresh');
  });

  it('keeps a settled item as a resolved card with amount, resolution, time and the transaction link', () => {
    const done = stray({ amount: 20_000_000n }, { kind: 'refund', txHash: tx('b') });
    const html = sandboxPanel(done, config.treasury, () => '7');
    expect(html).toContain('Refunded to 0x9eF2…2Fc6.');
    expect(html).toContain(`href="https://stellar.expert/explorer/testnet/tx/${tx('b')}"`);
    expect(html).toContain('>View transaction</a>');
    expect(html).toContain('Refunded');
    expect(html).toMatch(/Received<\/dt><dd>\d+ \w+, \d\d:\d\d UTC/);
    expect(html).not.toContain('data-sandbox');
  });
});

describe('the arrival of a test payment', () => {
  const sentAt = 1797333000;
  const payment = { txHash: tx('e'), customerId: '7', outcome: 'paid' as const, amount: '1', sentAt };
  const landed = (id: bigint, c: string) =>
    stray({ txHash: tx(c), hookCustomerId: id, ledgerTime: sentAt + 100, amount: 10_000_000n });
  const strayPayment = { ...payment, customerId: '999', outcome: 'stray' as const };

  it('says it arrived and was credited when the deposit is not a stray', () => {
    const deposit = landed(999n, 'f').deposit;
    const paid = { ...stray(), status: 'paid' as const, deposit };
    const { html, fresh } = arrivedHtml(
      matchPending([{ ...payment, customerId: '999' }], [deposit]),
      [paid as never],
      config.treasury,
    );
    expect(html).toContain('Arrived. Credited to Customer 999.');
    expect(html).toContain('class="res ok"');
    expect(fresh).toEqual([tx('f')]);
  });

  it('says it arrived and is held for review, with the reason, when the deposit is a stray', () => {
    const item = landed(999n, 'f');
    const { html } = arrivedHtml(matchPending([strayPayment], [item.deposit]), [item], config.treasury);
    expect(html).toMatch(/Arrived\. Held for review: 1\.00 USDC\. /);
    expect(html).toContain('class="res warn"');
    expect(html).not.toContain('res ok');
  });

  it('drops the held banner once the deposit it names is settled', () => {
    const item = landed(999n, 'f');
    const settled = stray(
      { txHash: tx('f'), hookCustomerId: 999n, ledgerTime: sentAt + 100, amount: 10_000_000n },
      { kind: 'refund', txHash: tx('b') },
    );
    const matches = matchPending([strayPayment], [item.deposit]);
    expect(arrivedHtml(matches, [settled], config.treasury).html).toBe('');
    expect(arrivedHtml(matches, [item], config.treasury, [], new Map([[tx('f'), 'settled']])).html).toBe('');
    expect(arrivedHtml(matches, [item], config.treasury, [], new Map([[tx('f'), 'failed']])).html).toContain(
      'Held for review',
    );
  });

  it('says nothing while nothing has arrived', () => {
    expect(arrivedHtml(matchPending([payment], []), [], config.treasury)).toEqual({ html: '', fresh: [] });
  });
});

describe('settling several cards in one visit', () => {
  const tx = (c: string): string => c.repeat(64);
  const open = (c: string, t: number) => stray({ txHash: tx(c), ledgerTime: t });
  const done = (c: string, t: number, at?: number) =>
    stray({ txHash: tx(c), ledgerTime: t }, { kind: 'refund', txHash: tx('f'), ...(at === undefined ? {} : { at }) });
  const ids = (cards: { deposit: { txHash: string } }[]): string[] => cards.map((c) => c.deposit.txHash[0] ?? '');
  const old = [done('1', 100), done('2', 200), done('3', 300)];

  it('keeps the first settled card above older resolved ones after a second settle', () => {
    const pinned: Pins = new Map();
    let cards = readCards([], [...old, open('8', 800), open('9', 900)], pinned);
    cards = pinAfterSettle(cards, pinned, tx('9'), { ok: true, hash: tx('e'), url: 'u' });
    cards = readCards(cards, [...old, open('8', 800), done('9', 900)], pinned);
    cards = pinAfterSettle(cards, pinned, tx('8'), { ok: true, hash: tx('d'), url: 'u' });
    cards = readCards(cards, [...old, done('8', 800), done('9', 900)], pinned);
    expect(ids(cards)).toEqual(['9', '8', '3', '2', '1']);
  });

  it('keeps a card settled this visit when it was first read as open after an unknown result', () => {
    const pinned: Pins = new Map();
    const signedAt = new Map([[tx('9'), 500]]);
    let cards = readCards([], [...old, open('9', 900)], pinned, signedAt);
    cards = pinAfterSettle(cards, pinned, tx('9'), { ok: false, message: 'x', signed: { hash: tx('f'), url: 'u' } });
    cards = readCards(cards, [...old, open('9', 900)], pinned, signedAt);
    cards = readCards(cards, [...old, done('9', 900)], pinned, signedAt);
    expect(ids(cards)).toEqual(['9', '3', '2', '1']);
  });

  it('orders the older resolved cards by the time they were resolved', () => {
    const cards = readCards([], [done('1', 100, 5000), done('2', 200, 1000)], new Map());
    expect(ids(cards)).toEqual(['1', '2']);
    const html = sandboxPanel(done('1', 100, 1_797_333_000), config.treasury, () => '0');
    expect(html).toMatch(/<span>\d+ \w+, \d\d:\d\d UTC<\/span>/);
  });
});
