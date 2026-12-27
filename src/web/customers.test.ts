import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../desk/items.ts';
import { customersHtml, payLinkDialog, payLinkHtml, payLinkInvoices } from './customers.ts';
import { paymentRows, rowAmount } from './payments.ts';
import { depositAddress } from '../deposit/address.ts';
import { depositFactoryOn } from '../deploy/record.ts';
import { SANDBOX_TREASURY, config, stray, withSandboxTreasury } from './testing.ts';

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

  it('counts a released payment, but not in the matched total', () => {
    const released = paymentRows(
      [
        stray(
          { ledgerTime: 1_797_333_998, amount: 20_000_000n },
          { kind: 'release', txHash: 'ee'.repeat(32), customerId: '7' },
        ),
      ],
      config.treasury,
      config.customers,
      undefined,
      1_797_334_000,
    );
    const only = customersHtml(config.deployments, config.customers, released);
    const row = only.slice(only.indexOf('data-cid="7"'), only.indexOf('</tr>', only.indexOf('data-cid="7"')));
    expect(row).not.toContain('No payments yet');
    expect(row).toContain('<b><span title="0.00">0.00</span> USDC</b>');
    expect(row).toContain('<td class="hide-sm num">1</td>');
    expect(row).toContain('<td class="hide-sm muted">15 Dec,');
  });

  it('formats an amount under the minimum in the last payments as Payments does', () => {
    const small = paymentRows(
      [
        stray(
          { ledgerTime: 1_797_333_998, amount: 9_999_999n, hookCustomerId: 7n },
          { kind: 'credit', txHash: 'bb'.repeat(32), customerId: '7' },
        ),
      ],
      config.treasury,
      config.customers,
      undefined,
      1_797_334_000,
    );
    expect(small).toHaveLength(1);
    const html = customersHtml(config.deployments, config.customers, small);
    for (const row of small) expect(html).toContain(`<b class="num">${rowAmount(row)}</b>`);
  });

  it('lists every customer with what they received', () => {
    for (const { id } of config.customers) expect(html).toContain(`Customer ${String(id)}`);
    expect(html).toContain('<b><span title="1.20">1.20</span> USDC</b>');
  });

  it('says when a customer has no payments yet and draws no paging for a short list', () => {
    expect(html).toContain('<span class="muted">No payments yet</span>');
    expect(html).toContain('<td class="hide-sm muted">None</td>');
    expect(html).not.toContain('—');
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
    const shared = 'Arbitrum Sepolia, OP Sepolia and Avalanche Fuji deposit address';
    expect(more).toContain(`<dt>${shared}</dt>`);
    expect(more).toContain(`aria-label="Copy ${shared}"`);
    expect(more.split(`data-copy="${depositAddress(FACTORY, 7n)}"`)).toHaveLength(
      config.customers.length === 0 ? 1 : 2,
    );
    expect(more).toContain(`data-copy="${depositAddress(FACTORY, 7n)}" aria-label="Copy `);
  });

  it('keeps six columns, no separate ID, and the addresses in the detail row however many networks there are', () => {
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
      expect(out.match(/<th[ >]/g)).toHaveLength(6);
      expect(out).not.toContain('<th>ID</th>');
      expect(out).toContain('<td colspan="6">');
      expect(out).not.toContain('<td class="num">7</td>');
    }
  });

  it('dates the totals when they come from saved data', () => {
    expect(html).not.toContain('As of');
    expect(customersHtml(config.deployments, config.customers, rows, 1_797_333_998)).toContain(
      '<span class="asof">As of 15 Dec, 11:26 UTC</span>',
    );
  });

  it('counts payments and open invoices, and leads the opened row with a pay link and the last payments', () => {
    const invoiced = config.customers.map((c) =>
      c.id === 7n ? { ...c, openInvoices: [{ reference: 'INV-9', amount: 13_500_000n }] } : c,
    );
    const out = customersHtml(config.deployments, invoiced, rows);
    expect(out).toContain('<th class="hide-sm">Payments</th><th class="hide-sm">Open invoices</th>');
    const bob = out.slice(out.indexOf('data-cid="7"'));
    expect(bob).toContain(
      '<td class="hide-sm num">1</td><td class="hide-sm num"><span title="1.35">1.35</span> USDC</td>',
    );
    expect(bob).toContain('data-paylink="7">Create pay link</button>');
    expect(bob).toContain('<li>INV-9<b class="num">');
    expect(bob.indexOf('data-paylink')).toBeLessThan(bob.indexOf('Last payments'));
    expect(bob.indexOf('Last payments')).toBeLessThan(bob.indexOf('Addresses'));
  });

  it('says how many payments it leaves out, and links to them in Payments', () => {
    const note = 'Latest 5 of 7 payments. <a href="#payments" data-find="Bob GmbH">See all in Payments</a>';
    const many = Array.from({ length: 7 }, () => rows).flat();
    expect(customersHtml(config.deployments, config.customers, many)).toContain(note);
    expect(customersHtml(config.deployments, config.customers, many.slice(0, 5))).not.toContain('data-find');
  });

  it('says beside open invoices that Test mode credits are not counted, when there is a Test mode', () => {
    const invoiced = config.customers.map((c) => ({ ...c, openInvoices: [{ reference: 'INV-9', amount: 1n }] }));
    const note = 'Test mode credits are not counted here.';
    expect(customersHtml(withSandboxTreasury(SANDBOX_TREASURY).deployments, invoiced, rows)).toContain(note);
    const plain = { ...config.deployments };
    delete plain.sandbox;
    expect(customersHtml(plain, invoiced, rows)).not.toContain(note);
  });

  it('lists an invoice paid less the transfer fee as paid, and says the fee', () => {
    const invoiced = config.customers.map((c) =>
      c.id === 7n ? { ...c, openInvoices: [{ reference: 'INV-9', amount: 20_000_000n }] } : c,
    );
    const short = { ...paid, deposit: { ...paid.deposit, amount: 19_998_000n, fee: 2000n } };
    const out = customersHtml(
      config.deployments,
      invoiced,
      paymentRows([short], config.treasury, invoiced, undefined, 1_797_334_000),
    );
    const bob = out.slice(out.indexOf('data-cid="7"'), out.indexOf('data-cid="43"'));
    expect(bob).not.toContain('<h3>Open invoices</h3>');
    expect(out).toContain('<h3>Paid invoices</h3>');
    expect(out).toContain('<span class="muted">Paid, Northwind Supply covered the 0.0002 USDC transfer fee</span>');
  });

  it('lets the older of two near payments close an invoice', () => {
    const invoiced = config.customers.map((c) =>
      c.id === 7n ? { ...c, openInvoices: [{ reference: 'INV-9', amount: 20_000_000n }] } : c,
    );
    const at = (ledgerTime: number, fee: bigint): DeskItem => ({
      ...paid,
      deposit: { ...paid.deposit, ledgerTime, fee, amount: 20_000_000n - fee, txHash: String(ledgerTime).repeat(8) },
    });
    const made = paymentRows([at(1, 3000n), at(2, 2000n)], config.treasury, invoiced, undefined, 1_797_334_000);
    expect(customersHtml(config.deployments, invoiced, made)).toContain('covered the 0.0003 USDC transfer fee');
  });

  it('closes an invoice once its amount is matched, credited or released to the customer', () => {
    const reference = (n: number): { reference: string; amount: bigint } => ({
      reference: `INV-${String(n)}`,
      amount: 11_000_220n,
    });
    const invoiced = config.customers.map((c) =>
      c.id === 7n
        ? { ...c, openInvoices: [reference(1), reference(2), { reference: 'INV-3', amount: 5_000_000n }] }
        : c,
    );
    const released = {
      ...stray(
        { ledgerTime: 1_797_333_999, amount: 11_000_220n },
        { kind: 'release', txHash: 'ee'.repeat(32), customerId: '7' },
      ),
      hookCustomerId: 7n,
    };
    const named = {
      ...paid,
      via: 'memo',
      deposit: { ...paid.deposit, amount: 11_000_220n, memo: { type: 'text', value: 'INV-2' } },
    } as DeskItem;
    const bob = (items: DeskItem[]): string => {
      const made = paymentRows(items, config.treasury, invoiced, undefined, 1_797_334_000);
      const out = customersHtml(config.deployments, invoiced, made);
      return out.slice(out.indexOf('data-cid="7"')).split('<h3>Paid invoices</h3>')[0] ?? '';
    };
    const one = bob([named]);
    expect(one).toContain('<li>INV-1<b');
    expect(one).not.toContain('<li>INV-2<b');
    const both = bob([named, released]);
    expect(both).not.toContain('<li>INV-1<b');
    expect(both).toContain('<li>INV-3<b');
    expect(both).toContain('<td class="hide-sm num"><span title="0.50">0.50</span> USDC</td>');
  });

  it('keeps an invoice open when the payment that would close it was refunded', () => {
    const invoiced = config.customers.map((c) =>
      c.id === 7n ? { ...c, openInvoices: [{ reference: 'INV-9', amount: 12_000_000n }] } : c,
    );
    const refunded = {
      ...paid,
      deposit: {
        ...paid.deposit,
        chain: { network: 'testnet', ledger: 1, eventId: 'r', settled: { kind: 'refund', txHash: 'ee'.repeat(32) } },
      },
    } as DeskItem;
    const made = paymentRows([refunded], config.treasury, invoiced, undefined, 1_797_334_000);
    expect(made.map((row) => row.status)).toEqual(['Refunded']);
    const out = customersHtml(config.deployments, invoiced, made);
    expect(out).toContain('<h3>Open invoices</h3>');
    expect(out).not.toContain('<h3>Paid invoices</h3>');
  });

  it('closes an invoice a fast transfer overpaid by its fee, and leaves a recurring charge open', () => {
    const invoiced = config.customers.map((c) =>
      c.id === 7n
        ? {
            ...c,
            openInvoices: [
              { reference: 'INV-1', amount: 10_000_000_000n },
              { reference: 'SUB-1', amount: 5_000_000n, recurring: true as const },
            ],
          }
        : c,
    );
    const fast = {
      ...paid,
      deposit: { ...paid.deposit, amount: 10_001_000_000n, fee: 1_300_000n, sourceChain: 6 },
    } as DeskItem;
    const charge = { ...paid, deposit: { ...paid.deposit, amount: 5_000_000n, txHash: 'ab'.repeat(32) } } as DeskItem;
    const made = paymentRows([fast, charge], config.treasury, invoiced, undefined, 1_797_334_000);
    const out = customersHtml(config.deployments, invoiced, made);
    const bob = out.slice(out.indexOf('data-cid="7"')).split('<h3>Paid invoices</h3>')[0] ?? '';
    expect(bob).not.toContain('<li>INV-1<b');
    expect(bob).toContain('<li>SUB-1<b');
    expect(bob).toContain('<b><span title="1,000.60">1,000.60</span> USDC</b>');
  });

  it('copies exactly the address it shows', () => {
    const copies = [...html.matchAll(/data-copy="([^"]+)" aria-label="Copy [^"]+ address"/g)];
    expect(copies.length).toBeGreaterThanOrEqual(config.customers.length * 3);
    for (const [, address = ''] of copies) expect(html).toContain(`<span class="mono">${address}</span>`);
    expect(copies.some(([, address]) => address?.startsWith('W'))).toBe(true);
  });
});

