import { describe, expect, it } from 'vitest';
import { analyse, matchInvoices } from './analyse.ts';
import { account, alice, bob, contract, deposit, evmSender, muxedAccount, treasury } from './fixtures.ts';
import { suggest } from './policy.ts';
import type { Deposit } from './types.ts';

const invoiceAmount = 1200_0000000n;
const credited = (kind: 'credit' | 'release'): Deposit =>
  deposit({
    txHash: 'paid',
    amount: invoiceAmount,
    sender: evmSender,
    chain: {
      network: 'testnet',
      ledger: 1,
      eventId: 'e',
      settled: { kind, txHash: 's', customerId: String(alice.id) },
    },
  });
const stray = deposit({ txHash: 'stray', amount: invoiceAmount, sender: evmSender });

function kindsOfStray(deposits: Deposit[]): readonly string[] {
  const item = analyse(deposits, [alice], treasury).find(
    (a) => a.status === 'exception' && a.exception.deposit.txHash === 'stray',
  );
  return item?.status === 'exception' ? (item.candidates[0]?.kinds ?? []) : [];
}

const payment = (ledger?: number): Deposit =>
  deposit({
    txHash: 'payment',
    sender: evmSender,
    destination: muxedAccount(bob.id),
    ...(ledger !== undefined && { chain: { network: 'testnet', ledger, eventId: 'p' } }),
  });
const senderKinds = (deposits: Deposit[]): string[] => {
  const item = analyse(deposits, [bob], treasury).find(
    (a) => a.status === 'exception' && a.exception.deposit.txHash === 'stray',
  );
  return item?.status === 'exception' ? item.candidates.flatMap((c) => c.kinds) : [];
};
const sentStray = (ledger?: number): Deposit =>
  deposit({
    txHash: 'stray',
    sender: evmSender,
    ...(ledger !== undefined && { chain: { network: 'testnet', ledger, eventId: 's' } }),
  });

