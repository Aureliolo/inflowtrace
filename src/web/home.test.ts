import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../demo/demo.ts';
import { ageText, homeHtml, inflow, routes } from './home.ts';
import { paymentRows } from './payments.ts';
import { config, stray } from './testing.ts';
import type { Transit } from './transit.ts';

const DAY = 86_400;
const NOW = 1_797_380_000;
const MIDNIGHT = Math.floor(NOW / DAY) * DAY;
const paid = (time: number, amount: bigint): DeskItem => ({ ...stray({ ledgerTime: time, amount }), status: 'paid', customerId: 7n, customer: 'Bob GmbH', via: 'hook' }) as unknown as DeskItem;
const rowsOf = (items: DeskItem[], transit?: Transit) => paymentRows(items, config.treasury, config.customers, transit, NOW);
const burn = (domain: number, time: number) => ({ tx: `0x${'cd'.repeat(32)}` as const, domain, amount: 6_500_000n, customerId: 7n, time });

describe('inflow', () => {
  const rows = rowsOf([paid(MIDNIGHT + 100, 10_000_000n), paid(MIDNIGHT - 3600, 20_000_000n), paid(MIDNIGHT - 2 * DAY, 40_000_000n)]);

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
    expect(flow.previousLabel).toBe('Previous 7 days');
  });

  it('gives the change against the previous period', () => {
    const more = rowsOf([paid(NOW - 10, 30_000_000n), paid(MIDNIGHT - 3 * DAY, 10_000_000n)]);
    expect(inflow(more, NOW, '3d').change).toBe(200);
  });
});

describe('comparison window', () => {
  it('ends the previous seven days at the same time of day', () => {
    const rows = rowsOf([paid(NOW - 7 * DAY - 3600, 50_000_000n), paid(NOW - 6 * DAY - 3600, 10_000_000n)]);
    expect(inflow(rows, NOW, '7d').previous).toBe(50_000_000n);
    const early = rowsOf([paid(MIDNIGHT - 7 * DAY + 9 * 3600, 50_000_000n)]);
    expect(inflow(early, MIDNIGHT + 3600, '7d').previous).toBe(0n);
  });
});

describe('route health', () => {
  const rows = rowsOf([paid(NOW - 100, 10_000_000n)]);

  it('says Delayed with how long, Operational with the last delivery, and No data where nothing was read', () => {
    const late = routes(rows, { burns: [burn(0, NOW - 4140)], failed: [6] }, NOW);
    expect(late.map((r) => [r.name, r.state])).toEqual([['Ethereum Sepolia', 'warn'], ['Base Sepolia', 'none'], ['Stellar', 'none']]);
    expect(late[0]?.text).toMatch(/^Delayed 1 h 9 min\. Usually clears in 30 min\. /);
  });

  it('says that only the last 40 minutes on Base are read, and says it for no other route', () => {
    const base = routes(rows, { burns: [], failed: [] }, NOW);
    expect(base[1]?.text).toContain('Only the last 40 minutes are read');
    expect(base[0]?.text).not.toContain('Only the last');
    expect(base[2]?.text).not.toContain('Only the last');
  });

  it('has no data for the networks while the source chains are unread', () => {
    expect(routes(rows, undefined, NOW).filter((r) => r.state === 'none')).toHaveLength(3);
  });
});

describe('home page', () => {
  const open = stray({ ledgerTime: NOW - 2 * DAY - 10 * 3600, amount: 1_100_000n });
  const rows = rowsOf([paid(NOW - 100, 10_000_000n), open], { burns: [burn(0, NOW - 4140)], failed: [] });
  const html = homeHtml(rows, { burns: [burn(0, NOW - 4140)], failed: [] }, NOW, '7d');

  it('shows the balance split, in transit and the delayed banner', () => {
    expect(html).toContain('Treasury balance');
    expect(html).toContain('Credited <b>');
    expect(html).toContain('1 payment from other networks, 1 delayed');
    expect(html).toContain('<b>Ethereum Sepolia delayed 1 h 9 min.</b>');
    expect(html).toContain('Usually clears in 30 min.');
    expect(html).toContain('>6.50');
    expect(html).toContain('for Customer 7 is waiting.');
  });

  it('lists the oldest unmatched deposit with its age and a Review button', () => {
    expect(html).toContain('2 days 10 hours');
    expect(html).toContain('>Review</button>');
  });

  it('keeps the word stray out of the page', () => {
    expect(html.replace(/<[^>]*>/g, '').toLowerCase()).not.toContain('stray');
  });

  it('shows only route health and a pay page link when nothing has arrived', () => {
    const empty = homeHtml([], undefined, NOW, '7d');
    expect(empty).toContain('No deposits yet.');
    expect(empty).toContain('Route health');
    expect(empty).not.toContain('Recent payments');
  });

  it('writes ages the way the desk reads them', () => {
    expect([ageText(86_400), ageText(90_000), ageText(4140), ageText(600)]).toEqual(['1 day', '1 day 1 hour', '1 h 9 min', '10 min']);
  });
});
