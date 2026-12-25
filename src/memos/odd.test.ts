import { describe, expect, it } from 'vitest';
import type { Payment } from './horizon.ts';
import { oddMemos } from './odd.ts';

const ZERO_WIDTH = String.fromCharCode(0x200b);

function deposit(memo: string | null, sender = 'GA'): Payment {
  return { token: 1n, time: '2026-12-20T10:00:00Z', sender, amount: 10_000_000n, asset: 'XLM', memo, hash: 'tx' };
}

const numbers = (count: number): Payment[] => Array.from({ length: count }, (_, i) => deposit(String(i), 'GB'));
const found = (...deposits: Payment[]) =>
  oddMemos([...numbers(40), ...deposits])?.map(({ deposit: { memo }, usual }) => [memo, usual]);

describe('memos that are not a number', () => {
  it.each(['kraken', 'xlm memo', '12a', '1 2', '-5', '   ', '<img src=x onerror=alert(1)>'])('lists %j', (memo) => {
    expect(found(deposit(memo))).toEqual([[memo, undefined]]);
  });

  it('ignores spaces and invisible characters around a number, and deposits with no memo', () => {
    expect(found(deposit(` 42 \n`), deposit(`${ZERO_WIDTH}42\t`), deposit(null))).toEqual([]);
  });

  it.each([
    [19, 1, true],
    [18, 2, false],
  ])('with %i numbers and %i words, lists them: %s', (digits, words, listed) => {
    const odd = Array.from({ length: words }, () => deposit('xlm'));
    expect(oddMemos([...numbers(digits), ...odd])?.length).toBe(listed ? words : undefined);
  });

  it.each([
    [19, undefined],
    [20, []],
  ])('with %i memos answers %j', (count, answer) => {
    expect(oddMemos([...numbers(count), deposit(null)])).toEqual(answer);
  });

  it('names the number of a sender that used exactly one', () => {
    expect(found(deposit('7'), deposit(' 7'), deposit('kraken'))).toEqual([['kraken', '7']]);
  });

  it('names no number for a sender that used two', () => {
    expect(found(deposit('7'), deposit('8'), deposit('kraken'))).toEqual([['kraken', undefined]]);
  });
});
