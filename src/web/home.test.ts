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
    expect(html).toContain('1 settled');
    expect(html).toContain('<svg class="spark"');
    expect(html).toContain('0 payments');
  });

  it('shows nothing when no entry has a time', () => {
    expect(homeStats([], config.treasury)).toBe('');
  });
});