describe('pay link', () => {
  const link = (amount: string): string =>
    payLinkHtml(config, 'https://example.test/index.html#customers', '7', amount);

  it('speaks of the amount, not of a link, while the operator types one', () => {
    expect(link('0.5')).toContain('The amount is below the 1.00 USDC minimum.');
    expect(link('99999999999')).toContain('The amount is above the 10,000,000 USDC limit.');
  });

  it('offers every customer in the dialog', () => {
    const html = payLinkDialog(config);
    for (const { id } of config.customers) expect(html).toContain(`data-customer="${String(id)}"`);
  });

  it('tells two customers of one name apart by ID', () => {
    const [first] = config.customers;
    const namesake = { ...config, customers: config.customers.map((c) => ({ ...c, label: first?.label ?? '' })) };
    const html = payLinkDialog(namesake);
    for (const { id } of config.customers) expect(html).toContain(`>${first?.label ?? ''} (${String(id)})</button>`);
  });

  it('has no form for Enter in the amount field to submit, so the dialog and link stay', () => {
    expect(payLinkDialog(config)).not.toContain('<form');
  });

  it('ends the dialog with one row, Close and then Copy link', () => {
    for (const html of [link(''), link('2.5')]) {
      const foot = html.slice(html.indexOf('<div class="dfoot">'));
      expect(foot).toContain('type="button" id="pay-link-close">Close</button><button class="btn primary"');
      expect(foot).toMatch(/Copy link<\/button><\/div>$/);
    }
  });

  it('makes the link the pay page reads, with a copy button and a QR code', () => {
    const html = link(' 2.5 ');
    expect(html).toContain('data-copy="https://example.test/pay.html?id=7&amp;amount=2.5"');
    expect(html).toContain('Show QR code');
    expect(html).toContain('<svg');
  });

  it('offers the open invoices of the chosen customer and not the paid one', () => {
    const settled = paymentRows(
      [{ ...paid, customerId: 43n, deposit: { ...paid.deposit, amount: 11_000_220n } } as unknown as DeskItem],
      config.treasury,
      config.customers,
      undefined,
      1_797_334_000,
    );
    const html = payLinkInvoices(config, settled, '43', 'INV-4302');
    expect(html).toContain('data-amount="1.35" aria-pressed="true">INV-4302, 1.35 USDC');
    expect(html).not.toContain('INV-4301');
    expect(payLinkInvoices(config, [], '43')).toContain('INV-4301, 1.100022 USDC');
    expect(payLinkInvoices(config, [], '7')).toBe('');
  });

  it('shows an invoice amount with more than two decimals in full', () => {
    const html = customersHtml(config.deployments, config.customers, []);
    expect(html).toContain('<li>INV-4301<b class="num">1.100022 USDC</b></li>');
  });

  it('offers only the invoice the books would close next among those of one amount', () => {
    const twice = {
      ...config,
      customers: config.customers.map((c) =>
        c.id === 43n
          ? { ...c, openInvoices: ['INV-1', 'INV-2'].map((reference) => ({ reference, amount: 12_000_000n })) }
          : c,
      ),
    };
    const first = payLinkInvoices(twice, [], '43');
    expect(first).toContain('INV-1, 1.20 USDC');
    expect(first).not.toContain('INV-2');
    const after = paymentRows(
      [{ ...paid, customerId: 43n } as unknown as DeskItem],
      config.treasury,
      config.customers,
      undefined,
      1_797_334_000,
    );
    const next = payLinkInvoices(twice, after, '43');
    expect(next).toContain('INV-2, 1.20 USDC');
    expect(next).not.toContain('INV-1');
  });

  it('carries the invoice reference only where the amount alone would not name it', () => {
    const made = (amount: string, invoice: string, at = config): string =>
      payLinkHtml(at, 'https://example.test/', '43', amount, invoice);
    expect(made('1.35', 'INV-4302')).toContain('amount=1.35&amp;invoice=INV-4302"');
    expect(made('1.100022', 'INV-4301')).not.toContain('invoice=');
    const twice = {
      ...config,
      customers: config.customers.map((c) =>
        c.id === 43n
          ? { ...c, openInvoices: ['INV-1', 'INV-2'].map((reference) => ({ reference, amount: 25_000_000n })) }
          : c,
      ),
    };
    expect(made('2.5', 'INV-1', twice)).toContain('invoice=INV-1"');
  });

  it('says what is wrong with an amount and offers no link, and stays quiet while empty', () => {
    expect(link('1,5')).toContain('Use a dot for decimals');
    expect(link('1,5')).not.toContain('data-copy');
  });

  it('offers a disabled copy button with the reason until the amount makes a link', () => {
    for (const [amount, reason] of [
      ['', 'Enter an amount to get the link.'],
      ['0.5', 'The amount is below the 1.00 USDC minimum.'],
    ] as const) {
      const html = link(amount);
      expect(html).toContain(`id="pay-link-why">${reason}</p>`);
      expect(html).toContain('aria-disabled="true" aria-describedby="pay-link-why">Copy link</button>');
      expect(html).not.toContain('data-copy');
    }
  });

  it('keeps the gap of the dialog between the address and its button', () => {
    const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
    expect(css).toContain('.plink .mono {\n  margin-bottom: var(--s4);');
  });
});
