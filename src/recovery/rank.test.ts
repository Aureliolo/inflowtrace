import { matchInvoices } from './analyse.ts';
import * as fc from 'fast-check';
import deployments from '../../data/deployments.json' with { type: 'json' };
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import customersJson from '../../data/customers.json' with { type: 'json' };
import { classify } from './classify.ts';
import { parseCustomers } from './load.ts';
import { suggest } from './policy.ts';
import { alice, bob, deposit, evmSender, muxedAccount, treasury } from './fixtures.ts';
import { nearMiss, rankCandidates, type PastDeposit, invoiceFor } from './rank.ts';
import type { Customer, Deposit, Exception } from './types.ts';

function exceptionOf(changes: Partial<Deposit>): Exception {
  const result = classify(deposit(changes), [alice, bob], treasury);
  if (result.status !== 'exception') throw new Error('fixture should be an exception');
  return result;
}

describe('nearMiss', () => {
  it.each([
    ['INV-1042', 'INV-1024', true],
    ['INV-1042', 'INV-1043', true],
    ['INV-1042', 'INV-104', true],
    ['INV-1042', 'INV-1042', false],
    ['INV-1042', 'INV-2401', false],
    ['443', '43', true],
    ['12', '13', true],
    ['7', '17', false],
    ['999', '43', false],
  ])('%s against %s is %s', (a, b, expected) => {
    expect(nearMiss(a, b)).toBe(expected);
  });
});

describe('rankCandidates with our own keys', () => {
  it.each([
    [sandboxSender.address],
    [sandboxSender.address.toLowerCase()],
    [sandboxSender.stellar],
    [deployments.deployer],
  ])('never takes %s for a customer wallet', (sender) => {
    const own: Customer = { ...alice, knownSenders: [sender] };
    expect(rankCandidates(exceptionOf({ sender }), [own], [{ sender, customerId: 258n, txHash: 'past' }])).toEqual([]);
  });
});

describe('rankCandidates for a Test mode payment from our own key', () => {
  const { customers, treasury: demo } = parseCustomers(JSON.stringify(customersJson));
  const paid = (hookCustomerId: bigint, amount: bigint): Exception => {
    const result = classify(
      deposit({ sender: sandboxSender.address, hookCustomerId, amount, asset: demo.assets[0] ?? '' }),
      customers,
      demo,
    );
    if (result.status !== 'exception') throw new Error('fixture should be an exception');
    return result;
  };

  it('ranks the customer one id edit away at 70 or more, with no word about the sender, and suggests the credit', () => {
    const exception = paid(443n, 13_500_351n);
    const [top] = rankCandidates(exception, customers, []);
    expect(top).toMatchObject({ customerId: 43n, score: 70, kinds: ['invoice', 'nearId'] });
    expect(top?.evidence.join(' ')).not.toContain('sender');
    expect(suggest(exception, rankCandidates(exception, customers, []))).toEqual({ kind: 'credit', customerId: 43n });
  });

  it('names nobody for an id far from every customer, so it is refunded', () => {
    const exception = paid(999n, 10_000_260n);
    expect(rankCandidates(exception, customers, [])).toEqual([]);
    expect(suggest(exception, [])).toEqual({ kind: 'refund' });
  });
});

