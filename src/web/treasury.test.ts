import { describe, expect, it } from 'vitest';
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

  it('has the statement, the balance at the end of each day and the money out', () => {
    expect(html).toContain('aria-label="Reconciliation"');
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

  it('draws no empty tables without payments', () => {
    expect(treasuryList(config.deployments, config.treasury)).not.toContain('<table');
  });
});
