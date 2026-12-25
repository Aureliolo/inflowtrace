import { describe, expect, it } from 'vitest';
import type { Payment } from '../memos/horizon.ts';
import { oddMemosHtml } from './odd-memos.ts';

function deposit(memo: string, token = 1n, sender = 'GA'): Payment {
  const time = '2026-12-20T10:00:00Z';
  return { token, time, sender, amount: 10_000_000n, asset: 'XLM', memo, hash: `tx${String(token)}` };
}

const numbers = (count: number): Payment[] => Array.from({ length: count }, (_, i) => deposit(String(i), 1n, 'GB'));
const html = (...deposits: Payment[]): string =>
  oddMemosHtml(
    [...numbers(40), ...deposits],
    (units) => String(units),
    (path) => `[${path}]`,
  );

describe('the table of memos that are not a number', () => {
  it('shows nothing on an account with too few memos', () => {
    expect(oddMemosHtml(numbers(19), String, String)).toBe('');
  });

  it('says when every memo is a number', () => {
    expect(html()).toContain('None. Every memo read is a number.');
    expect(html()).not.toContain('<table>');
  });

  it('lists the newest first, under a heading and with no live region', () => {
    const shown = html(deposit('kraken', 2n), deposit('xlm', 3n));
    expect(shown).toContain('<h2>Memos that are not a number</h2>');
    expect(shown.indexOf('"xlm"')).toBeLessThan(shown.indexOf('"kraken"'));
    expect(shown).toContain('[tx/tx2]');
    expect(shown).not.toMatch(/role=|aria-live/u);
  });

  it('escapes HTML in a memo', () => {
    const shown = html(deposit('<img src=x>'));
    expect(shown).toContain('&lt;img src=x&gt;');
    expect(shown).not.toContain('<img');
  });

  it('names the number a sender used only when it used exactly one', () => {
    expect(html(deposit('7'), deposit('kraken'))).toContain('The same sender also used 7. Confirm before crediting.');
    expect(html(deposit('7'), deposit('8'), deposit('kraken'))).not.toContain('The same sender');
  });
});
