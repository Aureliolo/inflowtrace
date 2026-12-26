import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../desk/items.ts';
import {
  ageText,
  delayedNews,
  homeHtml,
  homeLoadingHtml,
  inflow,
  introHtml,
  landingTracker,
  routes,
  TRY_DONE_KEY,
  tryDone,
  unmatchedFigures,
} from './home.ts';
import { sessionKey } from './pay-model.ts';
import { paymentRows } from './payments.ts';
import { listLoadingHtml } from './shared.ts';
import { config, fakeStorage, plain, stray } from './testing.ts';
import type { Transit } from './transit.ts';

const DAY = 86_400;
const NOW = 1_797_380_000;
const MIDNIGHT = Math.floor(NOW / DAY) * DAY;
const paid = (time: number, amount: bigint): DeskItem =>
  ({
    ...stray({ ledgerTime: time, amount }),
    status: 'paid',
    customerId: 7n,
    customer: 'Bob GmbH',
    via: 'hook',
  }) as unknown as DeskItem;
const rowsOf = (items: DeskItem[], transit?: Transit) =>
  paymentRows(items, config.treasury, config.customers, transit, NOW);
const burn = (domain: number, time: number) => ({
  tx: `0x${'cd'.repeat(32)}` as const,
  domain,
  amount: 6_500_000n,
  customerId: 7n,
  time,
});

describe('inflow', () => {
  const rows = rowsOf([
    paid(MIDNIGHT + 100, 10_000_000n),
    paid(MIDNIGHT - 3600, 20_000_000n),
    paid(MIDNIGHT - 2 * DAY, 40_000_000n),
  ]);

  it('sums today per hour and compares with yesterday until the same time', () => {
    const flow = inflow(rows, NOW, 'today');
    expect(flow.bars).toHaveLength(24);
    expect(flow.total).toBe(10_000_000n);
    expect(flow.previous).toBe(0n);
    expect(flow.previousLabel).toMatch(/^Yesterday until \d\d:\d\d$/);
  });

  it('sums seven days per day and compares with the seven before', () => {
    const flow = inflow(rows, NOW, '7d');
    expect(flow.bars).toHaveLength(7);
    expect(flow.total).toBe(70_000_000n);
    expect(flow.count).toBe(3);
    expect(flow.previousLabel).toBe('Previous 7 days, to this time');
  });

  it('gives the change against the previous period', () => {
    const more = rowsOf([paid(NOW - 10, 30_000_000n), paid(MIDNIGHT - 3 * DAY, 10_000_000n)]);
    expect(inflow(more, NOW, '3d').change).toBe(200);
  });

  it('rounds the change to the nearest whole number', () => {
    const more = rowsOf([paid(NOW - 10, 236_000_000n), paid(MIDNIGHT - 3 * DAY, 189_000_000n)]);
    expect(inflow(more, NOW, '3d').change).toBe(25);
  });
});

describe('comparison window', () => {
  it('ends the previous seven days where the current seven start', () => {
    const rows = rowsOf([paid(MIDNIGHT - 7 * DAY + 600, 50_000_000n), paid(MIDNIGHT - 6 * DAY + 3600, 10_000_000n)]);
    expect(inflow(rows, NOW, '7d').previous).toBe(50_000_000n);
    expect(inflow(rows, NOW, '7d').total).toBe(10_000_000n);
  });

  it('leaves no day between the current three days and the three before', () => {
    const rows = rowsOf([
      paid(MIDNIGHT - 4 * DAY + 3600, 139_000_000n),
      paid(MIDNIGHT - 3 * DAY + 600, 50_000_000n),
      paid(MIDNIGHT - DAY + 3600, 15_000_000n),
    ]);
    const flow = inflow(rows, NOW, '3d');
    expect(flow.total).toBe(15_000_000n);
    expect(flow.previous).toBe(189_000_000n);
    expect(flow.change).toBe(-92);
    expect(homeHtml({ rows, transit: undefined, now: NOW, period: '3d' })).toContain('>down 92%<span');
  });

  it.each([
    [14, ['15', '10', '5', '0']],
    [26, ['30', '20', '10', '0']],
    [18, ['20', '10', '0']],
  ])('tops the axis just above a peak of %i, with round ticks', (peak, ticks) => {
    const html = homeHtml({
      rows: rowsOf([paid(NOW - 100, BigInt(peak) * 10_000_000n)]),
      transit: undefined,
      now: NOW,
      period: '7d',
    });
    expect(html).toContain(`aria-hidden="true">${ticks.map((tick) => `<span>${tick}</span>`).join('')}</div>`);
  });

  it('cuts the previous period at the same time of day, for the figure and the bars alike', () => {
    const rows = rowsOf([paid(NOW - 100 - 7 * DAY, 20_000_000n), paid(NOW + 3000 - 7 * DAY, 500_000_000n)]);
    const flow = inflow(rows, NOW, '7d');
    expect(flow.previous).toBe(20_000_000n);
    expect(flow.previousBars.reduce((x, y) => x + y, 0n)).toBe(flow.previous);
    const html = homeHtml({ rows, transit: undefined, now: NOW, period: '7d' });
    expect(html).toContain('9 Dec until 00:13: 2.00 USDC');
    expect(html).toContain('class="prev"');
    expect(html).toContain('down 100%');
  });

  it("gives an hour that has not come yet yesterday's true figure and none for today", () => {
    const rows = rowsOf([paid(MIDNIGHT - 3600, 30_000_000n), paid(NOW - 100, 10_000_000n)]);
    const html = homeHtml({ rows, transit: undefined, now: NOW, period: 'today' });
    expect(html).toContain('data-tip="15 Dec, 23:00: 3.00 USDC"');
    expect(html).toContain('data-tip="16 Dec, 00:00: 1.00 USDC&#10;15 Dec, 00:00 until 00:13: 0.00 USDC"');
    expect(html).not.toContain('16 Dec, 23:00');
  });

  it('draws the previous period as pale bars, with both figures in the tip and label', () => {
    const rows = rowsOf([paid(NOW - 100, 15_000_000n), paid(NOW - 100 - 7 * DAY, 110_000_000n)]);
    const flow = inflow(rows, NOW, '7d');
    expect(flow.previousBars.reduce((a, b) => a + b, 0n)).toBe(flow.previous);
    const html = homeHtml({ rows, transit: undefined, now: NOW, period: '7d' });
    expect(html.match(/class="prev"/g)).toHaveLength(1);
    expect(html).toContain('data-tip="16 Dec: 1.50 USDC&#10;9 Dec until 00:13: 11.00 USDC"');
    expect(html).toContain('tabindex="0" role="img" aria-label="16 Dec: 1.50 USDC, 9 Dec until 00:13: 11.00 USDC"');
    expect(html).toContain('<span>15</span><span>10</span><span>5</span><span>0</span>');
    expect(html).toContain(
      'class="badge chg" title="Against the previous 7 days, to this time">down 86%<span class="sr"> against the previous 7 days, to this time</span>',
    );
  });
});

