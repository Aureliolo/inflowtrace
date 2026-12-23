import { describe, expect, it } from 'vitest';
import { amountFacet, applyFacets, chipsHtml, dateFacet, searchChipHtml, type Facet } from './filters.ts';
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
