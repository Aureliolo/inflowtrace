import approvers from '../../data/approvers.json' with { type: 'json' };
import deployments from '../../data/deployments.json' with { type: 'json' };
import { shortId } from './shared.ts';
import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { actionsOf } from './actions.ts';
import { SETTLED_BADGES, refundState } from './badges.ts';
import { icon } from './icons.ts';
import {
  approvedWhen,
  linkedTx,
  movedAddress,
  openView,
  pastDeposits,
  reasonOf,
  replyText,
  resolution,
  resolvedTable,
  searched,
  statusOf,
  straysCsv,
  visibleOpen,
} from './stray-rows.ts';
import { deskItems, type DeskItem } from '../desk/items.ts';
import type { StrayItem } from '../desk/html.ts';
import type { Deposit } from '../recovery/types.ts';
import { config, stray } from './testing.ts';

const view = (items: readonly StrayItem[], picks: Record<string, string> = {}, query = '') =>
  openView(items, { treasury: config.treasury, customers: config.customers, picks, now: 0, query });
const candidate = { customerId: 43n, label: 'Alice', score: 0, evidence: [], kinds: [] };
const table = (items: readonly StrayItem[]): string => resolvedTable(items, config.treasury, config.customers, []);
const withChoice = (item: StrayItem, choice: StrayItem['choice']): StrayItem => ({ ...item, choice });

function earlier(item: StrayItem, id: number, settled?: NonNullable<Deposit['chain']>['settled']): DeskItem {
  const deposit: Deposit = {
    ...item.deposit,
    txHash: String(id).repeat(64),
    amount: 20_000_000n,
    hookCustomerId: 43n,
    ...(settled && { chain: { network: 'testnet', ledger: 1, eventId: 'e', settled } }),
  };
  const [made] = deskItems({
    deposits: [deposit],
    records: [],
    customers: config.customers,
    treasury: config.treasury,
  });
  if (made === undefined) throw new Error('expected an item');
  return made;
}

describe('earlier payments', () => {
  it('leaves a refunded deposit out of the earlier deposits of a customer', () => {
    const item = stray({ hookCustomerId: 43n });
    const refunded = earlier(item, 2, { kind: 'refund', txHash: 'r' });
    const paid = { ...refunded, status: 'paid', customerId: 43n } as DeskItem;
    expect(pastDeposits({ ...item, candidates: [{ ...candidate, customerId: 43n }] }, [paid])).toEqual([]);
  });
});