describe('saved data window', () => {
  it('counts from the date of the saved data, not from today', () => {
    const rows = rowsOf([paid(NOW - 10, 30_000_000n), paid(MIDNIGHT - 3 * DAY, 10_000_000n)]);
    const later = NOW + 3 * DAY;
    expect(homeHtml({ rows, transit: undefined, now: later, period: '3d', offline: true, saved: NOW })).toContain(
      '1 arrival, 14 to 16 Dec</div>',
    );
    expect(homeHtml({ rows, transit: undefined, now: later, period: '3d' })).toContain(
      '0 arrivals in the last 3 days</div>',
    );
  });
});

describe('unmatched figures', () => {
  const arrived = NOW - 5000;
  const refunded = (after: number) =>
    stray({ ledgerTime: arrived }, { kind: 'refund', txHash: 'f'.repeat(64), at: arrived + after });
  const open = stray({ ledgerTime: arrived });
  const figures = (...items: DeskItem[]) => unmatchedFigures(rowsOf(items), NOW, '7d');

  it('gives one settled deposit its own time', () => {
    expect(figures(refunded(720))).toMatchObject({ settled: 1, median: 720 });
  });

  it('takes the middle of the two middle times of an even count', () => {
    expect(figures(refunded(900), refunded(60), refunded(300), refunded(120)).median).toBe(210);
  });

  it('counts open deposits in the share and not in the median', () => {
    expect(figures(refunded(600), open, paid(arrived, 10_000_000n), paid(arrived, 10_000_000n))).toEqual({
      arrivals: 4,
      unmatched: 2,
      percent: 50,
      settled: 1,
      median: 600,
    });
  });

  it('times a deposit released after a credit to the credit', () => {
    const released = stray(
      { ledgerTime: arrived },
      {
        kind: 'release',
        txHash: 'e'.repeat(64),
        creditTx: 'b'.repeat(64),
        creditAt: arrived + 240,
        customerId: '43',
        at: arrived + 4000,
      },
    );
    expect(figures(released)).toMatchObject({ unmatched: 1, settled: 1, median: 240 });
  });

  it('times a deposit released without a credit to the release', () => {
    const released = stray({ ledgerTime: arrived }, { kind: 'release', txHash: 'e'.repeat(64), at: arrived + 80 });
    expect(figures(released, refunded(720))).toMatchObject({ unmatched: 2, settled: 2, median: 400 });
  });

  it('counts a direct transfer to a customer, and the caption does not deny it', () => {
    const muxed = {
      ...plain({ sourceChain: 'stellar', ledgerTime: NOW - 50, amount: 100_000_000n }),
      status: 'paid',
      customerId: 43n,
      customer: 'Bob GmbH',
      via: 'muxed',
    } as unknown as DeskItem;
    const rows = rowsOf([muxed]);
    expect(inflow(rows, NOW, '7d').total).toBe(100_000_000n);
    expect(homeHtml({ rows, transit: undefined, now: NOW, period: '7d' })).not.toContain('Direct transfers');
  });

  it('times a named direct transfer that was paid out to the payout', () => {
    const paidOut = plain(
      { sourceChain: 'stellar', hookCustomerId: 999n, ledgerTime: arrived },
      { kind: 'payout', txHash: 'f'.repeat(64), at: arrived + 600, amount: 1_000_000n },
    );
    expect(figures(paidOut)).toMatchObject({ arrivals: 1, unmatched: 1, settled: 1, median: 600 });
  });

  it('counts a deposit settled at an unknown time as settled, not in the median', () => {
    const timeless = stray({ ledgerTime: arrived }, { kind: 'refund', txHash: 'f'.repeat(64) });
    const released = stray(
      { ledgerTime: arrived },
      { kind: 'release', txHash: 'e'.repeat(64), creditTx: 'b'.repeat(64), customerId: '43', at: arrived + 4000 },
    );
    expect(figures(timeless, released)).toMatchObject({ unmatched: 2, settled: 2, median: undefined });
    expect(homeHtml({ rows: rowsOf([timeless, open]), transit: undefined, now: NOW, period: '7d' })).toContain(
      '<b>Time unknown, 1 of 2 settled</b>',
    );
  });

  it('says how many of the unmatched deposits have settled', () => {
    expect(homeHtml({ rows: rowsOf([refunded(95), open]), transit: undefined, now: NOW, period: '7d' })).toContain(
      '<b>1 min, 1 of 2 settled</b>',
    );
  });

  it('rounds a share to none or all only when it is', () => {
    const many = (n: number) => Array.from({ length: n }, () => paid(arrived, 10_000_000n));
    const html = (strays: number, matched: number) =>
      homeHtml({
        rows: rowsOf([...Array.from({ length: strays }, () => open), ...many(matched)]),
        transit: undefined,
        now: NOW,
        period: '7d',
      });
    expect(html(1, 299)).toContain('<b>1 deposit, under 1% of arrivals</b>');
    expect(html(299, 1)).toContain('<b>299 deposits, over 99% of arrivals</b>');
    expect(html(0, 1)).toContain('<b>0 deposits, 0% of arrivals</b>');
    expect(html(1, 0)).toContain('<b>1 deposit, 100% of arrivals</b>');
  });

  it('takes only deposits that arrived in the period', () => {
    const early = stray({ ledgerTime: MIDNIGHT - 3600 }, { kind: 'refund', txHash: 'f'.repeat(64), at: MIDNIGHT + 10 });
    expect(unmatchedFigures(rowsOf([early]), NOW, 'today')).toMatchObject({ arrivals: 0, percent: undefined });
    expect(unmatchedFigures(rowsOf([early]), NOW, '3d')).toMatchObject({ arrivals: 1, settled: 1 });
  });

  it('writes both figures on Home', () => {
    const html = homeHtml({
      rows: rowsOf([refunded(720), paid(arrived, 10_000_000n)]),
      transit: undefined,
      now: NOW,
      period: '7d',
    });
    expect(html).toContain('<b>12 min, 1 of 1 settled</b>');
    expect(html).toContain('<b>1 deposit, 50% of arrivals</b>');
  });

  it('says when none settled and shows no percent without deposits', () => {
    const html = homeHtml({
      rows: rowsOf([paid(MIDNIGHT - 30 * DAY, 10_000_000n)]),
      transit: undefined,
      now: NOW,
      period: '7d',
    });
    expect(html).toContain('<b>None settled in this period</b>');
    expect(html).toContain('<b>0 deposits</b>');
  });

  it('holds both figures back while the live read runs', () => {
    const html = homeHtml({
      rows: rowsOf([refunded(720)]),
      transit: undefined,
      now: NOW,
      period: '7d',
      offline: false,
      saved: NOW,
    });
    expect(html).toContain('Median time to settle</div><b>&nbsp;</b>');
    expect(html).not.toContain('12 min');
  });
});

