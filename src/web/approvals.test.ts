import { describe, expect, it, vi } from 'vitest';
import sandboxPqKey from '../../data/sandbox-pq-approver.json' with { type: 'json' };
import sandboxApprover from '../../data/sandbox-approver.json' with { type: 'json' };
import type { StrayItem } from '../desk/html.ts';
import { pqKeyId } from '../refund/pq.ts';
import type { RecordedDecision } from '../recovery/types.ts';
import { withDecisions } from '../scan/decisions.ts';
import { approvalsOf, holdsVote, ruleOf, withApproval } from './approvals.ts';
import { decisionCard, defaultPick, type DecisionView } from './decision-card.ts';
import type { Wallet } from './freighter.ts';
import { sandboxConfig, testView } from './sandbox-model.ts';
import { SANDBOX_TREASURY, config, stray, withSandboxTreasury } from './testing.ts';
import { progressOf, unmatchedView, type UnmatchedFacts } from './unmatched.ts';

const entries = vi.hoisted(() => ({ answers: [] as unknown[][] }));
vi.mock('../scan/entries.ts', () => ({ readPersistent: () => Promise.resolve(entries.answers.shift()) }));

const NOW = Date.UTC(2026, 11, 24, 9, 0) / 1000;
const test = sandboxApprover.publicKey;
const limited = (): NonNullable<ReturnType<typeof sandboxConfig>> => {
  const base = withSandboxTreasury(SANDBOX_TREASURY);
  const sandbox = sandboxConfig(base);
  if (!sandbox) throw new Error('no sandbox');
  const pqApprover = pqKeyId(sandboxPqKey.publicKey);
  return { ...sandbox, deployments: { ...sandbox.deployments, approverLimit: '15000000', pqApprover } };
};
const pq = limited().deployments.pqApprover ?? '';

const deposit = (amount: bigint, extra: Partial<StrayItem['deposit']> = {}): StrayItem =>
  stray({ destination: SANDBOX_TREASURY, hookCustomerId: 443n, amount, ...extra });
const credit = (id: string, kind: 'stellar' | 'pq' = 'stellar', customerId = '43'): RecordedDecision => ({
  approver: { kind, id },
  choice: { kind: 'credit', customerId },
  ledger: 5,
  at: NOW - 60,
});
const refund = (id: string): RecordedDecision => ({ ...credit(id), choice: { kind: 'refund', burner: '0x' } });

const testCard = (item: StrayItem): DecisionView => {
  const sandbox = limited();
  return testView(item, { config: sandbox, treasury: config.treasury, issued: ['7', '43'] });
};
const words = (view: DecisionView): string =>
  decisionCard(view, { picked: defaultPick(view) ?? 'refund', check: { ok: true } }, NOW)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ');

describe('the two-approver rule on Test mode', () => {
  it('settles 1.35 USDC with one press and asks a second approver for 2.00', () => {
    expect(words(testCard(deposit(13_500_000n)))).toContain('Cannot be undone.');
    const large = words(testCard(deposit(20_000_000n)));
    expect(large).toContain('Two approvers must agree. In Test mode you press for both.');
    expect(large).not.toContain('Cannot be undone.');
  });

  it('moves to the other key after either first approval', () => {
    const afterTest = testCard(deposit(20_000_000n, { decisions: [credit(test)] }));
    expect(afterTest.approvals).toMatchObject({ by: 'Test mode', second: 'postQuantum' });
    expect(words(afterTest)).toContain('1 of 2 approvals');
    const afterPq = testCard(deposit(20_000_000n, { decisions: [credit(pq, 'pq')] }));
    expect(afterPq.approvals).toMatchObject({ by: 'Test mode with a post-quantum key', second: 'stellar' });
  });

  it('offers only the newer choice when the two keys differ, and says who chose what', () => {
    const view = testCard(deposit(20_000_000n, { decisions: [refund(test), credit(pq, 'pq')] }));
    expect(view.approvals).toMatchObject({ only: true, choice: { kind: 'credit', customerId: 43n } });
    const html = decisionCard(view, { picked: defaultPick(view) }, NOW);
    expect(html).toContain('data-f="p-refund" disabled');
    expect(words(view)).toMatch(
      /Test mode with a post-quantum key chose credit to .+\. Test mode chose a refund\. Two approvers must pick the same\./,
    );
  });

  it('leaves a treasury on the older build as it was', () => {
    const sandbox = sandboxConfig(withSandboxTreasury(SANDBOX_TREASURY));
    if (!sandbox) throw new Error('no sandbox');
    const old = (item: StrayItem): DecisionView =>
      testView(item, { config: sandbox, treasury: config.treasury, issued: ['43'] });
    const view = old(deposit(20_000_000n, { approvalsUnread: true }));
    expect(view).toEqual(old(deposit(20_000_000n)));
    expect(words(view)).toContain('Cannot be undone.');
  });

  it('turns Approve off when the approvals could not be read', () => {
    const view = testCard(deposit(20_000_000n, { approvalsUnread: true }));
    const html = decisionCard(view, { picked: defaultPick(view) }, NOW);
    expect(words(view)).toContain('The approvals could not be read, so approving is off. Look again');
    expect(html).toContain('aria-disabled="true"');
  });

  it('asks for two again once the approver who signed is removed', async () => {
    entries.answers = [[[{ approver: ['Stellar', test], choice: ['Credit', 43n], ledger: 5 }], undefined], [undefined]];
    const held = deposit(20_000_000n, { decisions: [credit(test)] });
    const [read] = await withDecisions(() => Promise.reject(new Error('unused')), 'rpc', SANDBOX_TREASURY, [
      held.deposit,
    ]);
    const view = testCard({ ...held, deposit: read ?? held.deposit });
    expect(view.approvals).toBeUndefined();
    expect(words(view)).toContain('Two approvers must agree. In Test mode you press for both.');
  });
});

