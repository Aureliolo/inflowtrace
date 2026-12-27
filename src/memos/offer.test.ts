import { Networks, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk/base';
import { describe, expect, it } from 'vitest';
import { balanceIdOf, claimOffer, refundOffer, strayPayment } from './offer.ts';
import { address, HASH, POOL, SENDER } from './send-back.fake.ts';

const NOW = new Date('2026-12-22T15:00:00Z');
const read = (tx: Transaction) => TransactionBuilder.fromXdr(tx.toXdr(), Networks.TESTNET) as Transaction;

describe('the offer transactions', () => {
  it('sends the stray payment with no memo', () => {
    const tx = read(strayPayment(SENDER, '100', POOL, NOW));
    expect(tx.memo.type).toBe('none');
    expect(tx.operations).toMatchObject([{ type: 'payment', destination: POOL, amount: '5.0000000' }]);
    expect(tx.timeBounds?.maxTime).toBe(String(NOW.getTime() / 1000 + 60));
  });

  it('offers to the sender and the business, with the deposit as return memo', () => {
    const tx = read(refundOffer(POOL, '100', { sender: SENDER, hash: HASH }, NOW));
    expect(tx.source).toBe(POOL);
    expect(tx.memo.type).toBe('return');
    expect(Buffer.from(tx.memo.value as Uint8Array).toString('hex')).toBe(HASH);
    const [op] = tx.operations;
    expect(tx.operations).toHaveLength(1);
    expect(op?.type === 'createClaimableBalance' && op.claimants.map((c) => [c.destination, c.predicate.type])).toEqual(
      [
        [SENDER, 'claimPredicateUnconditional'],
        [POOL, 'claimPredicateUnconditional'],
      ],
    );
    expect(balanceIdOf(tx)).toMatch(/^0{8}[0-9a-f]{64}$/);
    expect(balanceIdOf(tx)).not.toBe(balanceIdOf(refundOffer(POOL, '101', { sender: SENDER, hash: HASH }, NOW)));
  });

  it('claims the balance it is given', () => {
    const balanceId = balanceIdOf(refundOffer(POOL, '100', { sender: SENDER, hash: HASH }, NOW));
    const tx = read(claimOffer(address(3), '7', balanceId, NOW));
    expect(tx.operations).toMatchObject([{ type: 'claimClaimableBalance', balanceId }]);
  });
});
