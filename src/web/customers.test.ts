import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../demo/demo.ts';
import { customersHtml } from './customers.ts';
import { paymentRows } from './payments.ts';
import { config, stray } from './testing.ts';

const paid = { ...stray({ ledgerTime: 1_797_333_998, amount: 12_000_000n }), status: 'paid', customerId: 7n, customer: 'Bob GmbH', via: 'hook' } as unknown as DeskItem;
const rows = paymentRows([paid], config.treasury, config.customers, undefined, 1_797_334_000);

describe('customers list', () => {
  it('counts only what was credited, so a released deposit is not in the total', () => {
    const released = { ...stray({ ledgerTime: 1_797_333_999, amount: 11_000_000n }, { kind: 'release', txHash: 'ee'.repeat(32), customerId: '7' }), hookCustomerId: 7n };
    const both = paymentRows([paid, released], config.treasury, config.customers, undefined, 1_797_334_000);
    const html = customersHtml(config.deployments, config.customers, both);
    expect(html).toContain('<th>Credited</th>');
    expect(html).toContain('<b><span title="1.20">1.20</span> USDC</b>');
    expect(html).not.toContain('2.30');
  });

  const html = customersHtml(config.deployments, config.customers, rows);

  it('lists every customer with what they received', () => {
    for (const { id } of config.customers) expect(html).toContain(`Customer ${String(id)}`);
    expect(html).toContain('<b><span title="1.20">1.20</span> USDC</b>');
  });

  it('says when a customer has no payments yet and keeps the paging buttons, disabled on one page', () => {
    expect(html).toContain('<span class="muted">No payments yet</span>');
    expect(html).toContain('<button class="btn" type="button" disabled>Previous</button><button class="btn" type="button" disabled>Next</button>');
    expect(html).toContain('data-cid="7"');
  });

  it('shows the name with the customer ID as secondary text, and Customer N where there is no name', () => {
    expect(html).toContain('Bob GmbH <span class="muted">Customer 7</span></button>');
    const bare = customersHtml(config.deployments, config.customers.map((c) => ({ ...c, label: '' })), rows);
    expect(bare).toContain('</svg>Customer 7</button>');
  });

  it('labels each deposit address by customer and links it to the treasury it routes into', () => {
    expect(html).toContain('<dt>Deposit address for Customer 7</dt>');
    expect(html).toContain('<a href="#treasury" data-go="treasury">Routes into the treasury ');
    expect(html).not.toContain('<dt>Stellar address</dt>');
  });

  it('dates the totals when they come from saved data', () => {
    expect(html).not.toContain('As of');
    expect(customersHtml(config.deployments, config.customers, rows, 1_797_333_998)).toContain('<span class="asof">As of 15 Dec</span>');
  });

  it('shows the Stellar address and copies exactly the address it shows', () => {
    const copies = [...html.matchAll(/data-copy="([^"]+)" aria-label="Copy (\w+) address"/g)];
    expect(copies.length).toBeGreaterThanOrEqual(config.customers.length);
    for (const [, address = ''] of copies) expect(html).toContain(`<span class="mono">${address}</span>`);
    expect(copies.some(([, address]) => address?.startsWith('W'))).toBe(true);
  });
});
