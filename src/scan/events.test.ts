import { nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { bookedArrivals, settlement, type RawEvent } from './scan.ts';

const nonce = new Uint8Array(32);
const u32 = nativeToScVal(0, { type: 'u32' });
const event = (name: string, data: object): RawEvent => ({
  id: '1',
  contractId: 'contract',
  ledger: 1,
  ledgerClosedAt: '2026-12-15T12:00:00Z',
  txHash: 'a',
  topic: [nativeToScVal(name, { type: 'symbol' }).toXdr('base64')],
  value: nativeToScVal(data).toXdr('base64'),
});

describe('a malformed event', () => {
  it('is refused as an arrival', () => {
    const data = { source_domain: u32, nonce, amount: 'nine' };
    expect(() => bookedArrivals([event('arrival', data)], 'contract')).toThrow('Malformed arrival event: amount');
  });

  it.each([
    ['paid_out', 'amount', { deposit: nonce, approver: 'someone' }],
    ['refunded', 'amount', { source_domain: u32, nonce }],
    ['refunded_pq', 'nonce', { source_domain: u32, amount: 9n }],
    ['credited', 'customer_id', { source_domain: u32, nonce, amount: 9n }],
    ['released', 'customer_id', { source_domain: u32, nonce, amount: 9n }],
  ])('is refused as %s without its %s', (name, field, data) => {
    const found = event(name, data);
    const topics = found.topic.map((topic) => xdr.ScVal.fromXdr(topic, 'base64'));
    expect(() => settlement(found, topics)).toThrow(`Malformed ${name} event: ${field}`);
  });
});
