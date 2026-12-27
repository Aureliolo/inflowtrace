import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { treasuriesOf } from '../deploy/record.ts';
import { treasuryList } from './treasury.ts';
import { paymentRows } from './payments.ts';
import { config, plain, stray } from './testing.ts';

const DAY = 86_400;
const T = 20_800 * DAY;
const rows = paymentRows(
  [
    stray({ ledgerTime: T - DAY, amount: 30_000_000n, hookCustomerId: 99n }),
    plain({ ledgerTime: T - DAY, amount: 20_000_000n }, { kind: 'payout', txHash: 'cc'.repeat(32), at: T }),
  ],
  config.treasury,
  config.customers,
  undefined,
  T,
);

describe('treasury page', () => {
  const html = treasuryList(config.deployments, config.treasury, rows);
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

  it('has the balance at the end of each day and the money out, with no second sum', () => {
    expect(html).not.toContain('aria-label="Reconciliation"');
    expect(text).toContain('Balance by day');
    expect(text).toContain('0.00 USDC 2.00 USDC 3.00 USDC');
    expect(text).toContain('5.00 USDC 0.00 USDC 5.00 USDC');
    expect(text).toContain('Money out');
  });

  it('calls the money sent back Refund sent among the money out', () => {
    const refund = stray(
      { ledgerTime: T - DAY, amount: 30_000_000n, hookCustomerId: 99n },
      { kind: 'refund', txHash: 'dd'.repeat(32), at: T },
    );
    const back = paymentRows([refund], config.treasury, config.customers, undefined, T);
    expect(treasuryList(config.deployments, config.treasury, back)).toContain('Refund sent</span></td></tr>');
  });

  it('keeps the contracts in a closed section and the network outside it', () => {
    const closed = html.slice(html.indexOf('<details'), html.indexOf('</details>'));
    expect(closed).toContain('Current contract');
    expect(closed).not.toContain('Stellar testnet');
    expect(html).not.toContain('<details open');
  });

  it('names the current contract once, with its address', () => {
    expect(html).not.toContain('<dt>Treasury contract</dt>');
    const current = html.slice(html.indexOf('<dt>Current contract</dt>'), html.indexOf('<dt>Receiver contract</dt>'));
    expect(current).toContain(`data-copy="${config.deployments.treasury.id}" aria-label="Copy treasury contract ID"`);
  });

  it('leaves the amount off the only contract, since the balance above says it', () => {
    const [current] = treasuriesOf(config.deployments);
    const read = [{ treasury: current?.treasury ?? '', balance: 30_000_000n }];
    const once = treasuryList(config.deployments, config.treasury, rows, undefined, read);
    expect(once).toContain('<dt>Current contract</dt><dd><a class="ext"');
  });

  it('keeps the amount of an older contract that holds the whole balance', () => {
    const treasury = { ...config.deployments.treasury, id: 'COLDER' };
    const deployments = { ...config.deployments, history: [{ ...config.deployments, treasury }] };
    const [current] = treasuriesOf(config.deployments);
    const read = [
      { treasury: current?.treasury ?? '', balance: 0n },
      { treasury: treasury.id, balance: 30_000_000n },
    ];
    const both = treasuryList(deployments, config.treasury, rows, undefined, read);
    expect(both).toContain('<dt>Previous contract</dt><dd><span title="3.00">3.00</span> USDC');
  });

  it('puts the balance card across both columns, over the two tables', () => {
    expect(html).toContain('<div class="tre"><div class="card">');
    expect(readFileSync(new URL('./styles.css', import.meta.url), 'utf8')).toContain(
      '.tre > section:only-of-type {\n    grid-column: 1 / -1;',
    );
  });

  it('draws no empty tables without payments', () => {
    expect(treasuryList(config.deployments, config.treasury)).not.toContain('<table');
  });
});
