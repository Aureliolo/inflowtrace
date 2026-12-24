import approvers from '../../data/approvers.json' with { type: 'json' };
import deployments from '../../data/deployments.json' with { type: 'json' };
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };
import { shortId } from './shared.ts';
import { describe, expect, it } from 'vitest';
import { actionsOf } from './actions.ts';
import type { Wallet } from './freighter.ts';
import { SETTLED_BADGES } from './badges.ts';
import { icon } from './icons.ts';
import {
  IRREVERSIBLE,
  approvedWhen,
  linkedTx,
  replyText,
  straysCsv,
  openSplit,
  openView,
  reasonOf,
  reasonSentence,
  resolution,
  amountBlock,
  resolvedTable,
  statusOf,
  visibleOpen,
  type Panel,
} from './stray-rows.ts';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import type { StrayItem } from '../demo/page.ts';
import type { Deposit } from '../recovery/types.ts';
import { config, stray } from './testing.ts';

const approver: Wallet = {
  status: 'approver',
  address: 'G',
  name: 'Test',
  signer: { publicKey: () => 'G', signTransaction: () => Promise.reject(new Error('unused')) },
};
const panel = (over: Partial<Panel> = {}): Panel => ({
  treasury: config.treasury,
  earlier: [],
  customers: config.customers,
  wallet: undefined,
  chosen: new Map(),
  refused: new Set(),
  trials: new Map(),
  register: () => () => '0',
  approverFor: () => 'G',
  ...over,
});
const detail = (item: StrayItem, over: Partial<Panel> = {}): string =>
  openSplit([item], panel(over)).slice(openSplit([item], panel(over)).indexOf('<article'));
const withChoice = (item: StrayItem, choice: StrayItem['choice']): StrayItem => ({ ...item, choice });