const wallet = (address: string): Wallet => ({
  status: 'approver',
  address,
  name: 'Ann',
  signer: { publicKey: () => address, signTransaction: (tx) => Promise.resolve(tx) },
});
const approvers = [
  { name: 'Ann', publicKey: 'GA' },
  { name: 'Ben', publicKey: 'GB' },
];
const facts: UnmatchedFacts = {
  treasury: config.treasury,
  customers: config.customers,
  issued: ['43'],
  earlier: [],
  approver: 'GA',
  approvers,
  rule: { needsSecond: true },
};

describe('the two-approver rule on Unmatched', () => {
  it('tells the first signer to send the link', () => {
    const item = withApproval(deposit(20_000_000n), { kind: 'stellar', id: 'GA' }, { kind: 'refund' }, NOW);
    const view = unmatchedView(item, { ...facts, wallet: wallet('GA') });
    expect(words(view)).toContain('You approved this refund');
    expect(words(view)).toContain('No money has moved. Send the link to the second approver.');
    expect(words(view)).toContain('Copy link for the second approver');
  });

  it('lets any listed approver go first or second, and names the first', () => {
    expect(unmatchedView(deposit(20_000_000n), { ...facts, wallet: wallet('GB') }).wallet).toBeUndefined();
    const item = deposit(20_000_000n, { decisions: [credit('GA')] });
    const second = unmatchedView(item, { ...facts, wallet: wallet('GB') });
    expect(second.wallet).toBeUndefined();
    expect(second.approvals).toMatchObject({ by: 'Ann GA', second: 'you' });
    expect(unmatchedView(item, facts).approvals).toMatchObject({ second: 'open' });
  });

  it('keeps a differing choice open to a signer who has not chosen', () => {
    expect(approvalsOf([credit('GA')], 'GB', (a) => a.id)).not.toHaveProperty('only');
  });

  it('names both approvers of a settled deposit', () => {
    const done = stray({}, { kind: 'refund', txHash: 'b'.repeat(64), approver: 'GB', firstApprover: 'GA', at: NOW });
    expect(progressOf(done, undefined, undefined, { customers: config.customers, approvers })?.by).toBe(
      'Ann GA and Ben GB',
    );
  });
});

describe('the vote the chain holds', () => {
  const item = deposit(20_000_000n, {
    decisions: [{ approver: { kind: 'stellar', id: 'GA' }, choice: { kind: 'refund', burner: '0x1' }, ledger: 1 }],
  });

  it('is found by signer and choice', () => {
    expect(holdsVote(item.deposit, { kind: 'refund' }, 'GA')).toBe(true);
    expect(holdsVote(item.deposit, { kind: 'refund' }, 'GB')).toBe(false);
    expect(holdsVote(item.deposit, { kind: 'credit', customerId: 43n }, 'GA')).toBe(false);
  });

  it('follows the limit of the key that signs', () => {
    const { deployments } = limited();
    const own = { ...deployments, approverLimit: '30000000', pqApproverLimit: '15000000' };
    expect(ruleOf(item.deposit, own).needsSecond).toBe(false);
    expect(ruleOf(item.deposit, own, true).needsSecond).toBe(true);
  });
});
