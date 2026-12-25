import { describe, expect, it } from 'vitest';
import { parseCustomers, parseDeposits } from './load.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { evmSender } from './fixtures.ts';

const file = (changes: Record<string, unknown>): string =>
  JSON.stringify([
    {
      txHash: 't',
      ledgerTime: 1,
      sourceChain: 6,
      sender: evmSender,
      amount: '1',
      asset: 'x',
      destination: 'x',
      memo: null,
      hookCustomerId: null,
      ...changes,
    },
  ]);

describe('parseCustomers', () => {
  it('reads which invoice is a recurring charge', () => {
    const openInvoices = [
      { amount: '1', reference: 'A' },
      { amount: '2', reference: 'B', recurring: true },
    ];
    const customer = { id: '43', label: 'x', knownSenders: [], usualAmounts: [], openInvoices };
    const file = JSON.stringify({ treasury: { assets: [] }, customers: [customer] });
    expect(parseCustomers(file).customers[0]?.openInvoices.map((i) => i.recurring)).toEqual([undefined, true]);
  });
});

describe('parseDeposits', () => {
  it('refuses an integer given as a JSON number', () => {
    expect(() => parseDeposits(file({ hookCustomerId: 0 }).replace('0', '9007199254740993'))).toThrow();
  });
  it('refuses an empty, negative or oversized integer string', () => {
    for (const amount of ['', '-5', '18446744073709551616']) expect(() => parseDeposits(file({ amount }))).toThrow();
  });
  it('reads the transfer fee where one was taken', () => {
    expect(parseDeposits(file({ fee: '2000' }))[0]?.fee).toBe(2000n);
  });
  it('keeps a u64 id exact', () => {
    expect(parseDeposits(file({ hookCustomerId: '9007199254740993' }))[0]?.hookCustomerId).toBe(9007199254740993n);
  });
  it('refuses a source chain that is not supported', () => {
    for (const sourceChain of [999, -1, 1.5, 'solana']) expect(() => parseDeposits(file({ sourceChain }))).toThrow();
  });
});

describe('parseDeposits decisions', () => {
  it('reads an empty list as no decision and keeps the unread mark', () => {
    const [parsed] = parseDeposits(file({ decisions: [], approvalsUnread: true }));
    expect(parsed).not.toHaveProperty('decisions');
    expect(parsed).toHaveProperty('approvalsUnread', true);
  });
});

describe('parseDeposits settled', () => {
  it('keeps where a payout went', () => {
    const chain = { network: 'testnet', ledger: 1, eventId: 'e' };
    expect(
      parseDeposits(file({ chain: { ...chain, settled: { kind: 'payout', txHash: 'h', to: 'GDEST' } } }))[0]?.chain
        ?.settled,
    ).toMatchObject({ to: 'GDEST' });
  });

  const chain = { network: 'testnet', ledger: 1, eventId: 'e' };
  it('reads how the treasury settled an unmatched deposit', () => {
    const settled = { kind: 'credit', txHash: 'h', customerId: '43' };
    expect(parseDeposits(file({ chain: { ...chain, settled } }))[0]?.chain?.settled).toEqual(settled);
    for (const kind of ['refund', 'release', 'payout']) {
      expect(parseDeposits(file({ chain: { ...chain, settled: { kind, txHash: 'h' } } }))[0]?.chain?.settled).toEqual({
        kind,
        txHash: 'h',
      });
    }
  });
  it('reads that a post-quantum key approved it', () => {
    const settled = { kind: 'refund', txHash: 'h', approver: 'ab', postQuantum: true };
    expect(parseDeposits(file({ chain: { ...chain, settled } }))[0]?.chain?.settled).toEqual(settled);
  });
  it('reads the credit transaction of a release, and the burn transaction and the delivering account of a CCTP arrival', () => {
    const settled = { kind: 'release', txHash: 'h', customerId: '43', creditTx: 'c', creditAt: 1_797_336_000 };
    const cctp = { sourceDomain: 0, nonce: 'n', sender: 's', burnTx: '0xb', deliveredBy: 'GRELAYER' };
    const [deposit] = parseDeposits(file({ chain: { ...chain, settled, cctp } }));
    expect(deposit?.chain?.settled).toEqual(settled);
    expect(deposit?.chain?.cctp).toEqual(cctp);
  });
  it('reads who settled it, when, and the amount the event moved', () => {
    const settled = { kind: 'payout', txHash: 'h', approver: 'GAPPROVER', at: 1_797_336_000, amount: '5000000' };
    expect(parseDeposits(file({ chain: { ...chain, settled } }))[0]?.chain?.settled).toEqual({
      ...settled,
      amount: 5_000_000n,
    });
  });
  it('refuses a settled kind that is neither', () => {
    expect(() => parseDeposits(file({ chain: { ...chain, settled: { kind: 'hold', txHash: 'h' } } }))).toThrow(
      /"refund", "credit", "release" or "payout"/,
    );
  });
});

describe('parseCustomers', () => {
  const customers = (minAmount?: string): string =>
    JSON.stringify({ customers: [], treasury: { assets: [], ...(minAmount === undefined ? {} : { minAmount }) } });
  it('always uses the minimum the burn guard enforces', () => {
    expect(parseCustomers(customers()).treasury.minAmount).toBe(MIN_ATTRIBUTABLE);
    expect(parseCustomers(customers(MIN_ATTRIBUTABLE.toString())).treasury.minAmount).toBe(MIN_ATTRIBUTABLE);
  });
  it('refuses a minAmount that differs from the guard minimum', () => {
    expect(() => parseCustomers(customers('50000000'))).toThrow(/fixed at/);
  });
});
