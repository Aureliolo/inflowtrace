import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../demo/demo.ts';
import { plain, stray } from '../web/testing.ts';
import { eventsOf } from './events.ts';

const paid = {
  ...stray({ txHash: 'c'.repeat(64), amount: 12_000_000n }),
  status: 'paid',
  customerId: 7n,
  customer: 'Bob GmbH',
  via: 'hook',
} as unknown as DeskItem;

describe('the events of a desk', () => {
  it('gives a credited deposit one deposit.credited event with the customer', () => {
    const [event, ...rest] = eventsOf([paid]);
    expect(rest).toEqual([]);
    expect(event).toMatchObject({
      id: `deposit.credited:${'c'.repeat(64)}`,
      type: 'deposit.credited',
      data: { amount: '1.20', customerId: '7' },
    });
  });

  it('gives an open unmatched deposit one unmatched_deposit.received event with its reason', () => {
    const item = stray();
    expect(eventsOf([item])).toEqual([
      {
        id: `unmatched_deposit.received:${'a'.repeat(64)}`,
        type: 'unmatched_deposit.received',
        created: item.deposit.ledgerTime,
        data: { txHash: 'a'.repeat(64), amount: '0.10', reason: expect.any(String) as string },
      },
    ]);
  });

  it('adds an unmatched_deposit.refunded event, stamped with the refund time, for a refunded one', () => {
    const events = eventsOf([plain({}, { kind: 'refund', txHash: 'd'.repeat(64), at: 1_797_400_000 })]);
    expect(events.map((e) => e.type)).toEqual(['unmatched_deposit.received', 'unmatched_deposit.refunded']);
    expect(events[1]).toMatchObject({ created: 1_797_400_000, data: { settlementTx: 'd'.repeat(64) } });
  });

  it.each(['credit', 'release'] as const)('adds an unmatched_deposit.credited event for a %s', (kind) => {
    const events = eventsOf([plain({}, { kind, txHash: 'd'.repeat(64), customerId: '7' })]);
    expect(events.map((e) => e.type)).toEqual(['unmatched_deposit.received', 'unmatched_deposit.credited']);
    expect(events[1]?.data).toMatchObject({ customerId: '7', settlementTx: 'd'.repeat(64) });
  });

  it('adds nothing for a payout', () => {
    expect(eventsOf([plain({}, { kind: 'payout', txHash: 'd'.repeat(64) })]).map((e) => e.type)).toEqual([
      'unmatched_deposit.received',
    ]);
  });
});
