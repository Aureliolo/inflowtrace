import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../desk/items.ts';
import {
  ageText,
  delayedNews,
  homeHtml,
  homeLoadingHtml,
  inflow,
  exampleHtml,
  homeHeadHtml,
  landingTracker,
  routes,
} from './home.ts';
import { paymentRows } from './payments.ts';
import { listLoadingHtml } from './shared.ts';
import { config, plain, stray } from './testing.ts';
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
    expect(homeHtml({ rows, transit: undefined, now: NOW, period: '3d' })).toContain(', amount down 92%<span');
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

  it('cuts the previous period at the same time of day', () => {
    const rows = rowsOf([paid(NOW - 100 - 7 * DAY, 20_000_000n), paid(NOW + 3000 - 7 * DAY, 500_000_000n)]);
    expect(inflow(rows, NOW, '7d').previous).toBe(20_000_000n);
  });
});

describe('inflow panel', () => {
  const show = (items: DeskItem[], period: 'today' | '3d' | '7d' = '7d') =>
    homeHtml({ rows: rowsOf(items), transit: undefined, now: NOW, period });

  it('gives one figure with its change, and the previous total as a number', () => {
    const html = show([paid(NOW - 100, 15_000_000n), paid(NOW - 100 - 7 * DAY, 10_000_000n)]);
    expect(html).toContain('<div class="kpi-c">1 arrival, amount up 50%<span class="sr"> against the previous 7 days');
    expect(html).toContain(
      '<div class="kpi-h">Previous 7 days, to this time</div><b><span title="1.00">1.00</span> USDC</b>',
    );
    expect(html).not.toContain('class="prev"');
    expect(html).not.toContain('class="badge chg"');
    expect(html).not.toContain('Median time to settle');
    expect(html).not.toContain('Paid and unmatched arrivals');
  });

  it('writes the amount above each bar with money, and draws none for an empty day', () => {
    const html = show([paid(NOW - 100, 15_000_000n)]);
    expect(html).toContain(
      'data-tip="16 Dec: 1.50 USDC" data-day="16 Dec" tabindex="0" role="img" aria-label="16 Dec: 1.50 USDC" ' +
        'style="--h:100%"><span class="amt" aria-hidden="true">1.50</span>',
    );
    expect(html.match(/class="bk"/g)).toHaveLength(7);
    expect(html.match(/class="bar"/g)).toHaveLength(1);
  });

  it('says a week had nothing, with the last payment, and never down 100%', () => {
    for (const period of ['today', '3d', '7d'] as const) {
      const html = show([paid(NOW - 9 * DAY, 20_000_000n)], period);
      expect(html).toContain(
        '<p class="none">None in the last 7 days. Last payment <a href="#payments" data-go="payments">7 Dec, 00:13 UTC</a>.</p>',
      );
      expect(html).not.toContain('down 100%');
      expect(html).not.toContain('class="bk"');
      expect(html).not.toContain('id="period"');
    }
  });

  it('keeps the period choice when only the chosen days are empty', () => {
    const html = show([paid(NOW - 2 * DAY, 10_000_000n)], 'today');
    expect(html).toContain('id="period"');
    expect(html).toContain(
      'None yet today. Last payment <a href="#payments" data-go="payments">14 Dec, 00:13 UTC</a>.',
    );
  });
});

