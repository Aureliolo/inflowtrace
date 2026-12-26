import { describe, expect, it } from 'vitest';
import type { StrayItem } from '../desk/html.ts';
import { SETTLED_BADGES } from './badges.ts';
import { checkable, decisionCard, defaultPick, type DecisionView } from './decision-card.ts';
import type { Wallet } from './freighter.ts';
import type { Simulation } from './simulate.ts';
import { NONCE, config, stray } from './testing.ts';
import { approveChoice, progressOf, unmatchedView, type Flight, type UnmatchedFacts } from './unmatched.ts';

const NOW = Date.UTC(2026, 11, 24, 9, 0) / 1000;
const approver: Wallet = {
  status: 'approver',
  address: 'G',
  name: 'Treasury approver',
  signer: { publicKey: () => 'G', signTransaction: (tx) => Promise.resolve(tx) },
};
const facts: UnmatchedFacts = {
  treasury: config.treasury,
  customers: config.customers,
  issued: ['43', '258'],
  earlier: [],
  wallet: approver,
  approver: 'G',
};
const OK: Simulation = { ok: true };

const item = stray({ hookCustomerId: 999n });
const strong: StrayItem = {
  ...item,
  candidates: [{ customerId: 43n, label: 'Alice Ltd', kinds: ['nearId', 'invoice'], score: 90, evidence: [] }],
  choice: { kind: 'credit', customerId: 43n },
};

const button = (view: DecisionView): string =>
  /<button [^>]*main-act[^>]*>/.exec(decisionCard(view, { picked: defaultPick(view), check: OK }, NOW))?.[0] ?? '';