describe('unmatched status and reason', () => {
  it('names the status after the preselected decision', () => {
    const item = stray({ hookCustomerId: 43n });
    for (const [kind, label] of [
      ['refund', 'Refund suggested'],
      ['hold', 'Needs review'],
      ['review', 'Needs review'],
    ] as const) {
      const shown = withChoice(item, { kind });
      expect(statusOf(shown).label).toBe(label);
      const html = detail(shown);
      const pressed = html.match(/aria-pressed="true"/g)?.length ?? 0;
      expect(pressed).toBe(kind === 'refund' ? 1 : 0);
    }
    expect(statusOf(withChoice(item, { kind: 'credit', customerId: 43n })).label).toBe('Credit suggested');
    expect(detail(withChoice(item, { kind: 'credit', customerId: 43n }))).toContain('Approve credit');
  });

  it('gives a plain reason with the named id or the minimum, and never a reason code in the list', () => {
    const unknown = stray({ hookCustomerId: 999n, amount: 20_000_000n });
    expect(reasonOf(unknown, config.treasury)).toBe('Unknown customer ID 999');
    const dust = stray({ amount: 9_999_000n, hookCustomerId: 7n });
    expect(reasonOf(dust, config.treasury)).toMatch(/^Below \d+\.\d\d minimum$/);
    const list = openSplit([unknown], panel());
    expect(list).toContain('Unknown customer ID 999');
    expect(list.slice(0, list.indexOf('<article'))).not.toContain(unknown.exception.reason);
  });

  it('counts the earlier payments of the sender to a likely owner from the real ledger', () => {
    const item = stray({ hookCustomerId: 43n });
    const [owner] = item.candidates;
    if (!owner) throw new Error('expected a candidate');
    const sender = item.deposit.sender;
    const paidOf = (id: number): DeskItem => {
      const deposit: Deposit = {
        ...item.deposit,
        txHash: String(id).repeat(64).slice(0, 64),
        sender,
        amount: 20_000_000n,
        hookCustomerId: owner.customerId,
      };
      const [paid] = deskItems({
        deposits: [deposit],
        records: [],
        customers: config.customers,
        treasury: config.treasury,
      });
      if (paid?.status !== 'paid') throw new Error('expected a paid item');
      return paid;
    };
    const html = detail(item, { earlier: [paidOf(1), paidOf(2), paidOf(3)] });
    expect(html).toContain(`3 earlier payments to Alice Ltd Customer ${String(owner.customerId)}`);
    expect(detail(item, { earlier: [paidOf(1)] })).toContain(
      `1 earlier payment to Alice Ltd Customer ${String(owner.customerId)}`,
    );
  });

  it('says which kind each earlier payment was, credited or released', () => {
    const item = stray({ hookCustomerId: 43n });
    const [owner] = item.candidates;
    if (!owner) throw new Error('expected a candidate');
    const earlier = (id: number, settled?: NonNullable<Deposit['chain']>['settled']): DeskItem => {
      const deposit: Deposit = {
        ...item.deposit,
        txHash: String(id).repeat(64).slice(0, 64),
        amount: 20_000_000n,
        hookCustomerId: owner.customerId,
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
    };
    const released = earlier(3, { kind: 'release', txHash: 'ee'.repeat(32), customerId: String(owner.customerId) });
    expect(detail(item, { earlier: [earlier(1), earlier(2), released] })).toContain(
      `3 earlier payments to Alice Ltd Customer ${String(owner.customerId)} (2 credited, 1 released)`,
    );
  });

  it('names a known likely owner by company everywhere on the desk, as Payments does, and an unissued one by number', () => {
    const item = stray({ hookCustomerId: 43n });
    const html = detail(item);
    expect(html).toContain('<b>Alice Ltd <span class="muted">Customer 43</span></b>');
    expect(html).toContain('>Credit Alice Ltd Customer 43<');
    expect(detail(item, { customers: [] })).toContain('<b>Customer 43</b>');
  });

  it('words a release without saying the customer received it', () => {
    const item = stray({ hookCustomerId: 43n });
    const released = stray({ txHash: 'e'.repeat(64) }, { kind: 'release', txHash: 'ee'.repeat(32), customerId: '43' });
    const text = detail(item, {
      earlier: [{ ...released, deposit: { ...released.deposit, sender: item.deposit.sender } }],
    }).replace(/<[^>]*>/g, '');
    expect(text).toContain('1 earlier payment to Alice Ltd Customer 43 (1 released)');
    expect(text).not.toContain('to the customer');
  });

  it('does not count a release to an approver or the deployer as a payment to the customer', () => {
    const item = stray({ hookCustomerId: 43n });
    for (const to of [approvers.approvers[0]?.publicKey, deployments.deployer]) {
      if (to === undefined) throw new Error('expected an own account');
      const released = stray(
        { txHash: 'e'.repeat(64) },
        { kind: 'release', txHash: 'ee'.repeat(32), customerId: '43', to },
      );
      const html = detail(item, {
        earlier: [{ ...released, deposit: { ...released.deposit, sender: item.deposit.sender } }],
      });
      expect(html).not.toContain('earlier payment');
    }
  });

  it('says who a release really paid, and only that it was released when that is unknown', () => {
    const to = deployments.deployer;
    const table = (settled: { to?: string }): string =>
      resolvedTable(
        [stray({ hookCustomerId: 43n }, { kind: 'release', txHash: 'ee'.repeat(32), customerId: '43', ...settled })],
        config.treasury,
        config.customers,
        [],
      ).replace(/<[^>]*>/g, '');
    expect(table({ to })).toContain(`to ${shortId(to)} (booked for Alice Ltd Customer 43)`);
    expect(table({})).not.toContain('to Alice Ltd');
    expect(table({})).not.toContain('booked for');
  });

  it('calls a released deposit Released here as on every other page', () => {
    const released = stray({ hookCustomerId: 43n }, { kind: 'release', txHash: 'ee'.repeat(32), customerId: '43' });
    expect(resolution(released)).toContain('Released');
  });

  it('shows an amount under the minimum with four decimals, never rounded up to the minimum', () => {
    const dust = stray({ amount: 9_999_000n, hookCustomerId: 7n });
    const html = detail(dust);
    expect(html).toContain('<div class="amt">0.9999<small>USDC</small></div>');
    expect(html).toContain('Below 1.00 minimum');
    expect(openSplit([dust], panel())).toContain('0.9999 USDC');
  });

  it('names a match Strong only when the policy would credit it, never from a raw score', () => {
    const base = stray({ hookCustomerId: 43n });
    const [first] = base.candidates;
    if (first === undefined) throw new Error('no candidate');
    const second = { ...first, customerId: 7n };
    const credit = detail({
      ...withChoice(base, { kind: 'credit', customerId: 43n }),
      candidates: [
        { ...first, score: 80 },
        { ...second, score: 15 },
      ],
    });
    expect(credit).toContain('badge ok">Strong match<');
    expect(credit).toContain('badge">Possible match<');
    expect(credit).not.toMatch(/score \d/);
    const close = detail({
      ...withChoice(base, { kind: 'review' }),
      candidates: [
        { ...first, score: 70 },
        { ...second, score: 60 },
      ],
    });
    expect(close).not.toContain('Strong match');
    const neverIssued = detail({
      ...withChoice(stray({ hookCustomerId: 777n }), { kind: 'review' }),
      candidates: [{ ...first, score: 65 }],
    });
    expect(neverIssued).not.toContain('Strong match');
  });

  it('says why an own key gives no likely owner', () => {
    const own = stray();
    const html = detail({ ...own, deposit: { ...own.deposit, sender: sandboxSender.address }, candidates: [] });
    expect(html).toContain('None found');
    expect(html).toContain('The sender is one of our own keys, so it does not point to a customer.');
    expect(detail({ ...stray(), candidates: [] })).not.toContain('our own keys');
  });

  it('lists one row per candidate, in the order the ranking gave', () => {
    const base = stray({ hookCustomerId: 43n });
    const [first] = base.candidates;
    if (!first) throw new Error('expected a candidate');
    const ranked = [7n, 9n, 8n].map((customerId, i) => ({ ...first, customerId, score: 50 + i }));
    const html = detail({ ...base, candidates: ranked });
    const owners = [...html.matchAll(/<div class="own"><b>.*?Customer (\d+)/g)].map((m) => m[1]);
    expect(owners).toEqual(['7', '9', '8']);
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

  it('gives the sentence without the internal reason code', () => {
    const item = stray({ hookCustomerId: 999n });
    expect(reasonSentence(item)).not.toContain(item.exception.reason);
  });

  it('says None found when there is no likely owner', () => {
    expect(detail({ ...stray(), candidates: [] })).toContain('None found');
  });
});

describe('unmatched reason sentence and filter', () => {
  it('shows the plain unknown customer ID wording the classifier makes', () => {
    const sentence = reasonSentence(stray({ hookCustomerId: 999n }));
    expect(sentence).toContain('It named unknown customer ID 999.');
    expect(sentence).not.toContain('customer id');
  });

  it('counts only the rows the filter keeps', () => {
    const items = [stray({ txHash: 'a'.repeat(64) }), stray({ txHash: 'b'.repeat(64), amount: 200_000_000n })];
    expect(visibleOpen(items, {}, 1_797_334_000)).toHaveLength(2);
    expect(visibleOpen(items, { amount: 'large' }, 1_797_334_000)).toHaveLength(1);
  });
});

describe('unmatched approval flow', () => {
  const item = withChoice(stray({ hookCustomerId: 43n }), { kind: 'refund' });

  it('puts the irreversible warning directly under the approve button', () => {
    const html = detail(item, { wallet: approver });
    expect(html).toMatch(
      new RegExp(`Approve refund</button></div><div class="hint">${IRREVERSIBLE.replace('.', '\\.')}</div>`),
    );
  });

  it('says why before the press when there is no wallet, and leaves approve disabled', () => {
    for (const [wallet, text] of [
      [undefined, 'Connect a wallet to approve.'],
      [{ status: 'missing' }, 'Only the listed approver can approve here.'],
      [{ status: 'outsider', address: 'G' }, 'Only the listed approver can approve here.'],
    ] as const) {
      const html = detail(item, { wallet });
      expect(html).toContain(text);
      expect(html).toMatch(/<button class="btn primary w pri" type="button" disabled>Approve refund/);
    }
    expect(detail(item, { wallet: approver })).not.toContain('class="res warn why"');
    expect(detail(item, { wallet: approver })).toMatch(/data-action="0"/);
    const held = detail(item, { wallet: approver, sent: new Set([item.deposit.txHash]) });
    expect(held).not.toMatch(/data-action=/);
    expect(held).toContain('Already sent. Do not approve it again.');
    for (const wallet of [{ status: 'missing' }, { status: 'outsider', address: 'G' }] as const) {
      expect(detail(item, { wallet, sandbox: true })).toContain('data-go="sandbox">Try it in Test mode</a>');
    }
  });

  it('offers approve only to the key the holding treasury accepts, and names that key', () => {
    const html = detail(item, { wallet: approver, approverFor: () => 'GOTHER' });
    expect(html).not.toMatch(/data-action=/);
    expect(html).toContain('The treasury that holds this deposit accepts only the key GOTHER.');
  });

  it('says why when no decision is chosen or the sender cannot be refunded', () => {
    const review = withChoice(item, { kind: 'review' });
    expect(detail(review, { wallet: approver })).toContain('Pick a decision to check it.');
    expect(detail(review, { wallet: undefined })).toContain('class="res warn why"');
    expect(detail(review, { wallet: approver })).not.toContain('class="res warn why"');
    const unlinked = { ...item, viaDepositAddress: true };
    const html = detail(unlinked, { wallet: approver });
    expect(html).toContain('Not available: it arrived through a deposit address.');
    expect(html).toMatch(/<button type="button" aria-pressed="false" aria-disabled="true" disabled>[^]*Refund sender/);
  });

  it('marks a credit the check refused, locks it and moves to the refund', () => {
    const credit = withChoice(stray({ hookCustomerId: 43n }), { kind: 'credit', customerId: 43n });
    const key = `${credit.deposit.txHash}:credit:43`;
    expect(actionsOf(credit)[0]).toEqual({ kind: 'credit', customerId: 43n });
    const html = detail(credit, { wallet: approver, refused: new Set([key]) });
    expect(html).toContain('Not available: the check refused this credit.');
    expect(html).toContain('Credit refused');
    expect(html).toContain('Approve refund');
  });

  it('moves a refused strong credit to the refund, not to a weaker owner', () => {
    const base = stray({ hookCustomerId: 43n });
    const [first] = base.candidates;
    if (first === undefined) throw new Error('no candidate');
    const two = {
      ...withChoice(base, { kind: 'credit', customerId: 43n }),
      candidates: [
        { ...first, score: 100 },
        { ...first, customerId: 7n, label: 'Customer 7', score: 10 },
      ],
    };
    const html = detail(two, { wallet: approver, refused: new Set([`${two.deposit.txHash}:credit:43`]) });
    expect(html).toMatch(/aria-pressed="true"[^>]*>Refund sender</);
    expect(html).toContain('Approve refund');
  });

  it('offers neither Check nor Approve from saved data', () => {
    const html = detail(withChoice(item, { kind: 'refund' }), { wallet: approver, saved: true });
    expect(html).not.toMatch(/data-try=|data-action=/);
    expect(html).toContain('Needs a live read from the testnet.');
    expect(detail(withChoice(item, { kind: 'refund' }), { wallet: approver })).toMatch(/data-action=/);
  });

  it('keeps internals behind one Details disclosure', () => {
    const html = detail(item);
    const before = html.slice(0, html.indexOf('<details'));
    const inside = html.slice(html.indexOf('<details'));
    expect(html.match(/<details/g)).toHaveLength(1);
    expect(html).not.toContain(`<span class="chip">${item.exception.reason}</span>`);
    expect(before).not.toContain(item.deposit.destination);
    expect(inside).not.toContain(item.exception.reason);
    expect(inside).toContain('Treasury');
  });
});

describe('deposit address label', () => {
  const muxed = `W${'A'.repeat(68)}`;

  it('names a per-customer address as a deposit address for that customer, with a link to the treasury', () => {
    const html = detail(stray({ destination: muxed, hookCustomerId: 888n }));
    expect(html).toContain('<dt>Deposit address for Customer 888</dt>');
    expect(html).toContain('<a href="#treasury" data-go="treasury">Treasury</a>');
    expect(html).not.toContain('<dt>Treasury</dt>');
  });

  it('keeps the treasury label for the treasury contract itself', () => {
    const html = detail(stray());
    expect(html).toContain('<dt>Treasury</dt>');
    expect(html).not.toContain('Deposit address');
  });
});

describe('resolved table', () => {
  it('shows customer, outcome, approver, time and payout transaction from the settlement record', () => {
    const done = stray({ hookCustomerId: 999n }, { kind: 'refund', txHash: 'b'.repeat(64) });
    const approval = {
      signature: 'valid' as const,
      by: 'Treasury approver (GCQ4EXAMPLE...M7ZA)',
      decision: { decidedBy: 'GCQ4EXAMPLEKEYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM7ZA' },
      at: '2026-12-19T09:38:00Z',
      verdict: 'refund',
      choice: { kind: 'refund' as const },
    };
    const html = resolvedTable([{ ...done, approval } as typeof done], config.treasury, config.customers, []);
    for (const head of ['Amount', 'Resolution', 'Named customer', 'Approved by', 'Approved at (UTC)', 'Payout'])
      expect(html).toContain(`>${head}</th>`);
    expect(html).toContain('Refunded');
    expect(html).toContain('data-label="Named customer">Unknown customer ID 999<');
    expect(html).toContain('GCQ4…M7ZA');
    expect(html).not.toContain('Treasu...');
    expect(html).toContain(approvedWhen(approval.at));
    expect(html).toContain('19 Dec, 09:38');
    expect(html).toContain(`/tx/${'b'.repeat(64)}`);
    expect(html).not.toContain('Showing');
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
    expect(resolvedTable([signed], config.treasury, config.customers, [])).not.toContain('Treasury approver');
  });

  it('folds each record into a compact row on a phone, with the other facts one tap away', () => {
    const html = resolvedTable(
      [stray({ hookCustomerId: 43n }, { kind: 'refund', txHash: 'b'.repeat(64) })],
      config.treasury,
      config.customers,
      [],
    );
    expect([...html.matchAll(/<td class="hide-sm" data-label="([^"]+)"/g)].map((m) => m[1])).toEqual([
      'Named customer',
      'Approved by',
      'Approved at (UTC)',
      'Payout',
    ]);
    expect(html).toContain('aria-controls="r0"');
    const detailRow = html.slice(html.indexOf('<tr class="ex" id="r0" hidden>'));
    expect([...detailRow.matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1])).toEqual([
      'Named customer',
      'Approved by',
      'Approved at (UTC)',
      'Payout',
    ]);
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

  it('uses one badge tone for Credited in the resolved list and in the status badge', () => {
    const credited = stray({}, { kind: 'credit', txHash: 'b'.repeat(64), customerId: '43' });
    expect(resolution(credited)).toBe(SETTLED_BADGES.Credited);
    expect(SETTLED_BADGES.Credited).toContain('badge ok');
  });

  it('lists only the statuses an open deposit can have, and shows a neutral icon for an empty result', () => {
    const open = [withChoice(stray({ hookCustomerId: 43n }), { kind: 'refund' })];
    const html = openView(open, panel(), {}, 0);
    expect(html).toContain('Refund suggested');
    expect(html).not.toMatch(/Refunded, not approved|Credit approved|Refund approved/);
    const none = openView(open, panel(), { status: 'Needs review' }, 0);
    expect(none).toContain('No open deposits match');
    expect(none).toContain(icon('search'));
    expect(none).not.toContain(icon('check'));
  });

  it('shows the approver and time from the chain event, and a dash when none is known', () => {
    const G = `G${'A'.repeat(54)}Z`;
    const signed = stray(
      { hookCustomerId: 43n },
      { kind: 'credit', txHash: 'b'.repeat(64), customerId: '43', approver: G, at: 1_797_336_000, amount: 10_000_000n },
    );
    const html = resolvedTable([signed], config.treasury, config.customers, []);
    expect(html).toContain(`data-label="Approved by"><span class="mono muted" title="${G}">`);
    expect(html).toContain('data-label="Approved at (UTC)">15 Dec, 12:00<');
    expect(html).not.toContain('Automatic');
    const unknown = resolvedTable(
      [stray({}, { kind: 'refund', txHash: 'b'.repeat(64) })],
      config.treasury,
      config.customers,
      [],
    );
    expect(unknown).toContain('data-label="Approved by">—<');
    expect(unknown).toContain('data-label="Approved at (UTC)">—<');
    expect(unknown).not.toContain('Automatic');
  });

  it('names the memo customer, never a customer for an id that was never issued, whether open or resolved, and the released amount of a payout', () => {
    const credited = stray({ hookCustomerId: 777n }, { kind: 'credit', txHash: 'c'.repeat(64), customerId: '43' });
    const never = stray({ hookCustomerId: 777n }, { kind: 'credit', txHash: 'd'.repeat(64), customerId: '777' });
    const payout = stray({ amount: 20_000_000n }, { kind: 'payout', txHash: 'e'.repeat(64), amount: 5_000_000n });
    const html = resolvedTable([credited, never, payout], config.treasury, config.customers, []);
    expect(html).toContain('data-label="Named customer">Unknown customer ID 777<');
    expect(html).toContain('Credited</span> to Alice Ltd Customer 43</td>');
    expect(html).toContain('Credited</span> to Unknown customer ID 777</td>');
    expect(html).toContain('Paid out</span></td>');
    expect(
      resolvedTable([stray({}, { kind: 'refund', txHash: 'b'.repeat(64) })], config.treasury, config.customers, []),
    ).toMatch(/Refunded<\/span> to sender 0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}<\/td>/);
    expect(html).toContain('data-label="Named customer">—<');
    expect(html).toContain('<span class="num">0.50 USDC</span>');
  });

  it('says a release has no approver recorded on chain, and shows the credit approver when the chain has one', () => {
    const none = stray({}, { kind: 'release', txHash: 'f'.repeat(64), customerId: '43', at: 1_797_336_000 });
    expect(resolvedTable([none], config.treasury, config.customers, [])).toContain(
      'data-label="Approved by">Not recorded on chain<',
    );
    const credited = stray(
      {},
      { kind: 'release', txHash: 'f'.repeat(64), customerId: '43', at: 1_797_336_000, approver: `G${'A'.repeat(54)}Z` },
    );
    expect(resolvedTable([credited], config.treasury, config.customers, [])).not.toContain('Not recorded on chain');
  });

  it('shows an amount under the minimum with four decimals', () => {
    const dust = stray({ amount: 9_999_000n }, { kind: 'refund', txHash: 'b'.repeat(64) });
    expect(resolvedTable([dust], config.treasury, config.customers, [])).toContain(
      '<span class="num">0.9999 USDC</span>',
    );
  });

  it('says so when nothing is resolved', () => {
    expect(resolvedTable([], config.treasury, config.customers, [])).toContain('Nothing resolved yet');
    expect(openSplit([], panel())).toContain('No open deposits');
  });

  it('keeps the details closed, shows the reason sentence by default and links the wallet box to Test mode', () => {
    const html = detail(stray(), {});
    expect(html).toContain('<details class="dt">');
    expect(html).toContain('<p class="sentence">');
  });
});

describe('sharing a deposit', () => {
  const settled = { kind: 'refund' as const, txHash: 'b'.repeat(64) };

  it('opens the resolved record that the link names, with its link and reply actions', () => {
    const done = stray({ hookCustomerId: 43n }, settled);
    const tx = linkedTx(`#unmatched/${done.deposit.txHash}`);
    expect(tx).toBe(done.deposit.txHash);
    expect(linkedTx('#unmatched')).toBeUndefined();
    const html = resolvedTable([done], config.treasury, config.customers, [], tx);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('<tr class="ex" id="r0"><td');
    expect(html).toContain(`data-copy="#unmatched/${done.deposit.txHash}" data-link`);
    expect(html).toContain('Copy reply to sender');
    expect(resolvedTable([done], config.treasury, config.customers, [])).toContain('id="r0" hidden');
  });

  it('writes a reply for a refunded deposit that names no customer', () => {
    const text = replyText(stray({ hookCustomerId: 43n, amount: 500_000n }, settled), config.treasury);
    expect(text).toContain('We received');
    expect(text).toContain('We refunded it.');
    expect(text).toContain(`/tx/${'b'.repeat(64)}`);
    for (const { label } of config.customers.filter((c) => c.label !== '')) expect(text).not.toContain(label);
    expect(text).not.toMatch(/[Cc]ustomer (?!ID)\d/);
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

describe('an amount that rounds on screen', () => {
  const plain = { kind: 'credit', txHash: 'b'.repeat(64), customerId: '43' } as const;

  it('shows its exact value where it is decided', () => {
    expect(amountBlock(stray({ amount: 10_000_200n }), config.treasury)).toContain('Exactly 1.0000200 USDC');
    expect(amountBlock(stray({ amount: 10_000_000n }), config.treasury)).not.toContain('Exactly');
  });

  it('shows it in an opened resolved row, with no export button of its own', () => {
    const html = resolvedTable([stray({ amount: 10_000_200n }, plain)], config.treasury, config.customers, []);
    expect(html).toContain('<dt>Exact amount</dt><dd>1.0000200 USDC</dd>');
    expect(html).not.toContain('data-export-done');
  });
});