describe('route health', () => {
  it('says it is still checking while a source network read runs', () => {
    expect(routes(rowsOf([]), undefined, NOW)[0]?.state).toBe('wait');
    expect(homeHtml({ rows: [], transit: undefined, now: NOW, period: '7d' })).toContain(
      '<span class="sr">Still checking</span>',
    );
  });

  const rows = rowsOf([paid(NOW - 100, 10_000_000n)]);

  it('says when the source networks were read, on the in-transit card and Route health', () => {
    const html = homeHtml({ rows, transit: { burns: [], failed: [], at: NOW }, now: NOW, period: '7d' });
    expect(html.match(/As of 00:13 UTC/g)).toHaveLength(2);
  });

  it('shows the last delivery without a state word before the live read', () => {
    const stellar = routes(rows, undefined, NOW, true)[5];
    expect([stellar?.state, stellar?.time]).toEqual(['wait', '1 min ago']);
  });

  it('gives each route its state, and Delayed with how long', () => {
    const late = routes(rows, { burns: [burn(0, NOW - 4140)], failed: [6] }, NOW);
    expect(late.map((r) => [r.name, r.state])).toEqual([
      ['Ethereum Sepolia', 'warn'],
      ['Base Sepolia', 'none'],
      ['Arbitrum Sepolia', 'empty'],
      ['OP Sepolia', 'empty'],
      ['Avalanche Fuji', 'empty'],
      ['Stellar', 'ok'],
    ]);
    expect(late[0]?.time).toBe('1 h 9 min waiting');
  });

  it('shows no prose about how the transit read works', () => {
    const html = homeHtml({ rows, transit: { burns: [], failed: [] }, now: NOW, period: '7d' });
    expect(html).not.toContain('Only the last');
  });

  it('says the live read failed, not that nothing was delivered, for a network that could not be read', () => {
    const failed = routes(rowsOf([]), { burns: [], failed: [0, 6] }, NOW);
    expect(failed.slice(0, 2).map((route) => [route.state, route.time])).toEqual([
      ['none', ''],
      ['none', ''],
    ]);
  });

  it('draws no route state when the whole live read failed', () => {
    expect(homeHtml({ rows, transit: { burns: [], failed: [] }, now: NOW, period: '7d', offline: true })).not.toContain(
      '>Quiet<',
    );
  });

  it('says Working only for a delivery within a day, and Quiet with its age for an older one', () => {
    const old = routes(rowsOf([paid(NOW - 3 * DAY, 10_000_000n)]), { burns: [], failed: [] }, NOW);
    expect(old[0]?.state).toBe('idle');
    expect(old[0]?.time).toBe('3 days ago');
    const html = homeHtml({
      rows: rowsOf([paid(NOW - 3 * DAY, 10_000_000n)]),
      transit: { burns: [], failed: [] },
      now: NOW,
      period: '7d',
    });
    expect(html).not.toContain('Operational');
    expect(html).toContain('>Quiet</span><span class="when">3 days ago</span>');
    expect(html).not.toContain('Last delivery');
    expect(html.match(/Quiet: none in that time/g)).toHaveLength(1);
    const fresh = routes(rows, { burns: [], failed: [] }, NOW);
    expect(fresh[5]?.state).toBe('ok');
    expect(homeHtml({ rows, transit: { burns: [], failed: [] }, now: NOW, period: '7d' })).toContain('Working</span>');
  });

  it('shows the Try it panel with three numbered steps only when asked', () => {
    const rows = rowsOf([paid(NOW - 100, 10_000_000n)]);
    const html = homeHtml({ rows, transit: undefined, now: NOW, period: '7d', offline: false, guide: [] });
    expect(html).toContain('aria-label="Try it"');
    expect(html).toContain('data-try-dismiss');
    expect(html).toContain('href="#i-cross"');
    expect(html).toContain('0 of 3');
    expect(
      html.match(/<b>(Send a test payment|Settle it in Test mode|Open a pay page)<\/b><(button|a) class="btn"/g),
    ).toHaveLength(3);
    expect(homeHtml({ rows, transit: undefined, now: NOW, period: '7d' })).not.toContain('Try it');
    const one = homeHtml({ rows, transit: undefined, now: NOW, period: '7d', offline: false, guide: ['send'] });
    expect(one).toContain('1 of 3');
    expect(one.match(/<li class="done">/g)).toHaveLength(1);
    expect(one).toContain('Send a test payment<span class="sr">, done</span>');
  });

  it('keeps a step done once seen, and reads the pay page step from its saved session', () => {
    const kept = new Map<string, string>();
    const store = fakeStorage(kept);
    expect(tryDone(store, [])).toEqual([]);
    expect(tryDone(store, [], 'send')).toEqual(['send']);
    expect(tryDone(store, [sessionKey('C', '43', '2')])).toEqual(['send', 'pay']);
    expect(tryDone(store, [], 'settle')).toEqual(['send', 'settle', 'pay']);
    expect(kept.get(TRY_DONE_KEY)).toBe('send,settle,pay');
  });

  it('writes the ticks only when they change, and survives full storage', () => {
    let writes = 0;
    const store = {
      getItem: () => 'send',
      setItem: () => {
        writes += 1;
        throw new Error('full');
      },
    };
    expect(tryDone(store, [], 'send')).toEqual(['send']);
    expect(writes).toBe(0);
    expect(tryDone(store, [], 'settle')).toEqual(['send', 'settle']);
  });

  it('marks only a payment that lands after the first live read, for two seconds', () => {
    const track = landingTracker();
    const first = rowsOf([paid(NOW - 100, 10_000_000n)]);
    const next = rowsOf([paid(NOW - 100, 10_000_000n), stray({ ledgerTime: NOW - 10, txHash: 'ee'.repeat(32) })]);
    expect(track(next, false, 0).size).toBe(0);
    expect(track(first, true, 0).size).toBe(0);
    const fresh = track(next, true, 1000);
    expect([...fresh]).toEqual([['ee'.repeat(32), 0]]);
    expect(homeHtml({ rows: next, transit: undefined, now: NOW, period: '7d', offline: false, fresh })).toContain(
      '<tr class="landed" style="--since:-0ms">',
    );
    expect(track(next, true, 2999).size).toBe(1);
    expect(track(next, true, 3000).size).toBe(0);
  });

  it('waits, not No data, for the networks while the source chains are unread, and says No data once the read failed', () => {
    expect(routes(rows, undefined, NOW).map((r) => r.state)).toEqual(['wait', 'wait', 'wait', 'wait', 'wait', 'ok']);
    expect(routes(rows, { burns: [], failed: [0, 6, 3, 2, 1] }, NOW).filter((r) => r.state === 'none')).toHaveLength(5);
  });

  it('takes the Stellar last delivery from the latest arrival on any route', () => {
    const base = plain(
      { ledgerTime: NOW - 600, amount: 5_000_000n, sourceChain: 6 },
      { kind: 'credit', txHash: 'bb'.repeat(32), customerId: '7' },
    );
    const stellar = routes(rowsOf([base, paid(NOW - 3 * DAY, 10_000_000n)]), { burns: [], failed: [] }, NOW).find(
      (route) => route.name === 'Stellar',
    );
    expect(stellar?.time).toBe('10 min ago');
  });

  it('gives each Review button its own deposit', () => {
    const open = [1, 2].map(
      (n) => stray({ ledgerTime: NOW - n * 1000, amount: 1_000_000n, txHash: String(n).repeat(64) }) as DeskItem,
    );
    const html = homeHtml({ rows: rowsOf(open), transit: undefined, now: NOW, period: '7d' });
    const tx = [...html.matchAll(/data-review="([^"]+)"/g)].map((m) => m[1]);
    expect(tx).toHaveLength(2);
    expect(new Set(tx).size).toBe(2);
  });

  it('shows a zero figure for In transit when nothing is on its way, and never the Idle strip', () => {
    const empty = homeHtml({
      rows: rowsOf([paid(NOW - 100, 10_000_000n)]),
      transit: { burns: [], failed: [] },
      now: NOW,
      period: '7d',
    });
    expect(empty).not.toContain('strip idle');
    expect(empty.slice(empty.indexOf('aria-label="In transit"'), empty.indexOf('class="hgrid"'))).toMatch(
      /class="kpi-v"><span title="0\.00">0\.00<\/span>/,
    );
  });

  it('says No deliveries, not No data, when a read worked and found nothing', () => {
    const html = homeHtml({ rows: rowsOf([]), transit: { burns: [], failed: [] }, now: NOW, period: '7d' });
    expect(html).toContain('No deliveries</span>');
    expect(html).not.toContain('No data');
  });
});

