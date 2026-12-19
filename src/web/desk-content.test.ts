import { readFileSync } from 'node:fs';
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

describe('pay links', () => {
  it('gives every customer a copy button holding the link to the pay page with the id and an empty amount', () => {
    const html = treasuryList(config.deployments, config.treasury, config.customers, 'https://desk.example/pay.html');
    for (const { id, label } of config.customers) {
      expect(html).toContain(`data-copy="https://desk.example/pay.html?id=${String(id)}&amp;amount="`);
      expect(html).toContain(`aria-label="Copy the pay link for ${label}"`);
    }
    expect(html.match(/>Copy pay link</g)).toHaveLength(config.customers.length);
  });
});

describe('payments', () => {
  const paid = (ledgerTime: number, via: string) => ({ ...stray({ ledgerTime, amount: BigInt(ledgerTime % 1000) * 10_000_000n }), status: 'paid', customerId: 7n, customer: 'Bob GmbH', via }) as unknown as Parameters<typeof paidTable>[0][number];

  it('lists the newest payment first', () => {
    const html = paidTable([paid(1_797_000_001, 'hook'), paid(1_797_000_003, 'hook'), paid(1_797_000_002, 'hook')]);
    expect([...html.matchAll(/data-label="Amount"><span title="([^"]+)"/g)].map((m) => Number(m[1]))).toEqual([3, 2, 1]);
  });

  it('says how a payment was attributed in plain words', () => {
    const html = paidTable([paid(1_797_000_000, 'hook'), paid(1_797_000_001, 'hook, via deposit address'), paid(1_797_000_002, 'memo'), paid(1_797_000_003, 'muxed')]);
    expect(html).toContain('Customer id in the transfer');
    expect(html).toContain('>Deposit address<');
    expect(html).toContain('Memo on the transfer');
    expect(html).toContain('Customer id in the address');
    expect(html).not.toMatch(/data-label="Attributed by">hook/);
  });

  it('marks the table so the phone shows each payment as a compact card', () => {
    expect(paidTable([paid(1_797_000_000, 'hook')])).toContain('<table class="ledger">');
    expect(readFileSync(new URL('./styles.css', import.meta.url), 'utf8')).toContain('.ledger tr{display:grid');
  });
});

describe('a stray held for its amount', () => {
  it('shows the exact amount in the header and the row, not a rounded one', () => {
    const item = stray({ amount: 9_999_000n, hookCustomerId: 7n });
    expect(item.exception.belowMinimum).toBe(true);
    const html = straySplit([item], config.treasury, () => '', 'none');
    expect(html).toContain('<h3 class="amt"><span>0.9999</span> USDC');
    expect(html).toContain('<span class="amt"><span>0.9999</span> USDC');
    expect(html).not.toContain('1.00</span>');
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

describe('stray banner and approver', () => {
  const open = stray({ hookCustomerId: 43n });
  it('puts the banner under the header, before the lead text', () => {
    const html = straySplit([open], config.treasury, () => 'FOOT', 'none', () => '<div class="why">BANNER</div>');
    expect(html.indexOf('</h3>')).toBeLessThan(html.indexOf('BANNER'));
    expect(html.indexOf('BANNER')).toBeLessThan(html.indexOf('class="lead"'));
    expect(html.indexOf('BANNER')).toBeLessThan(html.indexOf('FOOT'));
  });

  it('names the approver on a settled stray when a valid approval record exists', () => {
    const done = stray({}, { kind: 'refund', txHash: 'b'.repeat(64) });
    const approval = { signature: 'valid' as const, by: 'Ada', at: '2026-12-01', verdict: 'refund', choice: { kind: 'refund' as const } };
    expect(straySplit([{ ...done, approval } as typeof done], config.treasury, () => '', 'none')).toContain('Refunded on chain by the treasury. Approved by Ada.');
    expect(straySplit([done], config.treasury, () => '', 'none')).not.toContain('Approved by');
  });

  it('does not name the approver when the signed choice differs from the settlement', () => {
    const done = stray({}, { kind: 'refund', txHash: 'b'.repeat(64) });
    const approval = { signature: 'valid' as const, by: 'Ada', at: '2026-12-01', verdict: 'credit 99', choice: { kind: 'credit' as const, customerId: 99n } };
    expect(straySplit([{ ...done, approval } as typeof done], config.treasury, () => '', 'none')).not.toContain('Approved by Ada');
    const hold = { ...approval, verdict: 'hold', choice: { kind: 'hold' as const } };
    const paid = stray({}, { kind: 'payout', txHash: 'c'.repeat(64) });
    expect(straySplit([{ ...paid, approval: hold } as typeof paid], config.treasury, () => '', 'none')).not.toContain('Approved by Ada');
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
    const html = treasuryList(config.deployments, config.treasury, config.customers, 'https://desk.example/pay.html');
    expect(html).toContain(`<dt>Treasury</dt><dd class="mono">${config.deployments.treasury.id}</dd>`);
    expect(html).toContain('<dt>Deployed</dt><dd>16 Dec 2026, 20:02 UTC</dd>');
    expect(html).toContain('<dt>Smallest amount</dt>');
    expect(html).toContain('<dt>Network</dt><dd>Stellar testnet</dd>');
    expect(html).not.toContain('Test SDF');
    expect(html).not.toContain('RPC');
  });
});
