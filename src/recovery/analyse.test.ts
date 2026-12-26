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
    ['wrote that id with leading zeros', deposit({ txHash: 'other', memo: { type: 'text', value: '00777' } })],
  ])('keeps a sender steady when an earlier unmatched deposit %s', (_, other) => {
    expect(lastOf([...paidBob, other, deposit({ txHash: 'late' })]).candidates[0]?.kinds).toEqual(['steadySender']);
  });

  it('leaves a steady sender that writes a memo one off another customer to a person', () => {
    const item = lastOf([...paidBob, deposit({ txHash: 'late', memo: { type: 'id', value: '901' } })]);
    expect(suggest(item.exception, item.candidates)).toEqual({ kind: 'review' });
  });

  it('does not offer an invoice that a later credit paid', () => {
    expect(kindsOfStray([stray, credited('credit')])).not.toContain('invoice');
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
    const fast = { ...credited('credit'), amount: invoiceAmount + 27_000n, fee: 30_000n, sourceChain: 0 };
    expect(kindsOfStray([fast, stray])).not.toContain('invoice');
  });

  it('closes an invoice a payment covered once its transfer fee is counted', () => {
    const short = { ...credited('credit'), amount: invoiceAmount - 27_000n, fee: 27_000n, sourceChain: 0 };
    expect(kindsOfStray([short, stray])).not.toContain('invoice');
    expect(kindsOfStray([{ ...short, fee: 26_999n }, stray])).toContain('invoice');
  });

  it('keeps a recurring charge open after a payment and says what it is', () => {
    const charge = { ...alice, openInvoices: alice.openInvoices.map((i) => ({ ...i, recurring: true as const })) };
    const item = analyse([credited('credit'), stray], [charge], treasury)[1];
    expect(item?.status === 'exception' ? item.candidates[0]?.evidence.join(' ') : '').toContain(
      'recurring charge INV-1042',
    );
  });

  it('does not match an unmatched deposit to an invoice a matched payment paid, earlier or later', () => {
    const matched = deposit({
      txHash: 'paid',
      amount: invoiceAmount,
      sender: evmSender,
      destination: muxedAccount(alice.id),
    });
    expect(kindsOfStray([matched, stray])).not.toContain('invoice');
    expect(analyse([stray, matched], [alice], treasury)[0]).not.toMatchObject({
      candidates: [{ invoice: expect.anything() as unknown }],
    });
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
  const match = (amount: bigint, fee?: bigint) => matchInvoices([invoice], [{ amount, fee }]);

  it('reads payments oldest first, whatever order they are listed in', () => {
    const newer = { amount: 19_998_000n, fee: 2000n, time: 2 };
    const older = { amount: 19_997_000n, fee: 3000n, time: 1 };
    expect(matchInvoices([invoice], [newer, older]).settled).toEqual([{ invoice, covered: 3000n, time: 1 }]);
  });

  it('counts the transfer fee, so an arrival short by it is paid', () => {
    expect(match(19_998_000n, 2000n)).toEqual({ open: [], settled: [{ invoice, covered: 2000n }] });
  });

  it('keeps an invoice open when the arrival is one unit short beyond the fee', () => {
    expect(match(19_997_999n, 2000n).open).toEqual([invoice]);
    expect(match(19_998_000n).open).toEqual([invoice]);
  });

  it('names no fee when the arrival alone reaches the amount', () => {
    expect(match(20_000_000n, 2000n)).toEqual({ open: [], settled: [{ invoice }] });
    expect(match(20_002_000n, 2000n)).toEqual({ open: [], settled: [{ invoice }] });
  });

  it('leaves an invoice open for a payment above it by more than the fee', () => {
    expect(match(20_002_001n, 2000n).open).toEqual([invoice]);
    expect(match(20_000_001n).open).toEqual([invoice]);
  });

  it('allows 10 basis points for a fee not recorded, on a cross-chain arrival only', () => {
    const arrived = (amount: bigint, sourceChain: 6 | 'stellar') => matchInvoices([invoice], [{ amount, sourceChain }]);
    expect(arrived(19_998_000n, 6)).toEqual({ open: [], settled: [{ invoice }] });
    expect(arrived(20_002_000n, 6).open).toEqual([]);
    expect(arrived(19_979_999n, 6).open).toEqual([invoice]);
    expect(arrived(19_998_000n, 'stellar').open).toEqual([invoice]);
  });

  it('takes the exact amount before the one the fee reaches', () => {
    const low = { reference: 'INV-LOW', amount: 10_000_000_000n };
    const high = { reference: 'INV-HIGH', amount: 10_005_000_000n };
    const { open, settled } = matchInvoices([low, high], [{ amount: 10_003_700_000n, fee: 1_300_000n }]);
    expect(open).toEqual([low]);
    expect(settled).toEqual([{ invoice: high, covered: 1_300_000n }]);
    const both = matchInvoices([low, high], [{ amount: 10_003_700_000n, fee: 5_000_000n }, { amount: low.amount }]);
    expect(both.open).toEqual([]);
  });
});

describe('a sender the ledger does not name', () => {
  const sender = `unknown (arrived through ${contract})`;

  it('is never a payer, however often it matched before', () => {
    const paid = [1, 2, 3, 4].map((n) => deposit({ txHash: String(n), sender, destination: muxedAccount(bob.id) }));
    const listed = { ...bob, knownSenders: [sender] };
    const item = analyse([...paid, deposit({ txHash: 'stray', sender })], [listed], treasury).at(-1);
    expect(item?.status === 'exception' ? item.candidates : undefined).toEqual([]);
  });
});
