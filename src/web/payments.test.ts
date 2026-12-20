import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDeposits } from '../recovery/load.ts';
import { arrange } from './desk-model.ts';
import { inflow } from './home.ts';
import type { DeskItem } from '../demo/demo.ts';
import { filterPayments, freshPayments, paymentRows, paymentsCsv, paymentsHtml, totals, type PaymentRow } from './payments.ts';
import { config, stray } from './testing.ts';
import type { Transit } from './transit.ts';

const T = 1797333998;
const paid = (time: number, amount: bigint): DeskItem => ({ ...stray({ ledgerTime: time, amount }), status: 'paid', customerId: 7n, customer: 'Bob GmbH', via: 'hook' }) as unknown as DeskItem;
const refunded = stray({ ledgerTime: T - 50, amount: 3_000_000n }, { kind: 'refund', txHash: 'aa'.repeat(32) });
const credited = stray({ ledgerTime: T - 60, amount: 4_000_000n, hookCustomerId: 43n }, { kind: 'credit', txHash: 'bb'.repeat(32), customerId: '43' });
const open = stray({ ledgerTime: T - 10, amount: 2_000_000n, hookCustomerId: 99n });
const burn = (time: number) => ({ tx: `0x${'cd'.repeat(32)}` as const, domain: 0, amount: 5_000_000n, customerId: 7n, time });
const rowsOf = (transit?: Transit) => paymentRows([paid(T - 100, 10_000_000n), refunded, credited, open], config.treasury, config.customers, transit, T);

describe('payment rows', () => {
  it('gives every deposit that reached the treasury its status, newest first', () => {
    expect(rowsOf().map((row) => row.status)).toEqual(['Unmatched', 'Refunded', 'Credited', 'Credited']);
  });

  it('names the customer, or says the id is unknown', () => {
    expect(rowsOf().map((row) => row.customer)).toEqual(['Unknown ID 99', '—', 'Customer 43', 'Customer 7']);
  });

  it('adds burns still on their way as In transit, or Delayed after half an hour', () => {
    const rows = rowsOf({ burns: [burn(T - 60), { ...burn(T - 4000), domain: 6 }], failed: [] });
    expect(rows.filter((row) => row.status === 'In transit' || row.status === 'Delayed').map((row) => row.status)).toEqual(['In transit', 'Delayed']);
  });

  it('splits the balance into credited and unmatched and keeps in transit apart', () => {
    const t = totals(rowsOf({ burns: [burn(T - 60)], failed: [] }));
    expect([t.credited, t.unmatched, t.moving, t.waiting, t.delayed]).toEqual([14_000_000n, 2_000_000n, 50_000_000n, 1, 0]);
  });
});

describe('burn amounts', () => {
  it('scales the six decimals of a burn to the seven of Stellar', () => {
    const [row] = rowsOf({ burns: [{ ...burn(T - 60), amount: 6_500_000n }], failed: [] }).filter((r) => r.status === 'In transit');
    expect(row?.amount).toBe(65_000_000n);
    expect(paymentsHtml(rowsOf({ burns: [{ ...burn(T - 60), amount: 6_500_000n }], failed: [] }))).toContain('6.50');
  });
});

describe('payments filters, paging and export', () => {
  const many = Array.from({ length: 23 }, (_, i): PaymentRow => ({ status: i % 2 === 0 ? 'Credited' : 'Refunded', amount: 10_000_000n, customer: `Customer ${String(i)}`, domain: 'stellar', time: T - i }));

  it('shows ten rows a page with a range and disabled Previous on the first page', () => {
    const html = paymentsHtml(many);
    expect(html.match(/class="xb"/g)).toHaveLength(10);
    expect(html).toContain('Showing 1-10 of 23');
    expect(html).toMatch(/data-ppage="-1" disabled/);
  });

  it('shows the last page and disables Next', () => {
    const html = paymentsHtml(many, { ...freshPayments, page: 2 });
    expect(html.match(/class="xb"/g)).toHaveLength(3);
    expect(html).toContain('Showing 21-23 of 23');
    expect(html).toMatch(/data-ppage="1" disabled/);
  });

  it('filters by status and by search text', () => {
    expect(filterPayments(many, { ...freshPayments, picks: { status: 'Refunded' } }, T)).toHaveLength(11);
    expect(filterPayments(many, { ...freshPayments, query: 'customer 22' }, T)).toHaveLength(1);
  });

  it('exports the screen amount, the exact amount and an ISO date with its time zone', () => {
    const exact: PaymentRow = { status: 'Credited', amount: 14_998_050n, customer: 'Customer 7', domain: 'stellar', time: 1_797_333_998 };
    const [head, line] = paymentsCsv([exact]).split('\n');
    expect(head).toBe('Amount (USDC),Exact amount (USDC),Status,Customer,Sender,Network,Date (ISO 8601, UTC),Stellar transaction');
    expect(line).toBe('1.50,1.499805,Credited,Customer 7,,Stellar,2026-12-15T11:26:38.000Z,');
    expect(paymentsCsv([{ ...exact, amount: 9_999_000n, belowMinimum: true }]).split('\n')[1]).toMatch(/^0\.9999,0\.9999,/);
  });

  it('exports the filtered rows as csv with quoting', () => {
    const csv = paymentsCsv(many.slice(0, 1).map((row) => ({ ...row, customer: 'A, "B"' })));
    expect(csv.split('\n')).toHaveLength(2);
    expect(csv).toContain('"A, ""B"""');
  });
});