describe('analyse', () => {
  it('ignores a sender match from a payment that arrived after the unmatched deposit', () => {
    expect(senderKinds([sentStray(10), payment(20)])).not.toContain('sender');
  });

  it('counts a sender match from a payment with a lower ledger, whatever the input order', () => {
    expect(senderKinds([sentStray(30), payment(20)])).toContain('sender');
    expect(senderKinds([payment(20), sentStray(30)])).toContain('sender');
  });

  it('orders deposits without a ledger by their place in the input', () => {
    expect(senderKinds([sentStray(), payment()])).not.toContain('sender');
    expect(senderKinds([payment(), sentStray()])).toContain('sender');
  });

  it('suggests the one customer of four earlier deposit transactions from the sender', () => {
    const paid = [1, 2, 3, 4].map((n) => deposit({ txHash: `p${String(n)}`, destination: muxedAccount(bob.id) }));
    const item = analyse([...paid, deposit({ txHash: 'late' })], [bob], treasury).at(-1);
    expect(item?.status === 'exception' ? item.candidates[0]?.kinds : []).toEqual(['steadySender']);
  });

  const paidBob = [1, 2, 3, 4].map((n) => deposit({ txHash: `p${String(n)}`, destination: muxedAccount(bob.id) }));
  const carol = { ...bob, id: 900n, label: 'Carol' };
  const creditedTo = (customerId: bigint, changes: Partial<Deposit> = {}): Deposit =>
    deposit({
      txHash: 'other',
      ...changes,
      chain: {
        network: 'testnet',
        ledger: 5,
        eventId: 'o',
        settled: { kind: 'credit', txHash: 'c', customerId: String(customerId) },
      },
    });
  const lastOf = (deposits: Deposit[]) => {
    const item = analyse(deposits, [bob, carol], treasury).at(-1);
    if (item?.status !== 'exception') throw new Error('fixture should be an exception');
    return item;
  };
  const unissued: Partial<Deposit> = { txHash: 'other', memo: { type: 'id', value: '555' } };

  it.each<[string, Deposit]>([
    ['was credited to another customer', creditedTo(900n)],
    ['named an id nobody was issued', deposit(unissued)],
    ['went to a muxed id nobody was issued', deposit({ txHash: 'other', destination: muxedAccount(555n) })],
  ])('does not call a sender steady when an earlier unmatched deposit %s', (_, other) => {
    expect(lastOf([...paidBob, other, deposit({ txHash: 'late' })]).candidates[0]?.kinds).toEqual(['sender']);
  });

  it.each<[string, Deposit]>([
    ['named nobody', deposit({ txHash: 'other' })],
    ['was credited to the same customer', creditedTo(777n, unissued)],
  ])('keeps a sender steady when an earlier unmatched deposit %s', (_, other) => {
    expect(lastOf([...paidBob, other, deposit({ txHash: 'late' })]).candidates[0]?.kinds).toEqual(['steadySender']);
  });

  it('leaves a steady sender that writes a memo one off another customer to a person', () => {
    const item = lastOf([...paidBob, deposit({ txHash: 'late', memo: { type: 'id', value: '901' } })]);
    expect(suggest(item.exception, item.candidates)).toEqual({ kind: 'review' });
  });

  it('keeps a credited invoice open for an unmatched deposit that arrived before the credit', () => {
    expect(kindsOfStray([stray, credited('credit')])).toContain('invoice');
  });

  it('stays fast with many strays', () => {
    const many = Array.from({ length: 1500 }, (_, i) =>
      deposit({
        txHash: `s${String(i)}`,
        sender: evmSender,
        amount: BigInt(i + 1),
        chain: { network: 'testnet', ledger: i + 1, eventId: `e${String(i)}` },
      }),
    );
    const start = process.cpuUsage();
    analyse(many, [alice], treasury);
    expect(process.cpuUsage(start).user).toBeLessThan(5_000_000);
  });

  it('stays fast when a stranger sends thousands of dust transfers', () => {
    const many = Array.from({ length: 4000 }, (_, i) =>
      deposit({
        txHash: `d${String(i)}`,
        sourceChain: 'stellar',
        sender: account,
        amount: 1n,
        destination: contract,
        chain: { network: 'testnet', ledger: i + 1, eventId: `e${String(i)}` },
      }),
    );
    const start = process.cpuUsage();
    expect(analyse(many, [alice], treasury)).toHaveLength(4000);
    expect(process.cpuUsage(start).user).toBeLessThan(10_000_000);
  }, 120_000);

  it('matches an unmatched deposit to an invoice that is still open', () => {
    expect(kindsOfStray([stray])).toContain('invoice');
  });

  it('still matches the credited deposit itself to its own invoice', () => {
    const paid = credited('credit');
    const item = analyse([paid], [alice], treasury)[0];
    expect(item?.status === 'exception' ? item.candidates[0]?.kinds : []).toContain('invoice');
  });

  it('closes an invoice that a fast transfer paid with its surplus', () => {
    const fast = { ...credited('credit'), amount: invoiceAmount + 27_000n, sourceChain: 0 };
    expect(kindsOfStray([fast, stray])).not.toContain('invoice');
  });

  it('keeps a recurring charge open after a payment and says what it is', () => {
    const charge = { ...alice, openInvoices: alice.openInvoices.map((i) => ({ ...i, recurring: true as const })) };
    const item = analyse([credited('credit'), stray], [charge], treasury)[1];
    expect(item?.status === 'exception' ? item.candidates[0]?.evidence.join(' ') : '').toContain(
      'recurring charge INV-1042',
    );
  });

  it.each(['credit', 'release'] as const)(
    'does not match an unmatched deposit to an invoice a settled %s already paid',
    (kind) => {
      expect(kindsOfStray([credited(kind), stray])).not.toContain('invoice');
    },
  );
});

describe('matchInvoices', () => {
  const invoice = { reference: 'INV-2', amount: 20_000_000n };
  const match = (amount: bigint, fee?: bigint, sourceChain: Deposit['sourceChain'] = 0) =>
    matchInvoices([invoice], [{ amount, fee, sourceChain }]);

  it('counts what the payer sent, so an arrival short by the transfer fee is paid', () => {
    expect(match(19_998_000n, 2000n)).toEqual({ open: [], settled: [{ invoice, fee: 2000n }] });
  });

  it('keeps an invoice open when the arrival is one unit short beyond the fee', () => {
    expect(match(19_997_999n, 2000n).open).toEqual([invoice]);
    expect(match(19_998_000n).open).toEqual([invoice]);
  });

  it('takes a small excess as paid and leaves a large one open, fee or not', () => {
    expect(match(20_020_000n, 2000n).open).toEqual([]);
    expect(match(20_020_001n, 2000n).open).toEqual([invoice]);
  });

  it('matches a plain Stellar payment by its exact amount only', () => {
    expect(match(20_000_000n, undefined, 'stellar')).toEqual({ open: [], settled: [{ invoice }] });
    expect(match(19_999_999n, undefined, 'stellar').open).toEqual([invoice]);
    expect(match(20_000_001n, undefined, 'stellar').open).toEqual([invoice]);
  });
});
