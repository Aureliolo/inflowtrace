import { describe, expect, it } from 'vitest';
import type { Candidate } from './rank.ts';
import { POLICY_NOTE, suggest } from './policy.ts';
import type { Exception } from './types.ts';
import { deposit } from './fixtures.ts';

const exception = (reason: Exception['reason']): Exception => ({ deposit: deposit(), reason, explanation: '' });
const candidate = (customerId: bigint, score: number, kinds: Candidate['kinds'] = ['invoice']): Candidate => ({
  customerId,
  label: 'c',
  score,
  evidence: ['e'],
  kinds,
});

describe('suggest', () => {
  it('holds a dust amount even when one owner is certain', () => {
    expect(suggest(exception('AMOUNT_DUST'), [candidate(1n, 100)])).toEqual({ kind: 'hold' });
  });
  it('holds a wrong-asset deposit even when one owner is certain', () => {
    expect(suggest(exception('WRONG_ASSET'), [candidate(1n, 100)])).toEqual({ kind: 'hold' });
  });
  it('holds a Stellar deposit nobody is named for, and refunds one burned on another chain', () => {
    const stellar = { ...exception('NO_MEMO'), deposit: deposit({ sourceChain: 'stellar' }) };
    expect(suggest(stellar, [])).toEqual({ kind: 'hold' });
    expect(suggest(exception('NO_MEMO'), [])).toEqual({ kind: 'refund' });
  });
  it('sends a never-issued id with only a steady sender to review', () => {
    const steady = candidate(1n, 65, ['steadySender']);
    expect(suggest(exception('HOOK_RECIPIENT_INVALID'), [steady])).toEqual({ kind: 'review' });
  });
  it('credits a top score that clears the threshold with a clear lead', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 65), candidate(2n, 30)])).toEqual({
      kind: 'credit',
      customerId: 1n,
    });
  });
  it('sends a score below the threshold to review', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 50)])).toEqual({ kind: 'review' });
  });
  it('sends a close second place to review', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 70), candidate(2n, 51)])).toEqual({ kind: 'review' });
  });
  it('credits at exactly the threshold and margin', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 60), candidate(2n, 40)])).toEqual({
      kind: 'credit',
      customerId: 1n,
    });
  });
  it('sends a never-issued id to review when only the sender and a usual amount match', () => {
    for (const reason of ['HOOK_RECIPIENT_INVALID', 'UNKNOWN_MUXED_ID', 'UNKNOWN_MEMO', 'MEMO_WRONG_TYPE'] as const) {
      expect(suggest(exception(reason), [candidate(1n, 65, ['sender', 'usualAmount'])])).toEqual({ kind: 'review' });
    }
  });
  it('credits a never-issued id when an open invoice backs the sender', () => {
    expect(suggest(exception('HOOK_RECIPIENT_INVALID'), [candidate(1n, 80, ['sender', 'invoice'])])).toEqual({
      kind: 'credit',
      customerId: 1n,
    });
  });
  it('still credits another reason on the sender and a usual amount', () => {
    expect(suggest(exception('NO_MEMO'), [candidate(1n, 65, ['sender', 'usualAmount'])])).toEqual({
      kind: 'credit',
      customerId: 1n,
    });
  });
  it('holds a below-minimum deposit to the plain address even when one owner is likely', () => {
    expect(suggest({ ...exception('PLAIN_TREASURY_ADDRESS'), belowMinimum: true }, [candidate(1n, 65)])).toEqual({
      kind: 'hold',
    });
  });
  it('never refunds or credits a Stellar transfer to the plain address', () => {
    const stray: Exception = {
      deposit: deposit({ sourceChain: 'stellar' }),
      reason: 'PLAIN_TREASURY_ADDRESS',
      explanation: '',
    };
    expect(suggest(stray, [])).toEqual({ kind: 'hold' });
    expect(suggest(stray, [candidate(1n, 65)])).toEqual({ kind: 'hold' });
  });
  it('refunds when nobody is a likely owner', () => {
    expect(suggest(exception('NO_MEMO'), [])).toEqual({ kind: 'refund' });
  });
  it('says in its note that an unowned Stellar deposit is held and only a cross-chain one is refunded', () => {
    expect(POLICY_NOTE).toContain('burned on another chain is refunded');
    expect(POLICY_NOTE).toContain('Stellar account has no burner to refund, so it is held');
  });
});
