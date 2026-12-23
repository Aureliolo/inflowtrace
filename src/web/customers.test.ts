import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../demo/demo.ts';
import { customersHtml } from './customers.ts';
import { paymentRows } from './payments.ts';
import { depositAddress } from '../deposit/address.ts';
import { depositFactoryOn } from '../deploy/record.ts';
import { config, stray } from './testing.ts';

const FACTORY = {
  address: '0xabababababababababababababababababababab',
  initCodeHash: '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd',
  deployTx: '0xefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefef',
} as const;
const paid = {
  ...stray({ ledgerTime: 1_797_333_998, amount: 12_000_000n }),
  status: 'paid',
  customerId: 7n,
  customer: 'Bob GmbH',
  via: 'hook',
} as unknown as DeskItem;
const rows = paymentRows([paid], config.treasury, config.customers, undefined, 1_797_334_000);

describe('customers list', () => {
  it('counts only what was credited, so a released deposit is not in the total', () => {
    const released = {
      ...stray(
        { ledgerTime: 1_797_333_999, amount: 11_000_000n },
        { kind: 'release', txHash: 'ee'.repeat(32), customerId: '7' },
      ),
      hookCustomerId: 7n,
    };
    const both = paymentRows([paid, released], config.treasury, config.customers, undefined, 1_797_334_000);
    const html = customersHtml(config.deployments, config.customers, both);
    expect(html).toContain('<th>Matched</th>');
    expect(html).toContain('<b><span title="1.20">1.20</span> USDC</b>');
    expect(html).not.toContain('2.30');
  });

  const html = customersHtml(config.deployments, config.customers, rows);

  it('lists every customer with what they received', () => {
    for (const { id } of config.customers) expect(html).toContain(`Customer ${String(id)}`);
    expect(html).toContain('<b><span title="1.20">1.20</span> USDC</b>');
  });

  it('says when a customer has no payments yet and draws no paging for a short list', () => {
    expect(html).toContain('<span class="muted">No payments yet</span>');
    expect(html).not.toContain('Previous');
    expect(html).not.toContain('Showing');
    expect(html).toContain('data-cid="7"');
  });

  it('carries a hidden No customers match line for a search that hides every row', () => {
    expect(html).toContain(
      '<div class="empty" data-none hidden><b>No customers match</b><button class="btn" type="button" data-clear-search>Clear search</button></div>',
    );
  });

  it('shows the name with the customer ID as secondary text, and Customer N where there is no name', () => {
    expect(html).toContain('Bob GmbH <span class="muted">Customer 7</span></button>');
    const bare = customersHtml(
      config.deployments,
      config.customers.map((c) => ({ ...c, label: '' })),
      rows,
    );
    expect(bare).toContain('</svg>Customer 7</button>');
  });

  it('labels the Ethereum Sepolia, Base Sepolia and Stellar addresses of each customer, all different, and links the last to the treasury', () => {
    for (const label of ['Ethereum Sepolia deposit address', 'Base Sepolia deposit address', 'Stellar address'])
      expect(html).toContain(`<dt>${label}</dt>`);
    const eth = depositAddress(depositFactoryOn(config.deployments, 'ethereum-sepolia') as never, 7n);
    const base = depositAddress(depositFactoryOn(config.deployments, 'base-sepolia') as never, 7n);
    expect(eth).not.toBe(base);
    expect(html).toContain(`data-copy="${eth}" aria-label="Copy Ethereum Sepolia deposit address"`);
    expect(html).toContain(`data-copy="${base}" aria-label="Copy Base Sepolia deposit address"`);
    expect(html).toContain('<a href="#treasury" data-go="treasury">Routes into the treasury ');
  });

  it('adds a detail address and a copy button for each new network once its factory is recorded', () => {
    const more = customersHtml(
      {
        ...config.deployments,
        arbitrumDepositFactory: FACTORY,
        opDepositFactory: FACTORY,
        avalancheDepositFactory: FACTORY,
      },
      config.customers,
      rows,
    );
    for (const label of ['Arbitrum Sepolia', 'OP Sepolia', 'Avalanche Fuji']) {
      expect(more).toContain(`<dt>${label} deposit address</dt>`);
      expect(more).toContain(`aria-label="Copy ${label} deposit address"`);
    }
    expect(more).toContain(
      `data-copy="${depositAddress(FACTORY, 7n)}" aria-label="Copy Arbitrum Sepolia deposit address"`,
    );
  });

  it('keeps four columns, no separate ID, and the addresses in the detail row however many networks there are', () => {
    const more = customersHtml(
      {
        ...config.deployments,
        arbitrumDepositFactory: FACTORY,
        opDepositFactory: FACTORY,
        avalancheDepositFactory: FACTORY,
      },
      config.customers,
      rows,
    );
    for (const out of [html, more]) {
      expect(out.match(/<th[ >]/g)).toHaveLength(4);
      expect(out).not.toContain('<th>ID</th>');
      expect(out).toContain('<td colspan="4">');
      expect(out).not.toContain('<td class="num">7</td>');
    }
  });

  it('dates the totals when they come from saved data', () => {
    expect(html).not.toContain('As of');
    expect(customersHtml(config.deployments, config.customers, rows, 1_797_333_998)).toContain(
      '<span class="asof">As of 15 Dec</span>',
    );
  });

  it('copies exactly the address it shows', () => {
    const copies = [...html.matchAll(/data-copy="([^"]+)" aria-label="Copy [^"]+ address"/g)];
    expect(copies.length).toBeGreaterThanOrEqual(config.customers.length * 3);
    for (const [, address = ''] of copies) expect(html).toContain(`<span class="mono">${address}</span>`);
    expect(copies.some(([, address]) => address?.startsWith('W'))).toBe(true);
  });
});
