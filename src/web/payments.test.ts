import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../demo/demo.ts';
import { paymentRows, paymentsHtml, totals } from './payments.ts';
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
    expect([t.credited, t.unmatched, t.moving, t.waiting, t.delayed]).toEqual([14_000_000n, 2_000_000n, 5_000_000n, 1, 0]);
  });
});

describe('payments table', () => {
  it('shows the status badges, a reconciliation line and an expandable row per payment', () => {
    const html = paymentsHtml(rowsOf({ burns: [burn(T - 60)], failed: [] }));
    for (const word of ['Credited', 'Refunded', 'In transit']) expect(html).toContain(`</svg>${word}</span>`);
    expect(html).toContain('href="#strays" data-go="strays">Unmatched');
    expect(html).toContain('Not yet on Stellar');
    expect(html).toContain('Refund payout');
    expect(html).toMatch(/is credited <b>.*plus unmatched/);
    expect(html.match(/class="xb"/g)).toHaveLength(5);
  });

  it('says so when there are no payments', () => {
    expect(paymentsHtml([])).toContain('No payments yet');
  });
});
