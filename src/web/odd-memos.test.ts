import { describe, expect, it } from 'vitest';
import type { Payment } from '../memos/horizon.ts';
import { ALICE, numbered, payment } from '../memos/odd.fake.ts';
import { oddMemosHtml } from './odd-memos.ts';

function deposit(memo: string, token = 1n, sender = 'GA'): Payment {
  const time = '2026-12-20T10:00:00Z';
  return { token, time, sender, amount: 10_000_000n, asset: 'XLM', memo, hash: `tx${String(token)}` };
}

const numbers = (count: number): Payment[] =>
  Array.from({ length: count }, (_, i) => deposit(String(i % 5), BigInt(100 + i), 'GB'));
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
    expect(html()).toContain('None. Every text or ID memo read is a number.');
    expect(html()).not.toContain('<table>');
  });

  it('lists the newest first, under a heading and with no live region', () => {
    const shown = html(deposit('kraken', 2n), deposit('xlm', 3n));
    expect(shown).toContain('<h2>Memos that are not a number</h2>');
    expect(shown.indexOf('"xlm"')).toBeLessThan(shown.indexOf('"kraken"'));
    expect(shown).toContain('[tx/tx2]');
    expect(shown).not.toMatch(/role=|aria-live/u);
  });

  it('says the owner of the account may have credited them', () => {
    expect(html(deposit('kraken'))).toContain("This account's owner may already have credited these deposits.");
  });

  it('escapes HTML in a memo', () => {
    const shown = html(deposit('<img src=x>'));
    expect(shown).toContain('&lt;img src=x&gt;');
    expect(shown).not.toContain('<img');
  });

  it('says a number has an unusual number of digits and names a possible owner', () => {
    const sent = [payment('399245431', ALICE, 3_000_000n)];
    const deposits = [...numbered(500), payment('3992454321')];
    const token = deposits.at(-1)?.token ?? 0n;
    const sentBy = new Map([[token, { payments: sent, opened: true, oldestAt: undefined, left: [] }]]);
    const shown = oddMemosHtml(deposits, String, String, sentBy);
    expect(shown).toContain('<h2>Memos that do not fit</h2>');
    expect(shown).toContain('These are not, or have an unusual number of digits.');
    expect(shown).toContain('credited these deposits. A wrong digit that keeps the length is not seen.');
    expect(shown).toContain('10 digits. Almost every number here has 9.');
    expect(shown).toContain(
      "This sender's only 9 digit number before was 399245431, one typo away. Confirm before crediting.",
    );
  });

  it('says when every number has the usual digits', () => {
    expect(oddMemosHtml(numbered(500), String, String)).toContain(
      'None. Every text or ID memo read is a number with 9 digits. A wrong digit that keeps the length is not seen.',
    );
  });

  it('names the number a sender used only when it used exactly one', () => {
    expect(html(deposit('7'), deposit('kraken'))).toContain(
      "In the deposits read, this sender's only number was 7. Confirm before crediting.",
    );
    expect(html(deposit('7'), deposit('8'), deposit('kraken'))).not.toContain('only number was');
  });
});
