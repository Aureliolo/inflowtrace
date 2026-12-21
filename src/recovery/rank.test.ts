import fc from 'fast-check';
import deployments from '../../data/deployments.json' with { type: 'json' };
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import { classify } from './classify.ts';
import { alice, bob, deposit, evmSender, muxedAccount, treasury } from './fixtures.ts';
import { nearMiss, rankCandidates } from './rank.ts';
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
  it.each([[sandboxSender.address], [sandboxSender.address.toLowerCase()], [sandboxSender.stellar], [deployments.deployer]])('never takes %s for a customer wallet', (sender) => {
    const own: Customer = { ...alice, knownSenders: [sender] };
    expect(rankCandidates(exceptionOf({ sender }), [own], [{ sender, customerId: 258n }])).toEqual([]);
  });
});

describe('rankCandidates', () => {
  it('scores a sender seen before in the customer record', () => {
    const [top] = rankCandidates(exceptionOf({ sender: evmSender }), [alice, bob], []);
    expect(top?.customerId).toBe(258n);
    expect(top?.evidence).toEqual(['The same sender address was seen before for this customer.']);
  });
  it('scores a sender seen before in the history, ignoring address case', () => {
    const history = [{ sender: evmSender.toUpperCase().replace('0X', '0x'), customerId: 777n }];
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
    const ranked = rankCandidates(exceptionOf({ sender: evmSender, hookCustomerId: 777n, amount: treasury.minAmount - 1n }), [alice, bob], []);
    expect(ranked.map((c) => [c.customerId, c.score])).toEqual([[777n, 80], [258n, 50]]);
    expect(ranked[0]?.evidence).toEqual(["The recipient id 777 is exactly this customer's issued id."]);
  });
  it('ranks the customer a muxed address names exactly first', () => {
    const [top] = rankCandidates(exceptionOf({ sender: evmSender, destination: muxedAccount(777n), amount: treasury.minAmount - 1n }), [alice, bob], []);
    expect(top?.customerId).toBe(777n);
  });
  it('says a sender shared by several customers does not say whose the deposit is', () => {
    const twin: Customer = { ...bob, id: 100n, knownSenders: [evmSender] };
    const ranked = rankCandidates(exceptionOf({ sender: evmSender }), [alice, twin], []);
    for (const c of ranked) expect(c.evidence).toEqual(['The same sender address was seen before for 2 customers, so it does not say whose this is.']);
  });
  it('breaks a tie by the lower customer id', () => {
    const twin: Customer = { ...bob, id: 100n, knownSenders: [evmSender] };
    expect(rankCandidates(exceptionOf({ sender: evmSender }), [alice, twin], []).map((c) => c.customerId)).toEqual([100n, 258n]);
  });
});

const senders = ['0x' + '11'.repeat(20), '0x' + '22'.repeat(20)];
const customerArb = fc.record({
  id: fc.bigInt({ min: 100n, max: 999n }),
  label: fc.constant('c'),
  knownSenders: fc.subarray(senders),
  usualAmounts: fc.array(fc.bigInt({ min: 1n, max: 5n }), { maxLength: 2 }),
  openInvoices: fc.array(fc.record({ amount: fc.bigInt({ min: 1n, max: 5n }), reference: fc.stringMatching(/^INV-[0-9]{4}$/) }), { maxLength: 2 }),
});
const depositArb = fc.record({
  sender: fc.constantFrom(...senders),
  amount: fc.bigInt({ min: 1n, max: 5n }),
  memo: fc.option(fc.record({ type: fc.constant('text' as const), value: fc.stringMatching(/^INV-[0-9]{4}$/) }), { nil: null }),
  hookCustomerId: fc.option(fc.bigInt({ min: 100n, max: 999n }), { nil: null }),
});

describe('ranking properties', () => {
  it('is deterministic, whatever order the customers come in', () => {
    fc.assert(
      fc.property(fc.uniqueArray(customerArb, { selector: (c) => c.id }), depositArb, (customers, changes) => {
        const exception: Exception = { deposit: deposit(changes), reason: 'NO_MEMO', explanation: '' };
        const first = rankCandidates(exception, customers, []);
        expect(rankCandidates(exception, customers, [])).toEqual(first);
        expect(rankCandidates(exception, [...customers].reverse(), [])).toEqual(first);
      }),
    );
  });
  it('gives every candidate a positive score and evidence', () => {
    fc.assert(
      fc.property(fc.uniqueArray(customerArb, { selector: (c) => c.id }), depositArb, (customers, changes) => {
        const exception: Exception = { deposit: deposit(changes), reason: 'NO_MEMO', explanation: '' };
        for (const c of rankCandidates(exception, customers, [])) {
          expect(c.score).toBeGreaterThan(0);
          expect(c.evidence.length).toBeGreaterThan(0);
        }
      }),
    );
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