describe('the spoken delay', () => {
  it('says a route once when it becomes delayed, and again only after it cleared', () => {
    const say = delayedNews();
    const late = rowsOf([], { burns: [burn(0, NOW - 4140)], failed: [] });
    expect(say(late)).toBe('Ethereum Sepolia delayed.');
    expect(say(late)).toBeUndefined();
    expect(say([])).toBe('');
    expect(say(late)).toBe('Ethereum Sepolia delayed.');
  });

  it('does not repeat a route whose read failed in between', () => {
    const say = delayedNews();
    const late = rowsOf([], { burns: [burn(0, NOW - 4140)], failed: [] });
    say(late);
    expect(say([], [0])).toBe('');
    expect(say(late)).toBeUndefined();
  });
});

describe('home page', () => {
  const open = stray({ ledgerTime: NOW - 2 * DAY - 10 * 3600, amount: 1_100_000n });
  const rows = rowsOf([paid(NOW - 100, 10_000_000n), open], { burns: [burn(0, NOW - 4140)], failed: [] });
  const html = homeHtml({ rows, transit: { burns: [burn(0, NOW - 4140)], failed: [] }, now: NOW, period: '7d' });

  it('shows the balance split, in transit and the delayed banner', () => {
    expect(html).toContain('Treasury balance');
    expect(html).toContain('Matched <b>');
    expect(html).toContain('1 payment from other networks, 1 delayed');
    expect(html).toContain('<b>Ethereum Sepolia delayed 1 h 9 min.</b>');
    expect(html).not.toContain('<div class="res warn fault" role="status">');
    expect(html).toContain('Most take under 30 min. Check yours in Find a deposit.');
    expect(html).toContain('>6.50');
    expect(html).toContain('for Customer 7 is waiting.');
  });

  it('lists the oldest unmatched deposit with its age and a Review button', () => {
    expect(html).toContain('2 days 10 hours');
    expect(html).toContain('>Review</button>');
  });

  it('words the oldest unmatched reason plainly', () => {
    const unknown = stray({ hookCustomerId: 999n, amount: 20_000_000n });
    const html = homeHtml({
      rows: rowsOf([paid(NOW - 100, 10_000_000n), unknown]),
      transit: undefined,
      now: NOW,
      period: '7d',
    });
    expect(html).toContain('Unknown customer ID 999');
    expect(html).not.toContain('was never issued');
  });

  it('keeps the word stray out of the page', () => {
    expect(html.replace(/<[^>]*>/g, '').toLowerCase()).not.toContain('stray');
  });

  it('shows only route health and a pay page link when nothing has arrived', () => {
    const empty = homeHtml({ rows: [], transit: undefined, now: NOW, period: '7d' });
    expect(empty).toContain('No deposits yet.');
    expect(empty).toContain('Route health');
    expect(empty).not.toContain('Recent payments');
  });

  it('does not say there are no deposits while the read still runs', () => {
    expect(
      homeHtml({ rows: [], transit: undefined, now: NOW, period: '7d', offline: false, saved: NOW }),
    ).not.toContain('No deposits yet.');
  });

  it('does not say there are no deposits when the read failed', () => {
    expect(homeHtml({ rows: [], transit: undefined, now: NOW, period: '7d', offline: true })).not.toContain(
      'No deposits yet.',
    );
  });

  it('keeps refunds and unrecorded receipts off the inflow card, since Payments reconciles them', () => {
    const refunded = stray({ ledgerTime: NOW - 50, amount: 30_000_000n }, { kind: 'refund', txHash: 'aa'.repeat(32) });
    const html = homeHtml({
      rows: rowsOf([paid(NOW - 100, 10_000_000n), refunded]),
      transit: undefined,
      now: NOW,
      period: '7d',
    });
    expect(html).not.toContain('refunded, released or paid out');
  });

  it('keeps a payout out of the inflow', () => {
    const payout = plain(
      { ledgerTime: NOW - 50, amount: 40_000_000n },
      { kind: 'payout', txHash: 'bb'.repeat(32), amount: 5_000_000n },
    );
    const html = homeHtml({
      rows: rowsOf([paid(NOW - 100, 10_000_000n), payout]),
      transit: undefined,
      now: NOW,
      period: '7d',
    });
    expect(html).toContain('<div class="kpi-c key">1 arrival in the last 7 days</div>');
    expect(html).toContain(
      'Paid and unmatched arrivals. Transfers with no payment record and payouts are not counted.',
    );
  });

  it('leaves a plain transfer to the treasury out of the count and the total', () => {
    const html = homeHtml({
      rows: rowsOf([paid(NOW - 100, 10_000_000n), plain({ ledgerTime: NOW - 50, amount: 40_000_000n })]),
      transit: undefined,
      now: NOW,
      period: '7d',
    });
    expect(html).toContain('1 arrival in the last 7 days');
    expect(html).toContain('Transfers with no payment record and payouts');
  });

  it('reports the last deposit arrival, not the payout time, as the last delivery', () => {
    const payout = plain(
      { ledgerTime: NOW - 600, amount: 5_000_000n },
      { kind: 'payout', txHash: 'bb'.repeat(32), amount: 5_000_000n, at: NOW - 60 },
    );
    const text = routes(rowsOf([payout]), { burns: [], failed: [] }, NOW)
      .map((route) => route.time)
      .join(' ');
    expect(text).toContain('10 min ago');
    expect(text).not.toMatch(/(^| )1 min ago/);
  });

  it('says the books agree only when they equal the chain balance, otherwise shows both and the gap', () => {
    const rows = rowsOf([paid(NOW - 100, 10_000_000n)]);
    const on = (...balances: bigint[]) => balances.map((balance, i) => ({ treasury: `C${String(i)}`, balance }));
    expect(
      homeHtml({ rows, transit: undefined, now: NOW, period: '7d', offline: false, chain: on(10_000_000n) }),
    ).toContain('Matches the balance held on Stellar.');
    expect(
      homeHtml({ rows, transit: undefined, now: NOW, period: '7d', offline: false, chain: on(6_000_000n, 4_000_000n) }),
    ).toContain('Matches the balance held on Stellar.');
    const off = homeHtml({ rows, transit: undefined, now: NOW, period: '7d', offline: false, chain: on(8_500_000n) });
    expect(off).not.toContain('Matches the balance');
    expect(off).toContain(
      'Our records show <span title="1.00">1.00</span> USDC, Stellar holds <span title="0.85">0.85</span> USDC, difference <span title="0.15">0.15</span> USDC.',
    );
    expect(
      homeHtml({
        rows,
        transit: undefined,
        now: NOW,
        period: '7d',
        offline: false,
        chain: [{ treasury: 'C0', balance: 12_000_000n }],
      }),
    ).toContain('difference −');
    expect(homeHtml({ rows, transit: undefined, now: NOW, period: '7d' })).not.toContain('Matches the balance');
  });

  it('words a difference neutrally when some older payments can no longer be read', () => {
    const rows = rowsOf([paid(NOW - 100, 10_000_000n)]);
    const unread = (balance: bigint, stretch = true): string =>
      homeHtml({
        rows,
        transit: undefined,
        now: NOW,
        period: '7d',
        offline: false,
        chain: [{ treasury: 'C0', balance }],
        unread: stretch,
      });
    expect(unread(12_000_000n)).toContain(
      '<div class="kpi-c recon">This page can no longer read some older payments. ' +
        'Stellar holds <span title="0.20">0.20</span> USDC more than it shows.</div>',
    );
    expect(unread(8_500_000n)).toContain('<span title="0.15">0.15</span> USDC less than it shows.');
    expect(unread(12_000_000n)).not.toContain('recon bad');
    expect(unread(10_000_000n)).toContain('Matches the balance held on Stellar.');
    expect(unread(12_000_000n, false)).toContain('recon bad');
  });

  it('claims no match with the chain while offline', () => {
    const rows = rowsOf([paid(NOW - 100, 10_000_000n)]);
    const held = [{ treasury: 'C0', balance: 10_000_000n }];
    expect(homeHtml({ rows, transit: undefined, now: NOW, period: '7d', offline: true, chain: held })).not.toContain(
      'Matches the balance',
    );
  });

  it('still shows what else moved the balance when nothing is matched or unmatched', () => {
    const rows = rowsOf([
      stray(
        { ledgerTime: NOW - 100, amount: 5_000_000n },
        { kind: 'payout', txHash: 'cc'.repeat(32), amount: 2_000_000n },
      ),
    ]);
    const html = homeHtml({ rows, transit: undefined, now: NOW, period: '7d' });
    expect(html).toContain('<span>Other <b>');
    expect(html).not.toContain('split-bar');
  });

  it('draws no empty grid when there is nothing to put in it', () => {
    expect(homeHtml({ rows: [], transit: undefined, now: NOW, period: '7d', offline: true })).not.toContain(
      'class="hgrid',
    );
  });

  it('draws no bar for an empty day or hour', () => {
    const html = homeHtml({ rows: rowsOf([paid(NOW - 100, 10_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(html.match(/class="bar"/g)).toHaveLength(1);
    expect(html.match(/class="bk" data-tip/g)).toHaveLength(7);
  });

  it('gives every bar a hover tip with its date and amount', () => {
    const html = homeHtml({ rows: rowsOf([paid(NOW - 100, 15_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(html).toContain('data-tip="16 Dec: 1.50 USDC&#10;9 Dec until 00:13: 0.00 USDC"');
    expect(html).toContain('data-tip="10 Dec: 0.00 USDC&#10;3 Dec: 0.00 USDC"');
    expect(
      homeHtml({ rows: rowsOf([paid(NOW - 100, 15_000_000n)]), transit: undefined, now: NOW, period: 'today' }),
    ).toContain('data-tip="15 Dec, 01:00: 0.00 USDC"');
  });

  it('shows time and network under the customer in recent payments, for the phone', () => {
    const html = homeHtml({ rows: rowsOf([paid(NOW - 100, 10_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(html).toMatch(
      /<td>Bob GmbH <span class="muted">Customer 7<\/span><div class="show-sm muted sm">[^<]+, Ethereum Sepolia<\/div><\/td>/,
    );
  });

  it('says once that a read failed, and drops what only the live read knows', () => {
    const rows = rowsOf([paid(NOW - 100, 10_000_000n)]);
    const html = homeHtml({
      rows,
      transit: undefined,
      now: NOW,
      period: '7d',
      offline: true,
      saved: NOW - DAY,
      guide: [],
    });
    expect(html).not.toContain('In transit');
    expect(html).not.toContain('Route health');
    expect(html).not.toContain('class="asof"');
    expect(html).not.toContain('live read failed');
    expect(html).toContain('data-try-send>');
    expect(html).not.toContain('class="strip stale"');
  });

  it('names the window by its dates when the data is saved and the read failed', () => {
    const rows = rowsOf([paid(NOW - DAY, 30_000_000n), paid(MIDNIGHT - 4 * DAY, 10_000_000n)]);
    const offline = (period: 'today' | '3d') =>
      homeHtml({ rows, transit: undefined, now: NOW, period, offline: true, saved: NOW - DAY });
    expect(offline('3d')).toContain('1 arrival, 13 to 15 Dec</div>');
    expect(offline('3d')).toContain('>up 200%<span');
    expect(offline('today')).toContain('1 arrival on 15 Dec');
    expect(offline('today')).toContain('Day before until');
  });

  it('holds saved figures back while they update, so none of them swaps or moves the page', () => {
    const rows = rowsOf([paid(NOW - DAY, 30_000_000n)]);
    const saved = homeHtml({ rows, transit: undefined, now: NOW, period: '7d', offline: false, saved: NOW - DAY });
    expect(saved).toContain('class="strip stale"');
    expect(saved).toContain('<div class="kpi-c recon"><span class="asof">As of 15 Dec, 00:13 UTC</span></div>');
    expect(saved).toContain('<div class="kpi-c">&nbsp;</div>');
    expect(saved).not.toContain('arrival in the last');
  });

  it('draws no treasury split while there is nothing to split', () => {
    const refunded = stray({ ledgerTime: NOW - 50, amount: 30_000_000n }, { kind: 'refund', txHash: 'aa'.repeat(32) });
    const html = homeHtml({ rows: rowsOf([refunded]), transit: undefined, now: NOW, period: '7d' });
    expect(html).toContain('Treasury balance');
    expect(html).not.toContain('split-bar');
  });

  it('says there is nothing in an empty chart, with the last payment', () => {
    const html = homeHtml({
      rows: rowsOf([paid(NOW - 2 * DAY, 10_000_000n)]),
      transit: undefined,
      now: NOW,
      period: 'today',
    });
    expect(html).toContain('No payments yet today. Last one <a href="#payments" data-go="payments">14 Dec, 00:13</a>.');
    expect(html).not.toContain('class="bk"');
    expect(html).not.toContain('<span>0</span>');
  });

  it('gives each bar with money a tip the keyboard reaches, set above its own bar', () => {
    const html = homeHtml({ rows: rowsOf([paid(NOW - 100, 15_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(html).toContain(
      'tabindex="0" role="img" aria-label="16 Dec: 1.50 USDC, 9 Dec until 00:13: 0.00 USDC" style="--h:100%"',
    );
  });

  it('shows the visitor own test payment as one row linked to Test mode', () => {
    const row = (arrived: boolean, late = false) =>
      homeHtml({
        rows: rowsOf([]),
        transit: undefined,
        now: NOW,
        period: '7d',
        offline: false,
        mine: {
          txHash: 'ab',
          amount: '0.9999',
          arrived,
          late,
        },
      });
    expect(row(false)).toContain('Your test payment, in transit.</b> 1.00 USDC.');
    expect(row(false, true)).toContain('Your test payment is taking longer than usual.</b>');
    expect(row(true)).toContain('Your test payment has arrived.');
    expect(row(true).match(/data-go="sandbox">View in Test mode/g)).toHaveLength(1);
    expect(homeHtml({ rows: rowsOf([]), transit: undefined, now: NOW, period: '7d' })).not.toContain(
      'Your test payment',
    );
  });

  it('states the problem and the answer first, with one main action and quiet links', () => {
    const html = introHtml(true);
    expect(html).toContain('typed 443 instead of 43');
    expect(html).toContain(
      'It happens with real money too: a payment to an exchange with one digit too many in its customer number',
    );
    expect(html).toContain('/tx/7f0210362e79eb29421e775b8cef7e977bbe36c7fd9e60834a29b3b2e6686e28"');
    expect(html).toContain('came back 35 hours later</a>.');
    expect(html).toContain('suggests a credit only on strong evidence.');
    expect(html).toContain('Unmatched money in the main treasury waits for a person’s approval.');
    expect(html).not.toContain('before anything moves');
    expect(html).not.toContain('names an owner');
    expect(html.match(/btn primary/g)).toHaveLength(1);
    expect(html).toContain('data-go="sandbox" data-waiting>Open Test mode<');
    expect(html).toContain('href="inflowtrace-demo.mp4"');
    expect(html).toContain('href="https://github.com/Aureliolo/inflowtrace"');
    expect(introHtml(false)).not.toContain('Open Test mode');
  });

  it('opens on the balance, with no marketing banner', () => {
    const html = homeHtml({ rows: rowsOf([paid(NOW - 100, 10_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(html.startsWith('<div class="strip" role="group"')).toBe(true);
    expect(html).not.toContain('class="pitch"');
  });

  it('shows an oldest unmatched amount under the minimum with four decimals', () => {
    const dust = stray({ ledgerTime: NOW - 600, amount: 9_999_000n, hookCustomerId: 7n });
    expect(homeHtml({ rows: rowsOf([dust]), transit: undefined, now: NOW, period: '7d' })).toContain('0.9999 USDC');
  });

  it('writes ages the way the desk reads them', () => {
    expect([ageText(45), ageText(86_400), ageText(90_000), ageText(4140), ageText(600)]).toEqual([
      'under 1 min',
      '1 day',
      '1 day 1 hour',
      '1 h 9 min',
      '10 min',
    ]);
  });

  it('shows the trend against a previous period that had nothing', () => {
    const solo = homeHtml({ rows: rowsOf([paid(NOW - 100, 10_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(solo).toContain('<div class="kpi-c key">1 arrival in the last 7 days</div>');
    expect(solo).toContain('<div class="kpi-h key was">Previous 7 days, to this time</div>');
    expect(solo).toContain('<b><span title="0.00">0.00</span> USDC</b>');
    expect(solo).not.toContain('up from');
    const more = homeHtml({
      rows: rowsOf([paid(NOW - 10, 30_000_000n), paid(MIDNIGHT - 3 * DAY, 10_000_000n)]),
      transit: undefined,
      now: NOW,
      period: '3d',
    });
    expect(more).toContain('1 arrival in the last 3 days</div>');
    expect(more).toContain('>up 200%<span');
  });
});

describe('loading state', () => {
  it('paints a skeleton, not No data or a dash or a zero, for what the source read has not told yet', () => {
    const html = homeHtml({ rows: rowsOf([paid(NOW - 100, 10_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(html).not.toContain('—');
    expect(html).toContain('class="skel"');
  });

  it('paints the same skeleton rows in every list view while the live read runs', () => {
    const html = listLoadingHtml();
    expect(html.match(/class="skel"/g)).toHaveLength(4);
    expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/\d/);
  });

  it('paints skeletons and no figure while the live read runs', () => {
    const html = homeLoadingHtml();
    expect(html).toContain('class="strip" role="group" aria-label="Treasury summary"');
    expect(html).toContain('class="skel"');
    expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/\d/);
    expect(html).not.toContain('Updated');
  });
});
