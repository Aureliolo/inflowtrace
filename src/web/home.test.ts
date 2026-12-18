import { describe, expect, it } from 'vitest';
import { homeStats, trendOf } from './home.ts';
import { config, stray } from './testing.ts';

const DAY = 86_400;
const day = (n: number): number => n * DAY + 100;

describe('trendOf', () => {
  it('buckets the last seven days and totals everything', () => {
    const trend = trendOf([{ time: day(20), amount: 2n }, { time: day(26), amount: 3n }, { time: day(5), amount: 4n }], 26);
    expect(trend.series).toEqual([2n, 0n, 0n, 0n, 0n, 0n, 3n]);
    expect(trend.total).toBe(9n);
    expect(trend.count).toBe(3);
    expect(trend.change).toBeUndefined();
  });

  it('compares with the week before', () => {
    expect(trendOf([{ time: day(25), amount: 112n }, { time: day(18), amount: 100n }], 26).change).toBe(12);
    expect(trendOf([{ time: day(25), amount: 50n }, { time: day(18), amount: 100n }], 26).change).toBe(-50);
  });
});

describe('homeStats', () => {
  it('shows the paid and settled figures with a chart', () => {
    const html = homeStats([stray({ ledgerTime: day(20000) }, { kind: 'refund', txHash: 'b'.repeat(64) })], config.treasury);
    expect(html).toContain('Settled strays');
    expect(html).toContain('1 settled stray');
    expect(html).toContain('<svg class="spark"');
    expect(html).toContain('0 payments');
  });

  it('shows two decimals with the exact amount in a title', () => {
    const html = homeStats([stray({ ledgerTime: day(20000), amount: 122_000_340n }, { kind: 'refund', txHash: 'b'.repeat(64) })], config.treasury);
    expect(html).toContain('<b title="12.200034 USDC">12.20</b>');
  });

  it('uses plural English for counts above one', () => {
    const items = [1, 2].map((n) => stray({ ledgerTime: day(20000), txHash: String(n).repeat(64) }, { kind: 'refund', txHash: String(n + 2).repeat(64) }));
    expect(homeStats(items, config.treasury)).toContain('2 settled strays');
  });

  it('shows nothing when there are no entries', () => {
    expect(homeStats([], config.treasury)).toBe('');
  });

  it('leaves out hand-written entries that have no ledger time', () => {
    expect(homeStats([stray({ ledgerTime: 0 }, { kind: 'refund', txHash: 'b'.repeat(64) })], config.treasury)).toBe('');
  });
});
