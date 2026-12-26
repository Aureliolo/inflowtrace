import { describe, expect, it } from 'vitest';
import type { Payment } from '../memos/horizon.ts';
import { ALICE, numbered, payment } from '../memos/odd.fake.ts';
import { oddList } from './odd-memos.ts';

function deposit(memo: string, token = 1n, sender = 'GA'): Payment {
  const time = '2026-12-20T10:00:00Z';
  return { token, time, sender, amount: 10_000_000n, asset: 'XLM', memo, hash: `tx${String(token)}` };
}

const numbers = (count: number): Payment[] =>
  Array.from({ length: count }, (_, i) => deposit(String(i % 5), BigInt(100 + i), 'GB'));
const listed = (...deposits: Payment[]) => oddList([...numbers(40), ...deposits]);
const html = (...deposits: Payment[]): string =>
  JSON.stringify(listed(...deposits), (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value));

describe('the list of memos that are not a number', () => {
  it('shows nothing on an account with too few memos', () => {
    expect(oddList(numbers(19))).toBeUndefined();
  });

  it('says when every memo is a number', () => {
    expect(listed()?.lede).toContain('None. Every text or ID memo read is a number.');
    expect(listed()?.rows).toEqual([]);
  });

  it('lists the newest first, under a title', () => {
    const shown = listed(deposit('kraken', 2n), deposit('xlm', 3n));
    expect(shown?.title).toBe('Memos that are not a number');
    expect(shown?.rows.map((row) => [row.fact, row.deposit.hash])).toEqual([
      ['Memo "xlm"', 'tx3'],
      ['Memo "kraken"', 'tx2'],
    ]);
  });

  it('says the owner of the account may have credited them', () => {
    expect(listed(deposit('kraken'))?.lede).toContain("This account's owner may already have credited these deposits.");
  });

  it('escapes HTML in a memo', () => {
    const shown = listed(deposit('<img src=x>'))?.rows[0]?.fact;
    expect(shown).toContain('&lt;img src=x&gt;');
    expect(shown).not.toContain('<img');
  });

  it('says a number has an unusual number of digits and names a possible owner', () => {
    const sent = [payment('399245431', ALICE, 3_000_000n)];
    const deposits = [...numbered(500), payment('3992454321')];
    const token = deposits.at(-1)?.token ?? 0n;
    const sentBy = new Map([[token, { payments: sent, opened: true, oldestAt: undefined, left: [] }]]);
    const shown = oddList(deposits, sentBy);
    expect(shown?.title).toBe('Memos that do not fit');
    expect(shown?.lede).toContain('These are not, or have an unusual number of digits.');
    expect(shown?.lede).toContain('credited these deposits. A wrong digit that keeps the length is not seen.');
    expect(shown?.rows[0]?.notes).toEqual([
      '10 digits. Almost every number here has 9.',
      "This sender's only 9 digit number before was 399245431, one typo away. Confirm before crediting.",
    ]);
  });

  it('says when every number has the usual digits', () => {
    expect(oddList(numbered(500))?.lede).toBe(
      'None. Every text or ID memo read is a number with 9 digits. A wrong digit that keeps the length is not seen.',
    );
  });

  it('names the number a sender used only when it used exactly one', () => {
    expect(listed(deposit('7'), deposit('kraken'))?.rows[0]?.notes).toContain(
      "In the deposits read, this sender's only number was 7. Confirm before crediting.",
    );
    expect(html(deposit('7'), deposit('8'), deposit('kraken'))).not.toContain('only number was');
  });
});