describe('rankCandidates amounts that a fast transfer can lift', () => {
  const invoiced: Customer = {
    ...alice,
    usualAmounts: [],
    openInvoices: [{ amount: 10_000_000n, reference: 'INV-1' }],
  };
  const evidence = (amount: bigint): readonly string[] =>
    rankCandidates(exceptionOf({ amount }), [invoiced], [])[0]?.evidence ?? [];

  it.each([[10_000_001n], [10_010_000n]])('counts %s as the invoice plus the fast fee margin', (amount) => {
    expect(evidence(amount)[0]).toContain(
      'is open invoice INV-1 (1.00) plus at most the 10 basis points a fast transfer can add',
    );
  });

  it.each([[10_010_001n], [9_989_999n]])('does not count %s as the invoice', (amount) => {
    expect(evidence(amount)).toEqual([]);
  });

  it('counts a deposit the transfer fee makes up to the invoice, and says so', () => {
    const [line] = rankCandidates(exceptionOf({ amount: 9_998_000n, fee: 2000n }), [invoiced], [])[0]?.evidence ?? [];
    expect(line).toBe(
      'The amount 0.9998 matches open invoice INV-1 (1.00) once the 0.0002 USDC transfer fee is counted.',
    );
    expect(rankCandidates(exceptionOf({ amount: 9_997_999n, fee: 2000n }), [invoiced], [])).toEqual([]);
  });

  it('names the invoice that crediting closes, the closest one before the first listed', () => {
    const open = [
      { reference: 'INV-FAR', amount: 9_999_000n },
      { reference: 'INV-CLOSE', amount: 10_000_000n },
    ];
    const arrived = { amount: 9_998_500n, fee: 2000n, sourceChain: 6 as const, memo: null };
    expect(invoiceFor(open, arrived)).toBe(open[1]);
    expect(matchInvoices(open, [arrived]).settled.map((s) => s.invoice)).toEqual([open[1]]);
  });

  it('claims no fast transfer for a deposit that did not come by CCTP from an EVM chain', () => {
    expect(rankCandidates(exceptionOf({ amount: 10_000_001n, sourceChain: 'stellar' }), [invoiced], [])).toEqual([]);
  });
});

describe('rankCandidates', () => {
  it('scores a sender seen before in the customer record', () => {
    const [top] = rankCandidates(exceptionOf({ sender: evmSender }), [alice, bob], []);
    expect(top?.customerId).toBe(258n);
    expect(top?.evidence).toEqual(['The same sender address was seen before for this customer.']);
  });
  it('scores a sender seen before in the history, ignoring address case', () => {
    const history = [{ sender: evmSender.toUpperCase().replace('0X', '0x'), customerId: 777n, txHash: 'past' }];
    expect(rankCandidates(exceptionOf({ sender: evmSender }), [bob], history).map((c) => c.customerId)).toEqual([777n]);
  });
  it('scores an amount that equals an open invoice', () => {
    const [top] = rankCandidates(exceptionOf({ amount: 1200_0000000n }), [alice, bob], []);
    expect(top?.evidence).toEqual(['The amount 1200.00 equals open invoice INV-1042.']);
  });
  it('scores a usual amount lower than an invoice', () => {
    const [top] = rankCandidates(exceptionOf({ amount: 250_0000000n }), [alice], []);
    expect(top?.score).toBe(15);
  });
  it('scores a memo with digits swapped', () => {
    const [top] = rankCandidates(exceptionOf({ memo: { type: 'text', value: 'INV-1024' } }), [alice, bob], []);
    expect(top?.evidence).toEqual(['The memo "INV-1024" is one edit from the issued "INV-1042".']);
  });
  it('scores a muxed id one edit from an issued one', () => {
    const [top] = rankCandidates(exceptionOf({ destination: muxedAccount(259n) }), [alice, bob], []);
    expect(top?.evidence).toEqual(['The recipient id 259 is one edit from the issued id 258.']);
  });
  it('adds the scores of all evidence and ranks the stronger customer first', () => {
    const ranked = rankCandidates(exceptionOf({ sender: evmSender, amount: 1200_0000000n }), [bob, alice], []);
    expect(ranked.map((c) => [c.customerId, c.score])).toEqual([[258n, 80]]);
  });
  it('gives no candidate and no score without evidence', () => {
    expect(rankCandidates(exceptionOf({}), [alice, bob], [])).toEqual([]);
  });
  it('ranks the customer a hook names exactly above one that only shared the sender', () => {
    const ranked = rankCandidates(
      exceptionOf({ sender: evmSender, hookCustomerId: 777n, amount: treasury.minAmount - 1n }),
      [alice, bob],
      [],
    );
    expect(ranked.map((c) => [c.customerId, c.score])).toEqual([
      [777n, 80],
      [258n, 50],
    ]);
    expect(ranked[0]?.evidence).toEqual(["The recipient id 777 is exactly this customer's issued id."]);
  });
  it('ranks the customer a muxed address names exactly first', () => {
    const [top] = rankCandidates(
      exceptionOf({ sender: evmSender, destination: muxedAccount(777n), amount: treasury.minAmount - 1n }),
      [alice, bob],
      [],
    );
    expect(top?.customerId).toBe(777n);
  });
  it('says a sender shared by several customers does not say whose the deposit is', () => {
    const twin: Customer = { ...bob, id: 100n, knownSenders: [evmSender] };
    const ranked = rankCandidates(exceptionOf({ sender: evmSender }), [alice, twin], []);
    for (const c of ranked)
      expect(c.evidence).toEqual([
        'The same sender address was seen before for 2 customers, so it does not say whose this is.',
      ]);
  });
  it('breaks a tie by the lower customer id', () => {
    const twin: Customer = { ...bob, id: 100n, knownSenders: [evmSender] };
    expect(rankCandidates(exceptionOf({ sender: evmSender }), [alice, twin], []).map((c) => c.customerId)).toEqual([
      100n,
      258n,
    ]);
  });
});