describe('unmatched status and reason', () => {
  it('names the status after the preselected decision', () => {
    const item = stray({ hookCustomerId: 43n });
    for (const [kind, label] of [
      ['refund', 'Refund suggested'],
      ['hold', 'Needs review'],
      ['review', 'Needs review'],
    ] as const)
      expect(statusOf(withChoice(item, { kind })).label).toBe(label);
    expect(statusOf(withChoice(item, { kind: 'credit', customerId: 43n })).label).toBe('Credit suggested');
  });

  it('gives a plain reason with the named id or the minimum, and never a reason code in the list', () => {
    const unknown = stray({ hookCustomerId: 999n, amount: 20_000_000n });
    expect(reasonOf(unknown, config.treasury)).toBe('Unknown customer ID 999');
    const dust = stray({ amount: 9_999_000n, hookCustomerId: 7n });
    expect(reasonOf(dust, config.treasury)).toMatch(/^Below \d+\.\d\d USDC minimum$/);
    const { rows } = view([unknown]);
    expect(rows).toContain('Unknown customer ID 999');
    expect(rows).not.toContain(unknown.exception.reason);
  });

  it('counts the earlier payments of the sender to a likely owner from the real ledger', () => {
    const item = stray({ hookCustomerId: 43n });
    const paid = [1, 2, 3].map((id) => earlier(item, id));
    expect(pastDeposits(item, paid).map((p) => p.customerId)).toEqual([43n, 43n, 43n]);
  });

  it.each([
    ['a payment made after the deposit', {}, 1],
    ['a sender the ledger does not name', { sender: 'unknown (arrived through a mint)' }, 0],
  ])('does not count %s, on the page or in the export', (_, changes, later) => {
    const open = stray({ hookCustomerId: 43n });
    const item = {
      ...open,
      deposit: { ...open.deposit, ...changes },
      candidates: [{ ...candidate, customerId: 43n, evidence: ['Invoice evidence.'] }],
    };
    const made = earlier(item, 2);
    const other = { ...made, deposit: { ...made.deposit, ledgerTime: item.deposit.ledgerTime + later } };
    expect(pastDeposits(item, [other])).toEqual([]);
    const csv = straysCsv([item], config.treasury, config.customers, [], [other]);
    expect(csv).toContain(',Invoice evidence.,');
  });

  it('counts a release to the customer as an earlier payment', () => {
    const item = stray({ hookCustomerId: 43n });
    const released = earlier(item, 3, { kind: 'release', txHash: 'ee'.repeat(32), customerId: '43' });
    expect(pastDeposits(item, [released])).toHaveLength(1);
  });

  it('does not count a release to an approver or the deployer as a payment to the customer', () => {
    const item = stray({ hookCustomerId: 43n });
    for (const to of [approvers.approvers[0]?.publicKey, deployments.deployer]) {
      if (to === undefined) throw new Error('expected an own account');
      const released = earlier(item, 3, { kind: 'release', txHash: 'ee'.repeat(32), customerId: '43', to });
      expect(pastDeposits(item, [released])).toEqual([]);
    }
  });

  it('says who a release really paid, and only that it was released when that is unknown', () => {
    const to = deployments.deployer;
    const text = (settled: { to?: string }): string =>
      table([
        stray({ hookCustomerId: 43n }, { kind: 'release', txHash: 'ee'.repeat(32), customerId: '43', ...settled }),
      ]).replace(/<[^>]*>/g, '');
    expect(text({ to })).toContain(`to ${shortId(to)} (credited to Alice Ltd, Customer 43)`);
    expect(text({})).not.toContain('to Alice Ltd');
    expect(text({})).not.toContain('credited to');
  });

  it('leaves the customer out of a result when the deposit names none', () => {
    const credited = stray({}, { kind: 'credit', txHash: 'c'.repeat(64) });
    const released = stray({}, { kind: 'release', txHash: 'd'.repeat(64), to: deployments.deployer });
    const html = table([credited, released]);
    const text = html.replace(/<[^>]*>/g, '');
    expect(text).toContain(`to ${shortId(deployments.deployer)}`);
    expect(text).not.toMatch(/to None|to Not recorded|credited to/);
  });

  it('calls a released deposit Released here as on every other page', () => {
    const released = stray({ hookCustomerId: 43n }, { kind: 'release', txHash: 'ee'.repeat(32), customerId: '43' });
    expect(resolution(released)).toContain('Released');
  });

  it('shows an amount under the minimum with four decimals, never rounded up to the minimum', () => {
    const dust = stray({ amount: 9_999_000n, hookCustomerId: 7n });
    expect(view([dust]).rows).toContain('0.9999 USDC');
  });

  it('never offers a credit to an owner the card does not list', () => {
    const base = stray({ hookCustomerId: 43n });
    const unlisted = {
      ...withChoice(base, { kind: 'credit', customerId: 999n }),
      candidates: base.candidates.slice(0, 1),
    };
    const ids = actionsOf(unlisted).flatMap((a) => (a.kind === 'credit' ? [a.customerId] : []));
    expect(ids).toEqual(unlisted.candidates.map((c) => c.customerId));
  });
});

describe('unmatched filter', () => {
  it('counts only the rows the filter keeps', () => {
    const items = [stray({ txHash: 'a'.repeat(64) }), stray({ txHash: 'b'.repeat(64), amount: 200_000_000n })];
    expect(visibleOpen(items, {}, 1_797_334_000)).toHaveLength(2);
    expect(visibleOpen(items, { amount: 'large' }, 1_797_334_000)).toHaveLength(1);
  });
});