describe('saved data window', () => {
  it('counts from the date of the saved data, not from today', () => {
    const rows = rowsOf([paid(NOW - 10, 30_000_000n), paid(MIDNIGHT - 3 * DAY, 10_000_000n)]);
    const later = NOW + 3 * DAY;
    expect(homeHtml({ rows, transit: undefined, now: later, period: '3d', offline: true, saved: NOW })).toContain(
      '1 arrival, 14 to 16 Dec, amount up 200%<span',
    );
    expect(homeHtml({ rows, transit: undefined, now: later, period: '3d' })).toContain('None in the last 3 days.');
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

  it('leaves the time to the page header', () => {
    const html = homeHtml({ rows, transit: { burns: [], failed: [], at: NOW }, now: NOW, period: '7d' });
    expect(html).not.toContain('As of');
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
    expect(html.match(/Quiet: no delivery in 24 hours\./g)).toHaveLength(1);
    expect(html).not.toContain('Working:');
    expect(html).toContain('Times show the last delivery to this desk, not Test mode.');
    const fresh = routes(rows, { burns: [], failed: [] }, NOW);
    expect(fresh[5]?.state).toBe('ok');
    expect(homeHtml({ rows, transit: { burns: [], failed: [] }, now: NOW, period: '7d' })).toContain('Working</span>');
  });

  it('folds six quiet routes into one line for a phone, and only then', () => {
    const show = (items: DeskItem[]) =>
      homeHtml({ rows: rowsOf(items), transit: { burns: [], failed: [] }, now: NOW, period: '7d' });
    const old = show(
      [0, 6, 3, 2, 1]
        .map((sourceChain): DeskItem =>
          plain(
            { sourceChain, ledgerTime: NOW - 3 * DAY, txHash: String(sourceChain).repeat(64) },
            { kind: 'credit', txHash: 'bb'.repeat(32), customerId: '7' },
          ),
        )
        .concat(paid(NOW - 3 * DAY, 10_000_000n)),
    );
    expect(show([paid(NOW - 100, 10_000_000n)])).not.toContain('All 6 quiet');
    expect(old).toContain('All 6 quiet');
    expect(old).toContain('<ul class="routes hide-sm">');
  });

  it('hides the fourth and fifth recent payment on a phone', () => {
    const rows = rowsOf([1, 2, 3, 4, 5].map((n) => paid(NOW - n * 100, 10_000_000n)));
    const html = homeHtml({ rows, transit: undefined, now: NOW, period: '7d' });
    expect(html.match(/<tr class="hide-sm">/g)).toHaveLength(2);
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
      /<b><span title="0\.00">0\.00<\/span> <small>USDC<\/small><\/b><\/div>/,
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
    expect(html).toContain('<div class="kpi-c">1 arrival</div>');
  });

  it('leaves a plain transfer to the treasury out of the count and the total', () => {
    const html = homeHtml({
      rows: rowsOf([paid(NOW - 100, 10_000_000n), plain({ ledgerTime: NOW - 50, amount: 40_000_000n })]),
      transit: undefined,
      now: NOW,
      period: '7d',
    });
    expect(html).toContain('<div class="kpi-c">1 arrival</div>');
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
      example: { state: 'failed' },
    });
    expect(html).not.toContain('In transit');
    expect(html).not.toContain('Route health');
    expect(html).not.toContain('class="asof"');
    expect(html).not.toContain('live read failed');
    expect(html).toContain('Could not read Test mode just now.');
    expect(html).not.toContain('class="home-top stale"');
  });

  it('names the window by its dates when the data is saved and the read failed', () => {
    const rows = rowsOf([paid(NOW - DAY, 30_000_000n), paid(MIDNIGHT - 4 * DAY, 10_000_000n)]);
    const offline = (period: 'today' | '3d') =>
      homeHtml({ rows, transit: undefined, now: NOW, period, offline: true, saved: NOW - DAY });
    expect(offline('3d')).toContain('1 arrival, 13 to 15 Dec,');
    expect(offline('3d')).toContain(', amount up 200%<span');
    expect(offline('today')).toContain('1 arrival on 15 Dec');
    expect(offline('today')).toContain('Day before until');
  });

  it('holds saved figures back while they update, so none of them swaps or moves the page', () => {
    const rows = rowsOf([paid(NOW - DAY, 30_000_000n)]);
    const saved = homeHtml({ rows, transit: undefined, now: NOW, period: '7d', offline: false, saved: NOW - DAY });
    expect(saved).toContain('class="home-top stale"');
    expect(saved).toContain('<div class="kpi-c recon"><span class="asof">As of 15 Dec, 00:13 UTC</span></div>');
    expect(saved).toContain('<div class="kpi-c">&nbsp;</div>');
    expect(saved).not.toContain('1 arrival');
    expect(saved).toMatch(/class="ifig"><div><div class="kpi-v"><div class="skel/);
    expect(saved).not.toContain('class="bar"');
  });

  it('draws no treasury split while there is nothing to split', () => {
    const refunded = stray({ ledgerTime: NOW - 50, amount: 30_000_000n }, { kind: 'refund', txHash: 'aa'.repeat(32) });
    const html = homeHtml({ rows: rowsOf([refunded]), transit: undefined, now: NOW, period: '7d' });
    expect(html).toContain('Treasury balance');
    expect(html).not.toContain('split-bar');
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

  it('opens on the title, one plain line, the demo badge and the links', () => {
    const head = homeHeadHtml();
    expect(head).toContain('<h1>Home</h1><span class="badge">Demo business, real testnet payments</span>');
    expect(head).toContain(
      '<p class="lede">Inflowtrace finds Stellar deposits that arrived without a customer ID and checks what the ledger says before you send one back.</p>',
    );
    expect(head).toContain('href="inflowtrace-demo.mp4"');
    expect(head).toContain('href="https://github.com/Aureliolo/inflowtrace"');
    expect(head).toContain('id="updated"');
  });

  it('opens on the balance, with no marketing banner and no Try it card', () => {
    const html = homeHtml({ rows: rowsOf([paid(NOW - 100, 10_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(html.startsWith('<div class="home-top" role="group"')).toBe(true);
    expect(html).not.toContain('class="pitch"');
    expect(html).not.toContain('Try it');
    expect(html).not.toContain('Test mode example');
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

  it('claims no change against a previous period that had nothing', () => {
    const solo = homeHtml({ rows: rowsOf([paid(NOW - 100, 10_000_000n)]), transit: undefined, now: NOW, period: '7d' });
    expect(solo).toContain('<div class="kpi-c">1 arrival</div>');
    expect(solo).toContain('<b><span title="0.00">0.00</span> USDC</b>');
  });
});

describe('the Test mode example', () => {
  const waiting = {
    state: 'waiting',
    tx: 'ab',
    amount: '1.35',
    why: 'Customer ID 443 does not exist.',
    named: '443',
    owner: { name: 'Alice <Ltd>', id: '43', ticks: ['Sent from a known account'] },
  } as const;

  it('shows the waiting deposit, its likely owner and evidence, with one main button', () => {
    const html = exampleHtml(waiting);
    expect(html).toContain('<h2>Wrong customer ID</h2>');
    expect(html).toContain('<b class="amt">1.35 USDC</b> arrived. Customer ID 443 does not exist.');
    expect(html).toContain('Likely <b>Alice &lt;Ltd&gt;</b>, ID 43');
    expect(html).toContain('Sent from a known account</li>');
    expect(html).toContain('data-example>Review in Test mode</button>');
    expect(html.match(/btn primary/g)).toHaveLength(1);
    expect(html).toContain('href="pay.html?id=43&amp;amount=2">Try a 2 USDC top-up</a>');
    expect(html).toContain('data-go="memos">Missing memos on mainnet</a>');
    expect(html).toContain('It is not part of the treasury balance.');
  });

  it('names no owner the desk does not name', () => {
    const { state, tx, amount, why } = waiting;
    const html = exampleHtml({ state, tx, amount, why });
    expect(html).toContain('<h2>Missing customer ID</h2>');
    expect(html).toContain('No owner is suggested yet.');
    expect(html).not.toContain('Likely');
  });

  it('shows the last settled deposit with its transaction and the send button', () => {
    const html = exampleHtml({ state: 'settled', amount: '1.35 USDC', outcome: 'Refunded', url: 'https://x/tx/1' });
    expect(html).toContain('<p class="kpi-v">1.35<small>USDC</small></p><p>Refunded. <a href="https://x/tx/1"');
    expect(html).toContain('class="btn primary" type="button" data-send>Send test payment</button>');
    expect(exampleHtml({ state: 'none' })).toContain('data-send>Send test payment</button>');
    expect(exampleHtml({ state: 'none' })).toContain(
      'press "Send test payment". Each internet connection can send 2 test payments a day.',
    );
    expect(html).toContain('It never counted towards the treasury balance.');
    expect(html).not.toContain('It is not part of');
  });

  it('holds its place while reading, and keeps the buttons when the read failed', () => {
    expect(exampleHtml({ state: 'reading' })).toContain('class="skel"');
    const failed = exampleHtml({ state: 'failed' });
    expect(failed).toContain('Could not read Test mode just now.');
    expect(failed).toContain('data-go="sandbox">Open Test mode</button>');
    expect(failed).toContain('Try a 2 USDC top-up');
  });

  it('sits beside the balance on Home and in the loading page', () => {
    const rows = rowsOf([paid(NOW - 100, 10_000_000n)]);
    const html = homeHtml({ rows, transit: undefined, now: NOW, period: '7d', example: { state: 'none' } });
    expect(html).toContain('aria-label="Test mode example"');
    expect(homeLoadingHtml(true)).toContain('aria-label="Test mode example"');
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
    expect(html).toContain('class="home-top" role="group" aria-label="Treasury summary"');
    expect(html).toContain('class="skel"');
    expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/\d/);
    expect(html).not.toContain('Updated');
  });
});