describe('payments table', () => {
  it('shows the status badges, a reconciliation line and an expandable row per payment', () => {
    const html = paymentsHtml(rowsOf({ burns: [burn(T - 60)], failed: [] }));
    for (const word of ['Credited', 'Refunded', 'In transit']) expect(html).toContain(`</svg>${word}</span>`);
    expect(html).toContain('href="#unmatched" data-go="unmatched">Unmatched');
    expect(html).toContain('Not yet on Stellar');
    expect(html).toContain('Refund payout');
    expect(html).toMatch(/is credited <b>.*plus unmatched/);
    expect(html.match(/class="xb"/g)).toHaveLength(5);
  });

  it('puts the pager inside the card, shows the Date, Amount, Status and Network chips and the network as plain text', () => {
    const html = paymentsHtml(rowsOf());
    expect(html).toMatch(/<div class="tbl">.*<div class="pg">.*<\/div><\/div>/s);
    for (const id of ['date', 'amount', 'status', 'network']) expect(html).toContain(`data-facet="${id}"`);
    expect(html).not.toContain('class="tag"');
    expect(html).toContain('<td class="hide-sm">Ethereum Sepolia</td>');
    expect(html).not.toMatch(/0x[0-9a-fA-F…]+ \(/);
  });

  it('shows a payout as a negative amount, names what it paid out and mutes the row', () => {
    const payout = stray({ ledgerTime: T - 5, amount: 40_000_000n }, { kind: 'payout', txHash: 'cc'.repeat(32), amount: 20_000_000n });
    const [row] = paymentRows([payout], config.treasury, config.customers, undefined, T);
    expect(row?.customer).toBe('Unrecorded funds paid out');
    const html = paymentsHtml(row ? [row] : []);
    expect(html).toContain('<tr class="out"');
    expect(html).toContain('<span class="num">−<span title="2.00">2.00</span> USDC</span>');
    expect(paymentsCsv(row ? [row] : [])).toContain('\n-2.00,-2.00,Paid out');
  });

  it('records the funds a payout releases as a receipt of their own, newest first', () => {
    const payout = stray({ ledgerTime: T - 5, amount: 5_000_000n }, { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T + 40 });
    const rows = paymentRows([payout], config.treasury, config.customers, undefined, T);
    expect(rows.map((row) => [row.status, row.customer, row.time])).toEqual([['Paid out', 'Unrecorded funds paid out', T + 40], ['Received', 'Received outside a recorded deposit', T - 5]]);
    const t = totals(rows);
    expect([t.other, t.outgoing, t.credited + t.unmatched]).toEqual([5_000_000n, 5_000_000n, 0n]);
    expect(paymentsHtml(rows)).toContain('plus received outside a recorded deposit');
  });

  it('adds up on the recorded snapshot', async () => {
    const held = parseDeposits(readFileSync(new URL('../../docs/desk-snapshot.json', import.meta.url), 'utf8'));
    const now = Math.max(...held.map((d) => d.ledgerTime)) + 3600;
    const rows = paymentRows(await arrange(held, config), config.treasury, config.customers, undefined, now);
    const t = totals(rows);
    const flow = inflow(rows, now, '7d');
    expect(t.other).toBeGreaterThan(0n);
    expect(t.credited + t.unmatched).toBe(t.inflow + t.other - t.outgoing);
    expect(flow.total + flow.other - flow.outgoing).toBe(t.credited + t.unmatched);
    expect(rows.filter((row) => row.time > now - 7 * 86_400 && row.status !== 'Received' && row.status !== 'Paid out')).toHaveLength(rows.length - 2);
  });

  it('shows an amount under the minimum with four decimals and never rounds it up to the minimum', () => {
    const dust = stray({ ledgerTime: T, amount: 9_999_000n, hookCustomerId: 7n });
    const html = paymentsHtml(paymentRows([dust], config.treasury, config.customers, undefined, T));
    expect(html).toContain('<span class="num">0.9999 USDC</span>');
  });

  it('says nothing is in transit instead of a zero amount', () => {
    expect(paymentsHtml(rowsOf())).toContain('Nothing in transit.');
    expect(paymentsHtml(rowsOf())).not.toContain('has not reached');
    expect(paymentsHtml(rowsOf({ burns: [burn(T - 60)], failed: [] }))).toContain('has not reached the treasury');
  });

  it('matches a numeric search to the customer id exactly and hides paging when nothing matches', () => {
    const rows = rowsOf();
    expect(filterPayments(rows, { ...freshPayments, query: '99' }, T).map((row) => row.customer)).toEqual(['Unknown ID 99']);
    expect(filterPayments(rows, { ...freshPayments, query: '9' }, T)).toHaveLength(0);
    const none = paymentsHtml(rows, { ...freshPayments, query: 'zzzz' });
    expect(none).toContain('No payments match');
    expect(none).not.toContain('data-ppage');
  });

  it('keeps a numeric search finding amounts, and ignores leading zeros on an id', () => {
    const rows = rowsOf();
    expect(filterPayments(rows, { ...freshPayments, query: '4' }, T).map((row) => row.amount)).toEqual([4_000_000n]);
    expect(filterPayments(rows, { ...freshPayments, query: '099' }, T).map((row) => row.customer)).toContain('Unknown ID 99');
  });

  it('says so when there are no payments', () => {
    expect(paymentsHtml([])).toContain('No payments yet');
  });
});