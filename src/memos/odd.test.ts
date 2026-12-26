import { describe, expect, it } from 'vitest';
import type { Payment } from './horizon.ts';
import { oddMemos } from './odd.ts';
import { ALICE, lengths, numbered, payment } from './odd.fake.ts';

const ZERO_WIDTH = String.fromCharCode(0x200b);

let made = 0;

function deposit(memo: string | null, sender = 'GA'): Payment {
  made += 1;
  const hash = `tx${String(made)}`;
  return { token: 1n, time: '2026-12-20T10:00:00Z', sender, amount: 10_000_000n, asset: 'XLM', memo, hash };
}

const numbers = (count: number, distinct = 5): Payment[] =>
  Array.from({ length: count }, (_, i) => deposit(String(i % distinct), 'GB'));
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

  it('names no number on an account that gets a new memo for almost every deposit', () => {
    const listed = oddMemos([...numbers(40, 40), deposit('500123'), deposit('trust')]);
    expect(listed?.map(({ usual }) => usual)).toEqual([undefined]);
  });

  it('names no number for a sender that used two', () => {
    expect(found(deposit('7'), deposit('8'), deposit('kraken'))).toEqual([['kraken', undefined]]);
  });
});

describe('numbers with an unusual number of digits', () => {
  const run = (account: Payment[], sent: Payment[], deposit: Payment) =>
    oddMemos(
      [...account, deposit],
      new Map([[deposit.token, { payments: sent, opened: true, oldestAt: undefined, left: [] }]]),
    )?.map(({ digits, usual, oneTypo }) => ({ ...digits, owner: usual, oneTypo }));

  it('names the number a small earlier payment used, one typo away', () => {
    const small = payment('399245431', ALICE, 3_000_000n);
    expect(run(numbered(500), [small], payment('3992454321'))).toEqual([
      { has: 10, usual: 9, owner: '399245431', oneTypo: true },
    ]);
  });

  it('keeps the answer possible however often the number was used', () => {
    const sent = Array.from({ length: 8 }, () => payment('331134751'));
    expect(run(numbered(500), sent, payment('33113475'))).toEqual([
      { has: 8, usual: 9, owner: '331134751', oneTypo: true },
    ]);
  });

  it('names nobody for a sender with two numbers', () => {
    const sent = [payment('401213994'), payment('401547255')];
    expect(run(numbered(500), sent, payment('1250437154'))).toEqual([
      { has: 10, usual: 9, owner: undefined, oneTypo: undefined },
    ]);
  });

  it('names a number that is not a typo away without saying so', () => {
    const sent = Array.from({ length: 3 }, () => payment('286708'));
    expect(run(numbered(500, 6), sent, payment('400'))).toEqual([
      { has: 3, usual: 6, owner: '286708', oneTypo: undefined },
    ]);
  });

  it('joins the deposits of the account with the history of the sender', () => {
    const before = payment('399245431');
    expect(run([...numbered(500), before], [], payment('3992454321'))?.[0]?.owner).toBe('399245431');
  });

  it('names nobody when the history of the sender was not read back to its opening', () => {
    const earlier = payment('399245431');
    const deposit = payment('3992454321');
    const cut = { payments: [earlier], opened: false, oldestAt: '2026-12-13T06:00:00Z', left: [] };
    const rows = oddMemos([...numbered(500), deposit], new Map([[deposit.token, cut]]));
    expect(rows?.map(({ digits, usual }) => [digits?.has, usual])).toEqual([[10, undefined]]);
  });

  it('names nobody on an account that gets a new memo for almost every deposit', () => {
    const fresh = Array.from({ length: 500 }, (_, i) => payment(String(100_000_000 + i), `GNOISE${String(i)}`));
    const sent = [payment('399245431')];
    expect(run(fresh, sent, payment('3992454321'))).toEqual([
      { has: 10, usual: 9, owner: undefined, oneTypo: undefined },
    ]);
  });

  it('lists a number with no name before its sender is read', () => {
    const rows = oddMemos([...numbered(500), payment('399245431'), payment('3992454321')]);
    expect(rows?.map(({ digits, usual }) => [digits?.has, usual])).toEqual([[10, undefined]]);
  });

  it('lists no length on an account whose lengths mix', () => {
    const mixed = lengths([
      [10, 839],
      [9, 346],
      [8, 16],
      [7, 2],
      [19, 2],
    ]);
    expect(oddMemos(mixed)).toEqual([]);
  });

  it.each([
    [498, 1, 0],
    [495, 5, 5],
    [494, 6, 0],
  ])('with %i of the usual length and %i others lists %i', (usual, others, listed) => {
    expect(
      oddMemos(
        lengths([
          [9, usual],
          [8, others],
        ]),
      )?.length,
    ).toBe(listed);
  });

  it('does not see a wrong digit that keeps the length', () => {
    const sent = Array.from({ length: 3 }, () => payment('282083'));
    expect(run(numbered(500, 6), sent, payment('283083'))).toEqual([]);
  });

  it('lists only the word beside a number with spaces around it', () => {
    const rows = oddMemos([...numbered(500), payment(' 399245431 '), payment('kraken')]);
    expect(rows?.map(({ deposit, digits }) => [deposit.memo, digits])).toEqual([['kraken', undefined]]);
  });
});
