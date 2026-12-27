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
  isOpenStray,
  openSandboxStrays,
  pinAfterSettle,
  sandboxCards,
  sandboxConfig,
  sandboxOutcome,
  readCards,
  balanceBreakdown,
  creditedHtml,
  historyHtml,
  isExample,
  testCards,
  testView,
  exampleOf,
  waitingRowHtml,
  type Approval,
  type Pins,
  type RefundLeg,
} from './sandbox-model.ts';
import { perform } from './actions.ts';
import { formatRounded } from '../recovery/format.ts';
import type { DeskItem } from '../desk/items.ts';
import { when } from '../desk/html.ts';
import { config, stray } from './testing.ts';
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };
import sandboxApprover from '../../data/sandbox-approver.json' with { type: 'json' };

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

  it('lists every resolved card on a first read, newest first, after the open ones', () => {
    const resolved = ['1', '2', '3', '4'].map((c, n) =>
      stray({ txHash: tx(c), ledgerTime: 1797333000 + n }, { kind: 'refund', txHash: tx('b') }),
    );
    const open = hashed('5');
    expect(sandboxCards([], [...resolved, open], new Map()).map((i) => i.deposit.txHash)).toEqual([
      tx('5'),
      tx('4'),
      tx('3'),
      tx('2'),
      tx('1'),
    ]);
  });

  it('names the known customer by company in the history row', () => {
    const done = stray({}, { kind: 'credit', customerId: '43', txHash: tx('b') });
    const { txHash } = done.deposit;
    const html = historyHtml([done], {
      treasury: config.treasury,
      customers: config.customers,
      expanded: new Set([txHash]),
    });
    expect(html).toContain('Alice Ltd, Customer 43, <a');
    expect(html).toContain('Stellar test key');
    expect(html).toContain('Time not recorded');
  });

  it('shows a history row for a settle the chain has not read back yet', () => {
    const item = stray();
    const { txHash } = item.deposit;
    const approval: Approval = { choice: { kind: 'refund' }, at: 1_797_333_000, postQuantum: true, tx: tx('b') };
    const html = historyHtml([item], {
      treasury: config.treasury,
      approved: new Map([[txHash, approval]]),
      expanded: new Set([txHash]),
    });
    expect(html).toContain('Refund sent</span>');
    expect(html).not.toContain('Refunded');
    expect(html).toContain('Post-quantum key');
    expect(html).toContain(`${when({ ledgerTime: 1_797_333_000 })} UTC`);
  });

  it('counts how often the sender has paid a likely owner before', () => {
    const past = (c: string) =>
      ({ ...stray({ txHash: tx(c) }), status: 'paid', customerId: 43n }) as unknown as DeskItem;
    const item = stray({ hookCustomerId: 443n });
    const view = testView(item, {
      config,
      treasury: config.treasury,
      issued: ['7', '43'],
      items: [past('1'), past('2'), past('3')],
    });
    expect(view.owners.find((o) => o.id === '43')?.paid).toBe(3);
  });

  it('counts an approved credit as paid before', () => {
    const past = (c: string) => stray({ txHash: tx(c) }, { kind: 'credit', customerId: '43', txHash: tx('b') });
    const view = testView(stray({ hookCustomerId: 443n }), {
      config,
      treasury: config.treasury,
      issued: ['7', '43'],
      items: [past('1'), past('2'), past('3')],
    });
    expect(view.owners.find((o) => o.id === '43')?.paid).toBe(3);
  });

  it('does not say a release was signed with the key that approved its credit', () => {
    const released = stray({}, { kind: 'release', txHash: tx('b'), postQuantum: true });
    const html = historyHtml([released], {
      treasury: config.treasury,
      expanded: new Set([released.deposit.txHash]),
    });
    expect(html).toContain('Credit approved with');
    expect(html).not.toContain('Signed with');
  });

  it('names both keys of a deposit two approvers settled', () => {
    const settled = stray(
      {},
      { kind: 'refund', txHash: tx('b'), postQuantum: true, firstApprover: sandboxApprover.publicKey },
    );
    const item = stray({
      txHash: tx('c'),
      decisions: [
        {
          approver: { kind: 'stellar', id: sandboxApprover.publicKey },
          choice: { kind: 'refund', burner: '0x1' },
          ledger: 1,
        },
      ],
    });
    const approval: Approval = { choice: { kind: 'refund' }, at: 1_797_333_000, postQuantum: true, tx: tx('b') };
    for (const [card, approved] of [
      [settled, new Map<string, Approval>()],
      [item, new Map([[item.deposit.txHash, approval]])],
    ] as const) {
      const html = historyHtml([card], {
        treasury: config.treasury,
        approved,
        expanded: new Set([card.deposit.txHash]),
      });
      expect(html).toContain('Stellar test key and Post-quantum key');
    }
  });

  it('takes a deposit as the example only from 1.35 USDC up to the approver limit', () => {
    const paid = (amount: bigint) => stray({ sender: sandboxSender.address, hookCustomerId: 443n, amount });
    expect(isExample(paid(13_500_000n))).toBe(true);
    expect(isExample(paid(20_000_000n))).toBe(false);
    expect(isExample(paid(16_000_000n), '15000000')).toBe(false);
    expect(isExample(paid(15_000_000n), '15000000')).toBe(true);
  });

  it('marks a test payment that left part of the bridge fee over', () => {
    const facts = { config, items: [], issued: ['43'], treasury: config.treasury };
    const view = (sender: string, amount: bigint) => testView(stray({ sender, amount }), facts);
    expect(view(sandboxSender.address, 13_500_270n)).toMatchObject({ bothYours: true, leftover: true });
    expect(view(sandboxSender.address, 13_500_000n).leftover).toBeUndefined();
    expect(view(`0x${'1'.repeat(40)}`, 13_500_270n).leftover).toBeUndefined();
  });

  it('says which key needs a second approver', () => {
    const limited = { ...config.deployments, approverLimit: '30000000', pqApproverLimit: '15000000' };
    const facts = { items: [], issued: [], treasury: config.treasury };
    const view = testView(stray({ amount: 20_000_000n }), { ...facts, config: { ...config, deployments: limited } });
    expect(view).toMatchObject({ needsSecond: false, pqNeedsSecond: true });
  });

  it('says when a payout was made from its event, never when the deposit arrived', () => {
    const payout = stray({ ledgerTime: 1_797_333_000 }, { kind: 'payout', txHash: tx('b'), at: 1_797_340_200 });
    const html = historyHtml([payout], { treasury: config.treasury });
    expect(html).toContain(`${when({ ledgerTime: 1_797_340_200 })} UTC`);
    expect(html).not.toContain(when({ ledgerTime: 1_797_333_000 }));
  });

  it('has no history without a settled deposit', () => {
    expect(historyHtml([], { treasury: config.treasury })).toBe('');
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
    ['a signed failure', { ok: false, kind: 'failed', message: 'unknown', signed } as const],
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
    const cards = pinAfterSettle([a, b], pinned, a.deposit.txHash, {
      ok: false,
      kind: 'failed',
      message: 'unknown',
      signed,
    });
    const read = readCards(cards, [a, b], pinned);
    expect(pinned.size).toBe(0);
    expect(read.filter((c) => !pinned.has(c.deposit.txHash) && isOpenStray(c))).toHaveLength(2);
  });

  it('keeps the buttons away while a sent transaction has no answer', () => {
    const pinned: Pins = new Map();
    const unanswered = { ok: false, kind: 'unanswered', message: 'late', signed, unanswered: true } as const;
    const cards = pinAfterSettle([a, b], pinned, a.deposit.txHash, unanswered);
    readCards(cards, [a, b], pinned);
    expect(testCards(cards, pinned, undefined).current?.deposit.txHash).toBe(a.deposit.txHash);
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
    expect(testCards(read, pinned, undefined).current?.deposit.txHash).toBe(b.deposit.txHash);
    expect(read.filter((c) => !pinned.has(c.deposit.txHash) && isOpenStray(c))).toHaveLength(1);
  });

  it('pins nothing when nothing was signed', () => {
    const pinned: Pins = new Map();
    expect(pinAfterSettle([a], pinned, a.deposit.txHash, { ok: false, kind: 'failed', message: 'refused' })).toEqual([
      a,
    ]);
    expect(pinned.size).toBe(0);
  });
});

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

  it('opens the waiting deposit for ID 443 first and keeps the others closed under it', () => {
    const other = stray({ txHash: tx('1') });
    const waiting = stray({
      txHash: tx('2'),
      sender: sandboxSender.address,
      hookCustomerId: 443n,
      amount: 13_500_000n,
    });
    const view = testCards([other, waiting], new Map(), undefined);
    expect(view.current).toBe(waiting);
    expect(view.waiting).toEqual([other]);
    const row = waitingRowHtml(other, config.treasury);
    expect(row).toContain(`data-open="${tx('1')}"`);
    expect(row).toContain('class="badge');
    expect(waitingRowHtml(other, config.treasury, true)).toContain(' disabled');
  });

  it('opens the pressed row, and keeps the approved deposit open once it is settled', () => {
    const a = stray({ txHash: tx('1') });
    const b = stray({ txHash: tx('2') });
    expect(testCards([a, b], new Map(), tx('2')).current).toBe(b);
    const settled = stray({ txHash: tx('2') }, { kind: 'refund', txHash: tx('b') });
    const pins = new Map([[tx('2'), 'settled']]);
    expect(testCards([a, settled], pins, tx('2')).current).toBe(settled);
    const after = testCards([a, settled], pins, undefined);
    expect(after.current).toBe(a);
    expect(after.done).toEqual([settled]);
  });

  it('lists the newest settlement first', () => {
    const at = (digit: string, when: number) =>
      stray({ txHash: tx(digit) }, { kind: 'refund', txHash: tx('b'), at: when });
    const [early, late] = [at('1', 100), at('2', 200)];
    expect(testCards([early, late], new Map(), undefined).done).toEqual([late, early]);
  });

  it('gives Home the waiting deposit with its likely owner, then the last settled one', () => {
    const facts = {
      pinned: new Map<string, string>(),
      approved: new Map(),
      config,
      treasury: config.treasury,
      issued: ['7', '43'],
      now: 1_797_380_000,
    };
    const past = (c: string) => stray({ txHash: tx(c) }, { kind: 'credit', customerId: '43', txHash: tx('b') });
    const waiting = stray({ txHash: tx('2'), hookCustomerId: 443n, amount: 13_500_000n });
    const items = [past('1'), past('3'), past('4'), waiting];
    expect(exampleOf([waiting], { ...facts, items })).toMatchObject({
      state: 'waiting',
      tx: tx('2'),
      amount: '1.35',
      named: '443',
      owner: { id: '43' },
    });
    const done = stray({ txHash: tx('5') }, { kind: 'refund', txHash: tx('b') });
    const settled = exampleOf([done], { ...facts, items: [done] });
    expect(settled).toMatchObject({ state: 'settled', outcome: 'Refund sent' });
    const legs = new Map([[tx('5'), { answer: { kind: 'received' } } as unknown as RefundLeg]]);
    expect(exampleOf([done], { ...facts, items: [done], legs })).toMatchObject({ outcome: 'Refunded' });
    expect(settled.state === 'settled' && settled.url.endsWith(tx('b'))).toBe(true);
    expect(exampleOf([], { ...facts, items: [] })).toEqual({ state: 'none' });
  });

  it('says so when no stray is open', () => {
    expect(EMPTY_SANDBOX).toBe('No open Test mode deposit');
  });

  it('points the empty state at the Send test payment button', () => {
    expect(emptyHtml()).toContain(EMPTY_SANDBOX);
    expect(emptyHtml()).toContain('is sent within about 15 minutes, later while others are approving');
    expect(emptyHtml()).toContain(
      'press "Send test payment". Each internet connection can send 2 test payments a day.',
    );
    expect(emptyHtml()).toContain('data-try-send>Send test payment</button>');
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
        /^<details class="dt sec frame-sec" id="credited"><summary>.*Credited to customers<\/summary><dl class="kv cr">/,
      );
      expect(html.match(/<dt>/g)).toHaveLength(4);
      expect(html).toContain('<dt>Customer 7</dt><dd>1.00 USDC, received');
      expect(html).toContain(when({ ledgerTime: T }));
      expect(html.indexOf(when({ ledgerTime: T + 3 * H }))).toBeLessThan(html.indexOf(when({ ledgerTime: T })));
      expect(creditedHtml([stray()])).toBe('');
    });

    it('gives a booked unmatched payment its arrival time, not its credit time', () => {
      const at = 1_797_340_000;
      const item = stray({}, { kind: 'credit', customerId: '43', txHash: tx('b'), at });
      const html = creditedHtml([item]);
      expect(html).toContain(`received ${when({ ledgerTime: item.deposit.ledgerTime })} UTC`);
      expect(html).not.toContain(when({ ledgerTime: at }));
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
  ])('says the key was disabled for %s', async (_name, raw) => {
    const send = (): Promise<never> => Promise.reject(new Error(raw));
    const outcome = await perform({ kind: 'refund' }, stray(), { settleRefund: send, settleCredit: send });
    expect(sandboxOutcome(outcome)).toEqual({ ok: false, kind: 'disabled', message: SANDBOX_DISABLED });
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
    expect(sandboxOutcome({ ok: false, kind: 'refused', ...failure, signed: { hash: 'abc', url: 'u' } })).toEqual({
      ok: false,
      kind: 'disabled',
      message: SANDBOX_DISABLED,
    });
    expect(sandboxOutcome({ ok: false, kind: 'refused', ...failure })).toEqual({
      ok: false,
      kind: 'disabled',
      message: SANDBOX_DISABLED,
    });
    expect(SANDBOX_DISABLED).toContain(
      'Test mode cannot settle anything right now. The other pages still work. Please try again later.',
    );
  });

  it('keeps the text of another rejection', async () => {
    const failure = await rejected(xdr.TransactionResultResult.txBadSeq());
    const { message } = failure;
    expect(message).toMatch(/^Stellar rejected the transaction [0-9a-f]{64} \(txBadSeq\)$/);
    expect(sandboxOutcome({ ok: false, kind: 'refused', ...failure, signed: { hash: 'abc', url: 'u' } })).toMatchObject(
      { message },
    );
  });

  it('leaves other failures, signed results and successes alone', () => {
    const other = {
      ok: false,
      kind: 'failed',
      message: 'The treasury refused: the arrival was already settled.',
    } as const;
    const signed = {
      ok: false,
      kind: 'failed',
      message: 'Account not found',
      signed: { hash: 'a', url: 'u' },
    } as const;
    const done = { ok: true, hash: 'a', url: 'u' } as const;
    expect([sandboxOutcome(other), sandboxOutcome(signed), sandboxOutcome(done)]).toEqual([other, signed, done]);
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

  it('says it arrived and is unmatched, with the reason, when the deposit is a stray', () => {
    const item = landed(999n, 'f');
    const { html } = arrivedHtml(matchPending([strayPayment], [item.deposit]), [item], config.treasury);
    expect(html).toMatch(/Arrived\. Unmatched: 1\.00 USDC\. /);
    expect(html).toContain('class="res warn"');
    expect(html).not.toContain('res ok');
  });

  it('only says the arrival of the deposit whose card is open, with no banner to move the card', () => {
    const item = landed(999n, 'f');
    const matches = matchPending([strayPayment], [item.deposit]);
    const { html, said } = arrivedHtml(matches, [item], config.treasury, [], new Map(), tx('f'));
    expect(html).toBe('');
    expect(said).toMatch(/^Arrived\. Unmatched: 1\.00 USDC\. /);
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
      'Unmatched:',
    );
  });

  it('says nothing while nothing has arrived', () => {
    expect(arrivedHtml(matchPending([payment], []), [], config.treasury)).toEqual({ html: '', said: '', fresh: [] });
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
    cards = pinAfterSettle(cards, pinned, tx('9'), {
      ok: false,
      kind: 'failed',
      message: 'x',
      signed: { hash: tx('f'), url: 'u' },
    });
    cards = readCards(cards, [...old, open('9', 900)], pinned, signedAt);
    cards = readCards(cards, [...old, done('9', 900)], pinned, signedAt);
    expect(ids(cards)).toEqual(['9', '3', '2', '1']);
  });

  it('orders the older resolved cards by the time they were resolved', () => {
    const cards = readCards([], [done('1', 100, 5000), done('2', 200, 1000)], new Map());
    expect(ids(cards)).toEqual(['1', '2']);
    const html = historyHtml([done('1', 100, 1_797_333_000)], { treasury: config.treasury });
    expect(html).toMatch(/\d+ \w+, \d\d:\d\d UTC</);
  });
});
