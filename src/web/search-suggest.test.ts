import { describe, expect, it } from 'vitest';
import { paymentRows } from './payments.ts';
import { opensSearch, stepOption, suggestHtml, suggestions, type Page } from './search-suggest.ts';
import { config, stray } from './testing.ts';

const T = 20_800 * 86_400;
const rows = paymentRows(
  [stray({ ledgerTime: T, amount: 30_000_000n, hookCustomerId: 99n })],
  config.treasury,
  config.customers,
  undefined,
  T,
);
const pages: Page[] = [
  { label: 'Payments', view: 'payments' },
  { label: 'Find a deposit', href: 'deposit.html' },
];
const find = (query: string) => suggestions(query, { customers: config.customers, rows, pages }, T);
const press = (key: string, more = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, ...more });

describe('instant search answers', () => {
  it('groups customers, payments and pages, and says nothing for an empty box', () => {
    expect(find('  ')).toEqual([]);
    expect(find('43').map((s) => s.group)).toContain('Customers');
    expect(find('99').map((s) => [s.group, s.view])).toContainEqual(['Payments', 'payments']);
    expect(find('99').find((s) => s.group === 'Payments')?.label).toMatch(/^3\.00 USDC, /);
    expect(find('deposit')).toContainEqual({ group: 'Pages', label: 'Find a deposit', href: 'deposit.html' });
  });

  it('lists the options with listbox roles, marks the active one and escapes the text', () => {
    const html = suggestHtml([{ group: 'Pages', label: '<b>', view: 'home' }], 0);
    expect(html).toContain('role="group" aria-label="Pages"');
    expect(html).toContain('role="option" id="sugg-0" data-i="0" aria-selected="true">&lt;b&gt;</div>');
  });

  it('moves through the options with the arrow keys and wraps', () => {
    expect(stepOption(-1, 'ArrowDown', 3)).toBe(0);
    expect(stepOption(2, 'ArrowDown', 3)).toBe(0);
    expect(stepOption(-1, 'ArrowUp', 3)).toBe(2);
    expect(stepOption(2, 'ArrowUp', 3)).toBe(1);
  });

  it('opens on Ctrl+K anywhere and on a slash only outside a field', () => {
    expect(opensSearch(press('/'), false)).toBe(true);
    expect(opensSearch(press('/'), true)).toBe(false);
    expect(opensSearch(press('k', { ctrlKey: true }), true)).toBe(true);
    expect(opensSearch(press('k'), false)).toBe(false);
  });
});