describe('rankCandidates for a steady sender', () => {
  const past = (sender: string, txHashes: readonly string[]): PastDeposit[] =>
    txHashes.map((txHash) => ({ sender, customerId: 777n, txHash }));
  const kinds = (sender: string, history: PastDeposit[]) =>
    rankCandidates(exceptionOf({ sender }), [bob], history)[0]?.kinds;

  it('never counts our own key as a steady sender', () => {
    const own = sandboxSender.address;
    expect(kinds(own, past(own, ['a', 'b', 'c', 'd']))).toBeUndefined();
  });

  it('does not count the deposit itself as an earlier one', () => {
    const { txHash } = exceptionOf({ sender: evmSender }).deposit;
    expect(kinds(evmSender, past(evmSender, ['a', 'b', 'c', txHash]))).toEqual(['sender']);
  });

  it('matches the earlier deposits whatever the case of the address', () => {
    const upper = evmSender.toUpperCase().replace('0X', '0x');
    expect(kinds(evmSender, past(upper, ['a', 'b', 'c', 'd']))).toEqual(['steadySender']);
  });
});

const senders = ['0x' + '11'.repeat(20), '0x' + '22'.repeat(20)];
const customerArb = fc.record({
  id: fc.bigInt({ min: 100n, max: 999n }),
  label: fc.constant('c'),
  knownSenders: fc.subarray(senders),
  usualAmounts: fc.array(fc.bigInt({ min: 1n, max: 5n }), { maxLength: 2 }),
  openInvoices: fc.array(
    fc.record({ amount: fc.bigInt({ min: 1n, max: 5n }), reference: fc.stringMatching(/^INV-[0-9]{4}$/) }),
    { maxLength: 2 },
  ),
});
const depositArb = fc.record({
  sender: fc.constantFrom(...senders),
  amount: fc.bigInt({ min: 1n, max: 5n }),
  memo: fc.option(fc.record({ type: fc.constant('text' as const), value: fc.stringMatching(/^INV-[0-9]{4}$/) }), {
    nil: null,
  }),
  hookCustomerId: fc.option(fc.bigInt({ min: 100n, max: 999n }), { nil: null }),
});

describe('ranking properties', () => {
  const forAnyRanking = (check: (customers: Customer[], exception: Exception) => void): Promise<void> =>
    fc.assert(
      fc.property(fc.uniqueArray(customerArb, { selector: (c) => c.id }), depositArb, (customers, changes) => {
        check(customers, { deposit: deposit(changes), reason: 'NO_MEMO', explanation: '' });
      }),
    );

  it('is deterministic, whatever order the customers come in', async () => {
    await forAnyRanking((customers, exception) => {
      const first = rankCandidates(exception, customers, []);
      expect(rankCandidates(exception, customers, [])).toEqual(first);
      expect(rankCandidates(exception, [...customers].reverse(), [])).toEqual(first);
    });
  });
  it('gives every candidate a positive score and evidence', async () => {
    await forAnyRanking((customers, exception) => {
      for (const c of rankCandidates(exception, customers, [])) {
        expect(c.score).toBeGreaterThan(0);
        expect(c.evidence.length).toBeGreaterThan(0);
      }
    });
  });
});

