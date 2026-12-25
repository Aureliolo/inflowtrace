import { describe, expect, it } from 'vitest';
import {
  amountFacet,
  applyFacets,
  chipsHtml,
  dateFacet,
  pickFacet,
  rangeOf,
  searchChipHtml,
  type Facet,
} from './filters.ts';
import { shortId } from './shared.ts';

interface Row {
  at: number;
  usdc: bigint;
}
const NOW = 1_800_000_000;
const facets: Facet<Row>[] = [dateFacet((r) => r.at), amountFacet((r) => r.usdc)];
const rows: Row[] = [
  { at: NOW - 60, usdc: 5_000_000n },
  { at: NOW - 3 * 86_400, usdc: 50_000_000n },
  { at: NOW - 20 * 86_400, usdc: 500_000_000n },
];

describe('search chip', () => {
  it('shows the active search with a clear button, escaped, and nothing for an empty search', () => {
    const html = searchChipHtml(' <b>4be2 ');
    expect(html).toContain(
      'Search</span>&lt;b&gt;4be2<button type="button" class="fclear" data-clear-search aria-label="Clear search">',
    );
    expect(searchChipHtml('  ')).toBe('');
  });
});

describe('filter facets', () => {
  it('keeps every row with no pick', () => {
    expect(applyFacets(rows, facets, {}, NOW)).toHaveLength(3);
  });

  it('narrows by date and amount together', () => {
    expect(applyFacets(rows, facets, { date: 'week' }, NOW)).toHaveLength(2);
    expect(applyFacets(rows, facets, { date: 'week', amount: 'mid' }, NOW)).toEqual([rows[1]]);
    expect(applyFacets(rows, facets, { amount: 'large' }, NOW)).toEqual([rows[2]]);
  });

  it('renders one select chip per facet and marks a picked one', () => {
    const html = chipsHtml(facets, { amount: 'mid' });
    expect(html.match(/class="fchip"/g)).toHaveLength(2);
    expect(html.match(/data-on="true"/g)).toHaveLength(1);
    expect(html).toContain('data-facet="date"');
    expect(html).toContain('>Date</option>');
    expect(html).toContain('>Amount</option>');
  });

  it('keeps the facet name on a picked chip and gives it one clear control', () => {
    const picked = chipsHtml(facets, { amount: 'mid' });
    expect(picked.match(/class="fname">Amount</g)).toHaveLength(1);
    expect(picked.match(/data-clear="amount"/g)).toHaveLength(1);
    expect(picked).not.toContain('data-clear="date"');
    expect(chipsHtml(facets, {})).not.toContain('data-clear');
  });
});

describe('shortId', () => {
  it('keeps four and four around the ellipsis, and the 0x prefix', () => {
    expect(shortId('GCQ4EXAMPLEKEYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM7ZA')).toBe('GCQ4…M7ZA');
    expect(shortId('0x9eF2513068b57e791e193D9bB176216cA7182Fc6')).toBe('0x9eF2…2Fc6');
    expect(shortId('abcd')).toBe('abcd');
  });
});

describe('a custom date range', () => {
  const at = (iso: string) => ({ at: Date.parse(iso) / 1000, usdc: 1n });
  const rows = [at('2026-12-01T23:59:59Z'), at('2026-12-02T00:00:00Z'), at('2026-12-20T23:59:59Z')];
  const picked = (date: string) => applyFacets(rows, facets, { date }, 0);

  it('keeps whole UTC days, both ends included, either end open', () => {
    expect(picked('2026-12-02..2026-12-20')).toEqual(rows.slice(1));
    expect(picked('..2026-12-01')).toEqual(rows.slice(0, 1));
    expect(picked('2026-12-20..')).toEqual(rows.slice(2));
  });

  it('shows both date fields and says they are UTC once chosen', () => {
    const html = chipsHtml(facets, { date: '2026-12-02..' });
    expect(html).toContain('<option value=".." selected>Custom range</option>');
    expect(html).toContain('data-end="from" min="2000-01-01" value="2026-12-02"');
    expect(html).toContain('UTC dates');
    expect(chipsHtml(facets, { date: 'week' })).not.toContain('type="date"');
  });

  it('says when From is after To', () => {
    expect(chipsHtml(facets, { date: '2026-12-20..2026-12-02' })).toContain(
      '<span class="bad" role="alert" id="date-range">From is after To.</span>',
    );
    expect(chipsHtml(facets, { date: '2026-12-02..2026-12-02' })).toContain('<span>UTC dates</span>');
  });

  it('marks a reversed range on the fields and keeps the list as it was', () => {
    const picks: Record<string, string> = {};
    pickFacet(picks, 'date', '2026-12-24..');
    pickFacet(picks, 'date', '2026-12-24..2026-12-22');
    expect(picks['date']).toBe('2026-12-24..');
    const html = chipsHtml(facets, picks);
    expect(html).toContain('value="2026-12-22" aria-invalid="true"');
    expect(html).toContain('aria-describedby="date-range"');
    expect(html).toContain('id="date-range">From is after To.');
    pickFacet(picks, 'date', '2026-12-20..2026-12-22');
    expect(picks['date']).toBe('2026-12-20..2026-12-22');
    expect(chipsHtml(facets, picks)).not.toContain('aria-invalid');
  });

  it('waits for a whole year before it takes a typed date', () => {
    expect(rangeOf('0202-12-02', '')).toBeUndefined();
    expect(rangeOf('2026-12-02', '')).toBe('2026-12-02..');
  });
});