describe('resolved table', () => {
  it('shows the result, the id given, the approver, the time and the transaction from the settlement', () => {
    const done = stray({ hookCustomerId: 999n }, { kind: 'refund', txHash: 'b'.repeat(64) });
    const approval = {
      signature: 'valid' as const,
      by: 'Treasury approver (GCQ4EXAMPLE...M7ZA)',
      decision: { decidedBy: 'GCQ4EXAMPLEKEYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM7ZA' },
      at: '2026-12-19T09:38:00Z',
      verdict: 'refund',
      choice: { kind: 'refund' as const },
    };
    const html = table([{ ...done, approval } as typeof done]);
    for (const head of ['Amount', 'Result', 'ID given', 'Approved by', 'When (UTC)', 'Transaction'])
      expect(html).toContain(`<th>${head}</th>`);
    expect(html).toContain('Refund sent</span>');
    expect(html).toContain('<td>999</td>');
    expect(html).toContain('GCQ4…M7ZA');
    expect(html).not.toContain('Treasu...');
    expect(html).toContain(approvedWhen(approval.at));
    expect(html).toContain('19 Dec, 09:38');
    expect(html).toContain(`/tx/${'b'.repeat(64)}`);
  });

  it('marks a settlement that a post-quantum key approved', () => {
    const plain = { kind: 'refund' as const, txHash: 'b'.repeat(64), approver: 'ab'.repeat(32), at: 1_797_336_000 };
    expect(
      resolvedTable([stray({}, { ...plain, postQuantum: true })], config.treasury, config.customers, []),
    ).toContain('Post-quantum key <span class="mono muted"');
    expect(resolvedTable([stray({}, plain)], config.treasury, config.customers, [])).not.toContain('Post-quantum key');
  });

  it('shows approver names beside the short key, and the key alone when no name is listed', () => {
    const G = `G${'A'.repeat(54)}Z`;
    const signed = stray(
      { hookCustomerId: 43n },
      { kind: 'credit', txHash: 'b'.repeat(64), customerId: '43', approver: G, at: 1_797_336_000, amount: 10_000_000n },
    );
    expect(
      resolvedTable([signed], config.treasury, config.customers, [{ name: 'Treasury approver', publicKey: G }]),
    ).toContain(`Treasury approver <span class="mono muted" title="${G}">`);
    expect(table([signed])).not.toContain('Treasury approver');
  });

  it('names the customer or the ID ahead of the approver, for phones', () => {
    const about = (id: bigint): string | undefined =>
      /<span class="about">([^<]*)<\/span>/.exec(
        table([stray({ hookCustomerId: id }, { kind: 'refund', txHash: 'b'.repeat(64) })]),
      )?.[1];
    expect(about(999n)).toBe('Unknown customer ID 999');
    expect(about(43n)).toBe('Alice Ltd, Customer 43');
  });

  it('opens each row into the card of that deposit', () => {
    const done = stray({ hookCustomerId: 43n }, { kind: 'refund', txHash: 'b'.repeat(64) });
    const html = table([done]);
    const id = `r-${done.deposit.txHash}-${done.deposit.chain?.eventId ?? ''}`;
    expect(html).toContain(`aria-controls="${id}"`);
    expect(html).toContain(
      `<tr class="ex" id="${id}" hidden><td colspan="6"><div data-card="${done.deposit.txHash}"></div></td></tr>`,
    );
  });

  it('lists the newest resolved record first', () => {
    const done = (amount: bigint, at: number) => stray({ amount }, { kind: 'refund', txHash: 'b'.repeat(64), at });
    const html = resolvedTable(
      [done(10_000_000n, 1_797_000_000), done(30_000_000n, 1_797_300_000), done(20_000_000n, 1_797_100_000)],
      config.treasury,
      config.customers,
      [],
    );
    expect([...html.matchAll(/<span class="num">([^<]+)<\/span>/g)].map((m) => m[1])).toEqual([
      '3.00 USDC',
      '2.00 USDC',
      '1.00 USDC',
    ]);
  });

  it('uses one badge tone for a match by hand in the resolved list and in the status badge', () => {
    const credited = stray({}, { kind: 'credit', txHash: 'b'.repeat(64), customerId: '43' });
    expect(resolution(credited)).toBe(SETTLED_BADGES['Matched by hand']);
    expect(SETTLED_BADGES['Matched by hand']).toContain('badge ok');
    expect(SETTLED_BADGES['Matched by hand']).toContain('Matched by hand');
  });

  it('lists only the statuses an open deposit can have, and shows a neutral icon for an empty result', () => {
    const open = [withChoice(stray({ hookCustomerId: 43n }), { kind: 'refund' })];
    const { chips } = view(open);
    expect(chips).toContain('Refund suggested');
    expect(chips).not.toMatch(/Refunded, not approved|Credit approved|Refund approved/);
    const none = view(open, { status: 'Needs review' });
    expect(none.empty).toContain('No open deposits match');
    expect(none.empty).toContain(icon('search'));
    expect(none.empty).not.toContain(icon('check'));
  });

  it('puts suggestions first and then the oldest', () => {
    const at = (txHash: string, ledgerTime: number, kind: 'refund' | 'review'): StrayItem =>
      withChoice(stray({ txHash: txHash.repeat(64), ledgerTime }), { kind });
    const items = [at('a', 100, 'review'), at('b', 300, 'refund'), at('c', 200, 'refund')];
    expect(view(items).shown.map((i) => i.deposit.txHash[0])).toEqual(['c', 'b', 'a']);
  });

  it('searches the open list by sender and transaction', () => {
    const items = [stray({ txHash: 'a'.repeat(64) }), stray({ txHash: 'b'.repeat(64) })];
    expect(view(items, {}, 'bbbb').shown).toHaveLength(1);
    expect(view(items, {}, 'nothing like it').empty).toContain('No open deposits match');
  });

  it('offers Clear search under no match only while there is a search', () => {
    const items = [withChoice(stray({ hookCustomerId: 43n }), { kind: 'refund' })];
    expect(view(items, {}, 'nothing like it').empty).toContain('data-clear-search>Clear search</button>');
    expect(view(items, { status: 'Needs review' }).empty).not.toContain('data-clear-search');
    expect(view(items, { status: 'Needs review' }).empty).toContain('Clear a filter above to see more.');
  });

  it('shows the approver and time from the chain event, and Not recorded when nothing is known', () => {
    const G = `G${'A'.repeat(54)}Z`;
    const signed = stray(
      { hookCustomerId: 43n },
      { kind: 'credit', txHash: 'b'.repeat(64), customerId: '43', approver: G, at: 1_797_336_000, amount: 10_000_000n },
    );
    const html = table([signed]);
    expect(html).toContain(`</span><span class="mono muted" title="${G}">`);
    expect(html).toContain('<td>15 Dec, 12:00</td>');
    expect(html).not.toContain('Automatic');
    const unknown = table([stray({}, { kind: 'refund', txHash: 'b'.repeat(64) })]);
    expect(unknown).toContain('Not recorded</td><td>Not recorded</td>');
    expect(unknown).not.toContain('Automatic');
  });

  it('says where each settlement went, and shows the released amount of a payout', () => {
    const credited = stray({ hookCustomerId: 777n }, { kind: 'credit', txHash: 'c'.repeat(64), customerId: '43' });
    const never = stray({ hookCustomerId: 777n }, { kind: 'credit', txHash: 'd'.repeat(64), customerId: '777' });
    const payout = stray({ amount: 20_000_000n }, { kind: 'payout', txHash: 'e'.repeat(64), amount: 5_000_000n });
    const html = table([credited, never, payout]);
    expect(html).toContain('<td>777</td>');
    expect(html).toContain('<td>None</td>');
    expect(html).not.toContain('—');
    expect(html).toContain('<span class="dc-hide-md"> to Alice Ltd, Customer 43</span>');
    expect(html).toContain('<span class="dc-hide-md"> to Unknown customer ID 777</span>');
    expect(html).toContain('<span class="num">0.50 USDC</span>');
    expect(table([stray({}, { kind: 'refund', txHash: 'b'.repeat(64) })])).toContain(
      'Refund sent</span><span class="dc-hide-md"> to the sender</span>',
    );
  });

  it('calls a refund Refunded only once its arrival is confirmed', () => {
    const refund = stray({}, { kind: 'refund', txHash: 'b'.repeat(64) });
    const leg = { burn: 'b'.repeat(64), sentAt: 0, answer: { kind: 'received' as const } };
    const legs = new Map([[refund.deposit.txHash, leg]]);
    const arrived = resolvedTable([refund], config.treasury, config.customers, [], new Set(), legs);
    expect(table([refund])).not.toContain('Refunded</span>');
    expect(arrived).toContain('Refunded</span>');
  });

  it.each([
    ['sent over an hour ago and never read', undefined, 3601, 'Refunded'],
    ['sent within the hour', undefined, 3600, 'Refund sent'],
    ['old but read as not arrived', { unarrived: true }, 3601, 'Refund sent'],
    ['old but not completed by the relayer', { answer: { kind: 'foreign' as const } }, 3601, 'Refund sent'],
    ['fresh and seen', { answer: { kind: 'received' as const } }, 1, 'Refunded'],
  ])('words a refund %s', (_name, leg, age, words) => {
    expect(refundState(leg, 1000, 1000 + age)).toBe(words);
  });

  it('says a release has no approver recorded on chain, and shows the credit approver when the chain has one', () => {
    const none = stray({}, { kind: 'release', txHash: 'f'.repeat(64), customerId: '43', at: 1_797_336_000 });
    expect(table([none])).toContain('</span>Not recorded on chain</td>');
    const credited = stray(
      {},
      { kind: 'release', txHash: 'f'.repeat(64), customerId: '43', at: 1_797_336_000, approver: `G${'A'.repeat(54)}Z` },
    );
    expect(table([credited])).not.toContain('Not recorded on chain');
  });

  it('keeps the credit of a released deposit apart from the release in the table', () => {
    const by = `G${'A'.repeat(54)}Z`;
    const released = stray(
      {},
      {
        kind: 'release',
        txHash: 'f'.repeat(64),
        creditTx: 'b'.repeat(64),
        creditAt: 1_797_336_000,
        customerId: '43',
        approver: by,
        firstApprover: 'GA',
        at: 1_797_422_400,
      },
    );
    const when = (seconds: number): string => approvedWhen(new Date(seconds * 1000).toISOString());
    const html = table([released]);
    expect(html).toContain('</span>Credit: GA and <span');
    expect(html).toContain(`<td>Credit: ${when(1_797_336_000)}<br>Release: ${when(1_797_422_400)}</td>`);
    expect(html).toMatch(/<td>Credit: <a [^>]*tx\/b{64}"[^<]*<\/a><br>Release: <a [^>]*tx\/f{64}"/);
  });

  it('shows an amount under the minimum with four decimals', () => {
    const dust = stray({ amount: 9_999_000n }, { kind: 'refund', txHash: 'b'.repeat(64) });
    expect(table([dust])).toContain('<span class="num">0.9999 USDC</span>');
  });

  it('says so when nothing is resolved', () => {
    expect(table([])).toContain('Nothing resolved yet');
    expect(view([]).empty).toContain('No open deposits');
  });
});

