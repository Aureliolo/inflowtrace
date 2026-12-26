import { describe, expect, it } from 'vitest';
import type { DeskItem } from '../desk/items.ts';
import { NONCE, plain, stray } from '../web/testing.ts';
import { eventsOf as eventsFrom } from './events.ts';

const source = { treasury: 'C'.repeat(56), network: 'testnet' };
const eventsOf = (items: readonly DeskItem[]) => eventsFrom(items, source);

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
      id: `deposit.credited:0:${NONCE}`,
      type: 'deposit.credited',
      data: { amount: '1.20', customerId: '7' },
    });
  });

  it('gives no event for a deposit whose transaction was not read', () => {
    const chain = { network: 'testnet', ledger: 1, eventId: 'e', unread: true } as const;
    const item = stray();
    expect(eventsOf([{ ...item, deposit: { ...item.deposit, chain } }])).toEqual([]);
  });

  it('gives an open unmatched deposit one unmatched_deposit.received event with its reason', () => {
    const item = stray();
    expect(eventsOf([item])).toEqual([
      {
        id: `unmatched_deposit.received:0:${NONCE}`,
        type: 'unmatched_deposit.received',
        created: item.deposit.ledgerTime,
        data: {
          txHash: 'a'.repeat(64),
          amount: '0.10',
          reason: expect.any(String) as string,
          sender: '0x9eF2513068b57e791e193D9bB176216cA7182Fc6',
          sourceChain: 'ethereum-sepolia',
          ...source,
        },
      },
    ]);
  });

  it('adds an unmatched_deposit.refunded event, stamped with the refund time, for a refunded one', () => {
    const events = eventsOf([plain({}, { kind: 'refund', txHash: 'd'.repeat(64), at: 1_797_400_000 })]);
    expect(events.map((e) => e.type)).toEqual(['unmatched_deposit.received', 'unmatched_deposit.refunded']);
    expect(events[1]).toMatchObject({ created: 1_797_400_000, data: { settlementTx: 'd'.repeat(64) } });
  });

  it('adds an unmatched_deposit.credited event for a credit', () => {
    const events = eventsOf([plain({}, { kind: 'credit', txHash: 'd'.repeat(64), customerId: '7' })]);
    expect(events.map((e) => e.type)).toEqual(['unmatched_deposit.received', 'unmatched_deposit.credited']);
    expect(events[1]?.data).toMatchObject({ customerId: '7', settlementTx: 'd'.repeat(64) });
  });

  it('gives a released payment an event of its own', () => {
    const release = { kind: 'release', txHash: 'd'.repeat(64), customerId: '7', to: 'GPAYEE' } as const;
    const chain = { network: 'testnet', ledger: 1, eventId: 'e', settled: release } as const;
    const events = eventsOf([{ ...paid, deposit: { ...paid.deposit, chain } }]);
    expect(events.map((e) => e.type)).toEqual(['deposit.credited', 'deposit.released']);
    expect(events[1]).toMatchObject({
      id: 'deposit.released:e',
      data: { customerId: '7', to: 'GPAYEE', settlementTx: 'd'.repeat(64), ...source },
    });
  });

  it('keeps the credit of a released unmatched deposit under the credit transaction', () => {
    const released = { kind: 'release', txHash: 'd'.repeat(64), at: 1_797_500_000, customerId: '7' } as const;
    const events = eventsOf([plain({}, { ...released, creditTx: 'e'.repeat(64), creditAt: 1_797_400_000 })]);
    expect(events.map((e) => e.type)).toEqual([
      'unmatched_deposit.received',
      'unmatched_deposit.credited',
      'deposit.released',
    ]);
    expect(events[1]?.data['settlementTx']).toBe('e'.repeat(64));
    expect(events.slice(1).map((e) => e.created)).toEqual([1_797_400_000, 1_797_500_000]);
  });

  it('reports each recorded approval once per decision, with the second one needed', () => {
    const item = stray();
    const decision = {
      approver: { kind: 'pq', id: 'ab' },
      choice: { kind: 'credit', customerId: '7' },
      ledger: 1,
      at: 1_797_400_000,
    } as const;
    const events = eventsOf([{ ...item, deposit: { ...item.deposit, decisions: [decision] } }]);
    expect(events.map((e) => e.type)).toEqual(['unmatched_deposit.received', 'deposit.approval_recorded']);
    expect(events[1]).toMatchObject({
      id: `deposit.approval_recorded:0:${NONCE}:ab:credit:7:1`,
      created: 1_797_400_000,
      data: {
        choice: 'credit',
        customerId: '7',
        approver: 'ab',
        approverKind: 'pq',
        amount: '0.10',
        secondApprovalNeeded: 'true',
      },
    });
    const values = events.flatMap((e) => Object.values(e.data));
    expect(values.every((value) => typeof value === 'string')).toBe(true);
    const again = eventsOf([{ ...item, deposit: { ...item.deposit, decisions: [{ ...decision, ledger: 2 }] } }]);
    expect(again[1]?.id).not.toBe(events[1]?.id);
  });

  it('adds nothing for a payout', () => {
    expect(eventsOf([plain({}, { kind: 'payout', txHash: 'd'.repeat(64) })]).map((e) => e.type)).toEqual([
      'unmatched_deposit.received',
    ]);
  });
});
