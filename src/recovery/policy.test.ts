import { describe, expect, it } from 'vitest';
import type { Candidate } from './rank.ts';
import { suggest } from './policy.ts';
import type { Exception } from './types.ts';
import { deposit } from './fixtures.ts';

const exception = (reason: Exception['reason']): Exception => ({ deposit: deposit(), reason, explanation: '' });
const candidate = (customerId: bigint, score: number): Candidate => ({ customerId, label: 'c', score, evidence: ['e'] });

describe('suggest', () => {
  it('holds a dust amount even when one owner is certain', () => {
    expect(suggest(exception('AMOUNT_DUST'), [candidate(1n, 100)])).toEqual({ kind: 'hold' });
  });
  it('holds a wrong-asset deposit even when one owner is certain', () => {
    expect(suggest(exception('WRONG_ASSET'), [candidate(1n, 100)])).toEqual({ kind: 'hold' });
  });
  it('credits a top score that clears the threshold with a clear lead', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 65), candidate(2n, 30)])).toEqual({ kind: 'credit', customerId: 1n });
  });
  it('sends a score below the threshold to review', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 50)])).toEqual({ kind: 'review' });
  });
  it('sends a close second place to review', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 70), candidate(2n, 51)])).toEqual({ kind: 'review' });
  });
  it('credits at exactly the threshold and margin', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 60), candidate(2n, 40)])).toEqual({ kind: 'credit', customerId: 1n });
  });
  it('refunds when nobody is a likely owner', () => {
    expect(suggest(exception('NO_MEMO'), [])).toEqual({ kind: 'refund' });
  });
});