describe('sharing a deposit', () => {
  const settled = { kind: 'refund' as const, txHash: 'b'.repeat(64) };

  it('opens the resolved record that the link names', () => {
    const done = stray({ hookCustomerId: 43n }, settled);
    const tx = linkedTx(`#unmatched/${done.deposit.txHash}`);
    expect(tx).toBe(done.deposit.txHash);
    expect(linkedTx('#unmatched')).toBeUndefined();
    const html = resolvedTable([done], config.treasury, config.customers, [], new Set([done.deposit.txHash]));
    expect(html).toContain('aria-expanded="true"');
    expect(html).toMatch(/<tr class="ex" id="r-[^"]*"><td/);
    expect(table([done])).toMatch(/id="r-[^"]*" hidden/);
  });

  it('keeps the opened row on its own deposit when a newer one is settled above it', () => {
    const done = stray({ hookCustomerId: 43n }, settled);
    const newer = stray({ txHash: 'c'.repeat(64), ledgerTime: done.deposit.ledgerTime + 100 }, settled);
    const opened = new Set([done.deposit.txHash]);
    const draw = (items: readonly StrayItem[]): string[] =>
      [
        ...resolvedTable(items, config.treasury, config.customers, [], opened).matchAll(/<tr class="ex" id="[^>]*>/g),
      ].map(([row]) => row);
    const [before = ''] = draw([done]);
    expect(before).not.toContain('hidden');
    expect(draw([newer, done])).toEqual([expect.stringContaining(' hidden'), before]);
  });

  it('writes a reply for a refunded deposit that names no customer', () => {
    const text = replyText(stray({ hookCustomerId: 43n, amount: 500_000n }, settled), config.treasury);
    expect(text).toContain('We received');
    expect(text).toContain('We refunded it.');
    expect(text).toContain(`/tx/${'b'.repeat(64)}`);
    for (const { label } of config.customers.filter((c) => c.label !== '')) expect(text).not.toContain(label);
    expect(text).not.toMatch(/[Cc]ustomer (?!ID)\d/);
  });

  it('says where a released deposit went and gives a minimum in USDC', () => {
    const to = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
    const released = stray({ hookCustomerId: 43n, amount: 500_000n }, { kind: 'release', txHash: 'b'.repeat(64), to });
    const text = replyText(released, config.treasury);
    expect(text).toContain(`We released it to ${shortId(to)}.`);
    expect(text).toMatch(/Reason: Below \d+\.\d\d USDC minimum\./);
  });

  it('names the approver of an approval file once in the CSV', () => {
    const [approver] = [{ name: 'Demo approver', publicKey: 'GDEMOKEY' }];
    const approval = {
      signature: 'valid' as const,
      by: 'Demo approver (GDEM...OKEY)',
      decision: { decidedBy: approver.publicKey },
      at: '2026-12-19T09:38:00Z',
      choice: { kind: 'refund' as const },
    };
    const item = { ...stray({ hookCustomerId: 43n }), approval } as unknown as StrayItem;
    const csv = straysCsv([item], config.treasury, config.customers, [approver], []);
    expect(csv).toContain('Demo approver GDEMOKEY');
    expect(csv.split('Demo approver')).toHaveLength(2);
  });

  it.each([
    ['Refund', { kind: 'refund' as const, burner: '' }],
    ['Credit', { kind: 'credit' as const, customerId: '43' }],
  ])('says a deposit with a first approval of a %s waits for the second', (name, choice) => {
    const open = stray({ hookCustomerId: 43n });
    const decisions = [{ approver: { kind: 'stellar' as const, id: 'GA' }, choice, ledger: 0 }];
    const item = { ...open, deposit: { ...open.deposit, decisions } };
    const label = `${name} waiting for second approval`;
    expect(statusOf(item).label).toBe(label);
    expect(view([item], { status: 'Waiting for second approval' }).rows).toContain(label);
    const csv = straysCsv([item], config.treasury, config.customers, [], []);
    expect(csv).toContain(`,${label},`);
  });

  it('names the first approver in the CSV while the second approval is open', () => {
    const open = stray({ hookCustomerId: 43n });
    const choice = { kind: 'refund' as const, burner: '' };
    const decisions = [{ approver: { kind: 'stellar' as const, id: 'GA' }, choice, ledger: 0 }];
    const item = { ...open, deposit: { ...open.deposit, decisions } };
    const csv = straysCsv([item], config.treasury, config.customers, [{ name: 'Ann', publicKey: 'GA' }], []);
    expect(csv).toContain(',Ann GA,');
  });

  it('finds an open deposit by its network and its status', () => {
    const item = stray({ hookCustomerId: 43n });
    for (const query of ['ethereum sepolia', statusOf(item).label])
      expect(searched([item], query, config.treasury, config.customers)).toEqual([item]);
  });

  it('finds a resolved deposit by the result, not the old suggestion', () => {
    const item = stray({ hookCustomerId: 43n }, { kind: 'credit', txHash: 'b'.repeat(64), customerId: '43' });
    expect(searched([item], 'matched by hand', config.treasury, config.customers)).toEqual([item]);
  });

  it('moves a linked address to the deposit the page now shows', () => {
    expect(movedAddress('#unmatched/aa', 'aa')).toBeUndefined();
    expect(movedAddress('#unmatched', 'bb')).toBeUndefined();
    expect(movedAddress('#unmatched/aa', 'bb')).toBe('#unmatched/bb');
    expect(movedAddress('#unmatched/aa', undefined)).toBe('#unmatched');
  });

  it('quotes a comma and a quote, and defuses a leading equals sign', () => {
    const item = stray({ hookCustomerId: 43n });
    const [owner] = item.candidates;
    if (!owner) throw new Error('expected a candidate');
    const csv = straysCsv(
      [{ ...item, candidates: [{ ...owner, evidence: ['=SUM(A1), "x"'] }] }],
      config.treasury,
      config.customers,
      [],
      [],
    );
    expect(csv.split('\n')).toHaveLength(2);
    expect(csv).toContain(`"'=SUM(A1), ""x"""`);
    expect(csv).toContain(item.deposit.txHash);
  });
});