describe('rankCandidates for a wrong-type memo', () => {
  it('names the customer whose exact id sits in a text memo that classify typed as the wrong type', () => {
    const exception = exceptionOf({ memo: { type: 'text', value: '258' } });
    expect(exception.reason).toBe('MEMO_WRONG_TYPE');
    const [top] = rankCandidates(exception, [alice, bob], []);
    expect([top?.customerId, top?.score, top?.kinds]).toEqual([258n, 80, ['exactId']]);
    expect(top?.evidence).toEqual(['The memo "258" is exactly this customer\'s issued id, but it is not an id memo.']);
  });
  it('ignores a hash memo, which cannot carry an id', () => {
    const exception = exceptionOf({ memo: { type: 'hash', value: '258' } });
    expect(rankCandidates(exception, [alice, bob], [])).toEqual([]);
  });
  it('ignores a text memo that is an id nobody was issued', () => {
    const exception = exceptionOf({ memo: { type: 'text', value: '999' } });
    expect(rankCandidates(exception, [alice, bob], [])).toEqual([]);
  });
  it('adds the memo to other evidence for the same customer', () => {
    const exception = exceptionOf({ memo: { type: 'text', value: '258' }, sender: evmSender });
    expect(rankCandidates(exception, [alice, bob], []).map((c) => [c.customerId, c.score])).toEqual([[258n, 130]]);
  });
});

describe('rankCandidates for a steady sender', () => {
  const sender = '0x' + 'ef'.repeat(20);
  const from = (...customerIds: bigint[]): PastDeposit[] =>
    customerIds.map((customerId, i) => ({ sender, customerId, txHash: `t${String(i)}` }));
  const carol: Customer = { ...bob, id: 900n, label: 'Carol' };
  const decide = (history: PastDeposit[], others: Customer[] = [carol], amount = 1n * 10_000_000n) => {
    const exception = exceptionOf({ sender, amount });
    const ranked = rankCandidates(exception, [bob, ...others], history);
    return { ranked, choice: suggest(exception, ranked) };
  };

  it('credits after four earlier deposits, all to one customer, and says so in place of the sender line', () => {
    const { ranked, choice } = decide(from(777n, 777n, 777n, 777n, 777n));
    expect(ranked).toMatchObject([
      {
        customerId: 777n,
        score: 65,
        kinds: ['steadySender'],
        evidence: ['5 earlier deposits from this sender, all for this customer.'],
      },
    ]);
    expect(choice).toEqual({ kind: 'credit', customerId: 777n });
  });

  it.each<[string, PastDeposit[], Customer[]]>([
    ['three deposits', from(777n, 777n, 777n), [carol]],
    ['four in one transaction', from(777n, 777n, 777n, 777n).map((h) => ({ ...h, txHash: 't0' })), [carol]],
    ['one of five for another customer', from(777n, 777n, 777n, 777n, 900n), [carol]],
    ['the sender listed by another customer', from(777n, 777n, 777n, 777n), [{ ...carol, knownSenders: [sender] }]],
  ])('leaves %s to a person', (_, history, others) => {
    const { ranked, choice } = decide(history, others);
    expect(ranked.flatMap((c) => c.kinds)).not.toContain('steadySender');
    expect(choice).toEqual({ kind: 'review' });
  });

  it("outweighs another customer's open invoice", () => {
    const invoiced: Customer = { ...carol, openInvoices: [{ amount: 5_0000000n, reference: 'INV-9' }] };
    const { choice } = decide(from(777n, 777n, 777n, 777n), [invoiced], 5_0000000n);
    expect(choice).toEqual({ kind: 'credit', customerId: 777n });
  });
});

describe('rankCandidates for a text memo with leading zeros', () => {
  it.each(['00258', '0258'])('names the customer with that ID as a likely owner for %s', (value) => {
    const [top] = rankCandidates(exceptionOf({ memo: { type: 'text', value } }), [alice, bob], []);
    expect([top?.customerId, top?.kinds]).toEqual([258n, ['exactId']]);
    expect(top?.evidence).toEqual([`The memo "${value}" is this customer's issued id, but it is not an id memo.`]);
  });
});