describe('the card on Unmatched', () => {
  it('checks a strong match by itself and turns the button on', () => {
    const view = unmatchedView(strong, facts);
    expect(defaultPick(view)).toBe('credit:43');
    expect(checkable(view, defaultPick(view))).toBe(true);
    expect(button(view)).not.toContain('aria-disabled="true"');
  });

  it('says it is looking for a wallet as soon as the press is made', () => {
    expect(unmatchedView(strong, { ...facts, wallet: undefined, looking: true }).wallet).toEqual({
      kind: 'none',
      looking: true,
    });
  });

  it('hands the card the reason of a failed approval and whether another one is running', () => {
    expect(unmatchedView(strong, { ...facts, failure: 'No.', busy: true })).toMatchObject({
      failure: 'No.',
      busy: true,
    });
  });

  it('offers approve only to the key the holding treasury accepts, and names that key', () => {
    const view = unmatchedView(strong, { ...facts, approver: 'GOTHER' });
    expect(checkable(view, defaultPick(view))).toBe(false);
    expect(button(view)).toContain('aria-disabled="true"');
    expect(decisionCard(view, { picked: defaultPick(view), check: OK }, NOW)).toContain(
      'This deposit needs the account GOTHER. Switch to it in Varial, then press the wallet button at the top.',
    );
  });

  it.each([
    ['release', 'Released'],
    ['payout', 'Paid out'],
  ] as const)('badges the card of a %s with its own word', (kind, label) => {
    const done = stray({}, { kind, txHash: 'b'.repeat(64) });
    const progress = progressOf(done, undefined, undefined, { customers: config.customers, approvers: [] });
    const html = decisionCard(unmatchedView(done, { ...facts, progress }), {}, NOW);
    expect(html).toContain(SETTLED_BADGES[label]);
    expect(html).not.toContain(SETTLED_BADGES.Refunded);
  });

  it('says who a release was credited to', () => {
    const done = stray({}, { kind: 'release', txHash: 'b'.repeat(64), customerId: '43' });
    const progress = progressOf(done, undefined, undefined, { customers: config.customers, approvers: [] });
    expect(progress?.said).toContain(', credited to ');
  });

  it('runs no check for a visitor with no wallet', () => {
    const view = unmatchedView(strong, { ...facts, wallet: undefined });
    expect(checkable(view, defaultPick(view))).toBe(false);
  });

  it('picks nothing on a claim alone, even where the policy would refund', () => {
    const unnamed = stray({ amount: 20_000_000n, hookCustomerId: 999n });
    const view = unmatchedView({ ...unnamed, candidates: [] }, { ...facts, claim: { claim: '258' } });
    expect(view.suggested).toBe('refund');
    expect(view.claim).toBe('258');
    expect(defaultPick(view)).toBeUndefined();
    expect(button(view)).toContain('aria-disabled="true"');
  });

  it('signs and sends a credit to an issued customer outside the ranked list', async () => {
    const sent: unknown[] = [];
    const hashes: string[] = [];
    const { outcome } = await approveChoice(
      { kind: 'credit', customerId: 258n },
      strong,
      approver.signer,
      () => ({
        settleRefund: () => Promise.reject(new Error('unused')),
        settleCredit: (...[domain, nonce, customer, onSigned]) => {
          sent.push([domain, nonce, customer]);
          onSigned?.('c'.repeat(64), NOW);
          return Promise.resolve({ hash: 'c'.repeat(64), settled: true });
        },
      }),
      (hash) => hashes.push(hash),
    );
    expect(outcome.ok).toBe(true);
    expect(sent).toEqual([[0, NONCE, 258n]]);
    expect(hashes).toEqual(['c'.repeat(64)]);
  });

  it('shows a refund as arrived only once the watcher reports it', () => {
    const flight: Flight = { choice: { kind: 'refund' }, by: 'Treasury approver', at: NOW, tx: 'b'.repeat(64) };
    const who = { customers: config.customers, approvers: [] };
    expect(progressOf(strong, flight, undefined, who)?.state).toBe('sending');
    expect(progressOf(strong, flight, { burn: flight.tx, sentAt: NOW }, who)?.state).toBe('sending');
    const arrived = progressOf(
      strong,
      flight,
      { burn: flight.tx, sentAt: NOW, answer: { kind: 'received', tx: '0xfeed' } },
      who,
    );
    expect(arrived?.state).toBe('arrived');
    expect(arrived?.arrival?.hash).toBe('0xfeed');
  });

  it('names no approver for the release of a credited deposit', () => {
    const who = { customers: config.customers, approvers: [] };
    const release = { kind: 'release', txHash: 'd'.repeat(64), customerId: '43', approver: 'GB' } as const;
    expect(progressOf(stray({}, release), undefined, undefined, who)).toHaveProperty('by');
    const credited = stray({}, { ...release, creditTx: 'c'.repeat(64) });
    expect(progressOf(credited, undefined, undefined, who)).not.toHaveProperty('by');
  });

  it('keeps a second approval off when no answer comes after sending', async () => {
    const { outcome } = await approveChoice(
      { kind: 'refund' },
      strong,
      approver.signer,
      () => ({
        settleCredit: () => Promise.reject(new Error('unused')),
        settleRefund: (...[, , onSigned]) => {
          onSigned?.('d'.repeat(64), NOW);
          return Promise.reject(new Error('no answer'));
        },
      }),
      () => undefined,
    );
    expect(outcome).toMatchObject({ ok: false, unanswered: true });
    const view = unmatchedView(strong, { ...facts, approval: 'unanswered' });
    expect(checkable(view, 'refund')).toBe(false);
    expect(button(view)).toContain('aria-disabled="true"');
  });
});

describe('a split approval file', () => {
  it('says on the card that the approvers disagree', () => {
    const view = unmatchedView({ ...strong, disagreement: 'The approvers disagree.' }, facts);
    expect(decisionCard(view, {}, NOW)).toContain('The approvers disagree.');
  });

  it('drops that once the deposit is settled', () => {
    const done = stray({}, { kind: 'refund', txHash: 'ab'.repeat(32) });
    const progress = progressOf(done, undefined, undefined, { customers: config.customers, approvers: [] });
    const view = unmatchedView({ ...done, disagreement: 'The approvers disagree.' }, { ...facts, progress });
    expect(view.progress).toBeDefined();
    expect(view).not.toHaveProperty('disagreement');
  });
});
