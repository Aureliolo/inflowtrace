import { describe, expect, it } from 'vitest';
import { amountHtml, paidTable, straySplit, ownTable } from '../demo/page.ts';
import { deskItems } from '../demo/demo.ts';
import { groupDesk } from '../demo/page.ts';
import { alice, bob } from '../recovery/fixtures.ts';
import { KIND_CHIPS, strayMatches } from './stray-filter.ts';
import { treasuryList } from './treasury.ts';
import { config, stray } from './testing.ts';

describe('amounts', () => {
  it('shows two decimals with the exact amount in the title', () => {
    expect(amountHtml(11_000_220n)).toBe('<span title="1.100022">1.10</span>');
    expect(amountHtml(19_998_000n)).toBe('<span title="1.9998">2.00</span>');
  });

  it('keeps the exact amount when rounding would hide a non-zero one', () => {
    expect(amountHtml(100n)).toBe('<span title="0.00001">0.00001</span>');
    expect(amountHtml(0n)).toBe('<span title="0.00">0.00</span>');
  });
});

describe('stray owners', () => {
  it('names a strong or a possible match instead of a score', () => {
    const item = { ...stray({ hookCustomerId: 43n }), choice: { kind: 'credit' as const, customerId: 43n } };
    const html = straySplit([{ ...item, candidates: item.candidates.map((c) => ({ ...c, score: 100 })) }], config.treasury, () => '', 'none');
    expect(html).toMatch(/<span class="badge ok">Strong match<\/span>/);
    expect(html).not.toMatch(/score \d/);
  });

  it('gives Strong only to the candidate the suggestion names', () => {
    const item = { ...stray({ hookCustomerId: 43n }), choice: { kind: 'credit' as const, customerId: 43n } };
    const [first] = item.candidates;
    if (!first) throw new Error('expected a candidate');
    const strong = { ...first, score: 100 };
    const other = { ...strong, customerId: 99n, label: 'Other Ltd' };
    const named = straySplit([{ ...item, candidates: [strong, other] }], config.treasury, () => '', 'none');
    expect(named.match(/Strong match/g)).toHaveLength(1);
    expect(named).toContain('Other Ltd</b> (id 99) <span class="badge">Possible match');
    const held = straySplit([{ ...item, choice: { kind: 'hold' as const }, candidates: [strong, other] }], config.treasury, () => '', 'none');
    expect(held).not.toContain('Strong match');
  });

  it('keeps the time on one line', () => {
    expect(straySplit([stray()], config.treasury, () => '', 'none')).toContain('<span class="when">');
  });
});

describe('settled stray', () => {
  const html = straySplit([stray({ hookCustomerId: 43n }, { kind: 'refund', txHash: 'b'.repeat(64) })], config.treasury, () => '', 'none');
  const detail = html.slice(html.indexOf('<article'));

  it('says what was done before anything else and labels the old suggestion', () => {
    expect(detail.indexOf('Refunded on chain by the treasury.')).toBeLessThan(detail.indexOf('class="lead"'));
    expect(detail).toContain('<p class="decision">Suggested at the time: ');
    expect(detail).not.toContain('Suggested decision');
    expect(detail).not.toContain('Not approved yet');
  });

  it('keeps the plain label on an open stray', () => {
    expect(straySplit([stray()], config.treasury, () => '', 'none')).toContain('Suggested decision: ');
  });
});

describe('payments table', () => {
  const items = deskItems({
    deposits: [{ ...stray().deposit, hookCustomerId: 43n, amount: 11_000_220n }],
    records: [],
    customers: [alice, bob, ...config.customers],
    treasury: config.treasury,
  });
  const paid = groupDesk(items).paid;

  it('has a date and a status beside the amount', () => {
    expect(paid).toHaveLength(1);
    const html = paidTable(paid);
    for (const head of ['Date', 'Amount (USDC)', 'Status']) expect(html).toContain(`<th>${head}</th>`);
    expect(html).toContain('<td class="when" data-label="Date">15 Dec');
    expect(html).toContain('<span class="badge ok">Paid</span>');
    expect(html).toContain('<span title="1.100022">1.10</span>');
  });

  it('rounds the treasury own transfers too', () => {
    const own = items.map((i) => ({ ...i, status: 'own' as const }));
    expect(ownTable(own)).toContain('<span title="1.100022">1.10</span>');
  });
});

describe('stray filter', () => {
  it('matches the search text in any case and ignores surrounding spaces', () => {
    expect(strayMatches('Customer 999 is not issued', 'refund', { query: ' CUSTOMER 999 ', kinds: new Set() })).toBe(true);
    expect(strayMatches('Customer 999 is not issued', 'refund', { query: 'abc', kinds: new Set() })).toBe(false);
  });

  it('shows only the chosen kinds, or every kind when none is chosen', () => {
    expect(strayMatches('x', 'refund', { query: '', kinds: new Set(['credit']) })).toBe(false);
    expect(strayMatches('x', 'credit', { query: '', kinds: new Set(['credit', 'hold']) })).toBe(true);
    expect(strayMatches('x', 'refund', { query: '', kinds: new Set() })).toBe(true);
  });

  it('marks every row and detail with the kind the chips filter on', () => {
    const html = straySplit([stray()], config.treasury, () => '', 'none');
    expect(html.match(/data-kind="(refund|credit|review|hold)"/g)).toHaveLength(2);
    expect(KIND_CHIPS.map(([kind]) => kind)).toEqual(['refund', 'credit', 'review', 'hold', 'payout']);
  });

  it('gives a paid-out stray a chip', () => {
    const html = straySplit([stray({}, { kind: 'payout', txHash: 'b'.repeat(64) })], config.treasury, () => '', 'none');
    const kinds = new Set(html.match(/data-kind="(\w+)"/g)?.map((k) => k.slice(11, -1)));
    expect([...kinds].every((kind) => KIND_CHIPS.some(([chip]) => chip === kind))).toBe(true);
    expect(kinds.has('payout')).toBe(true);
  });

  it('searches the stray data and not the buttons beside it', () => {
    const item = stray({ hookCustomerId: 43n });
    const html = straySplit([item], config.treasury, () => '<button>ZZ Refund button</button>', 'none');
    const search = /<button class="row"[^>]*data-search="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(search).toContain(item.deposit.txHash);
    expect(search).toContain('Alice Ltd');
    expect(search).toContain(item.sender);
    expect(search.toLowerCase()).not.toContain('zz refund button');
  });
});

describe('treasury list', () => {
  it('lists the ids, the deploy date, the smallest amount and the network as key and value', () => {
    const html = treasuryList(config.deployments, config.treasury, 'Test SDF Network ; September 2015');
    expect(html).toContain(`<dt>Treasury</dt><dd class="mono">${config.deployments.treasury.id}</dd>`);
    expect(html).toContain('<dt>Deployed</dt><dd>16 Dec 2026, 20:02 UTC</dd>');
    expect(html).toContain('<dt>Smallest amount</dt>');
    expect(html).toContain('<dt>Network</dt><dd>Test SDF Network ; September 2015</dd>');
    expect(html).not.toContain('RPC');
  });
});
