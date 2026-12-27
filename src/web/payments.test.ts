import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDeposits } from '../recovery/load.ts';
import { SETTLED_BADGES } from './badges.ts';
import { arrange } from './desk-model.ts';
import { inflow } from './home.ts';
import type { DeskItem } from '../desk/items.ts';
import type { StrayItem } from '../desk/html.ts';
import {
  bookedTreasuries,
  detailId,
  settlingTreasury,
  exportButton,
  filterLine,
  filterPayments,
  freshPayments,
  paymentRows,
  paymentsCsv,
  paymentsHtml,
  resolvedCsv,
  statementHtml,
  totals,
  type PaymentRow,
} from './payments.ts';
import { pickFacet } from './filters.ts';
import { resolvedTable } from './stray-rows.ts';
import { config, plain, stray } from './testing.ts';
import type { Transit } from './transit.ts';

const T = 1797333998;
const paid = (time: number, amount: bigint): DeskItem =>
  ({
    ...stray({ ledgerTime: time, amount }),
    status: 'paid',
    customerId: 7n,
    customer: 'Bob GmbH',
    via: 'hook',
  }) as unknown as DeskItem;
const refunded = stray({ ledgerTime: T - 50, amount: 3_000_000n }, { kind: 'refund', txHash: 'aa'.repeat(32) });
const credited = stray(
  { ledgerTime: T - 60, amount: 4_000_000n, hookCustomerId: 43n },
  { kind: 'credit', txHash: 'bb'.repeat(32), customerId: '43' },
);
const open = stray({ ledgerTime: T - 10, amount: 2_000_000n, hookCustomerId: 99n });
const burn = (time: number) => ({
  tx: `0x${'cd'.repeat(32)}` as const,
  domain: 0,
  amount: 5_000_000n,
  customerId: 7n,
  time,
});
const csvRecords = (csv: string) => {
  const [head = '', ...lines] = csv.replace('\u{FEFF}', '').split('\n');
  const cells = (line: string): string[] =>
    [...line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map(([, cell = '']) => cell.replace(/^"|"$/g, ''));
  const names = cells(head);
  return { names, lines: lines.map((line) => Object.fromEntries(cells(line).map((c, i) => [names.at(i) ?? '', c]))) };
};
const recorded = async () => {
  const held = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8'));
  const now = Math.max(...held.map((d) => d.ledgerTime)) + 3600;
  const rows = paymentRows(await arrange(held, config), config.treasury, config.customers, undefined, now);
  return { held, rows };
};
const creditedThenReleased = (approver: string) =>
  stray(
    { ledgerTime: T - 60, amount: 4_000_000n },
    {
      kind: 'release',
      txHash: 'ee'.repeat(32),
      creditTx: 'bb'.repeat(32),
      creditAt: T - 30,
      customerId: '43',
      approver,
      at: T,
    },
  );
const seen = new Map([[refunded.deposit.txHash, { burn: '', sentAt: 0, answer: { kind: 'received' as const } }]]);
const rowsOf = (transit?: Transit, legs = seen) =>
  paymentRows(
    [paid(T - 100, 10_000_000n), refunded, credited, open],
    config.treasury,
    config.customers,
    transit,
    T,
    legs,
  );

describe('payment rows', () => {
  it('gives every deposit that reached the treasury its status, newest first', () => {
    expect(rowsOf().map((row) => row.status)).toEqual(['Unmatched', 'Refunded', 'Matched by hand', 'Matched']);
  });

  it('keeps a date, a network and an ID whole where a phone wraps the row', () => {
    const html = paymentsHtml(rowsOf(), { picks: {}, query: '', page: 0 }, T);
    expect(html).toMatch(/&nbsp;\d{2}:\d{2}, Ethereum&nbsp;Sepolia/);
    expect(html).toContain('customer <span class="num">ID 99</span>');
  });

  it('finds a payment credited by hand by the ID it was sent with', () => {
    const rows = rowsOf();
    const byHand = rows.find((row) => row.status === 'Matched by hand');
    expect(byHand).toBeDefined();
    const sentWith = byHand && { ...byHand, audit: { ...byHand.audit, namedId: 443n } };
    expect(filterPayments(sentWith ? [sentWith] : [], { picks: {}, query: '443', page: 0 }, T)).toHaveLength(1);
  });

  it('names the customer, or says the id is unknown', () => {
    expect(rowsOf().map((row) => row.customer)).toEqual([
      'Unknown customer ID 99',
      'Not recorded',
      'Customer 43',
      'Customer 7',
    ]);
  });

  it('adds burns still on their way as In transit, or Delayed after half an hour', () => {
    const rows = rowsOf({ burns: [burn(T - 60), { ...burn(T - 4000), domain: 6 }], failed: [] });
    expect(
      rows.filter((row) => row.status === 'In transit' || row.status === 'Delayed').map((row) => row.status),
    ).toEqual(['In transit', 'Delayed']);
  });

  it('splits the balance into credited and unmatched and keeps in transit apart', () => {
    const t = totals(rowsOf({ burns: [burn(T - 60)], failed: [] }));
    expect([t.credited, t.unmatched, t.moving, t.waiting, t.delayed]).toEqual([
      14_000_000n,
      2_000_000n,
      50_000_000n,
      1,
      0,
    ]);
  });
});

describe('the export for reconciliation', () => {
  const G = 'GAPPROVER';
  const burnTx = `0x${'ee'.repeat(32)}`;
  const item = stray({
    ledgerTime: T - 60,
    amount: 10_000_200n,
    hookCustomerId: 999n,
    chain: {
      network: 'testnet',
      ledger: 1,
      eventId: '1-1',
      cctp: { sourceDomain: 0, nonce: '1', sender: '0xabc', burnTx },
      settled: { kind: 'credit', txHash: 'bb'.repeat(32), customerId: '43', approver: G, at: T },
    },
  });
  const read = (items: DeskItem[], customers = config.customers) =>
    csvRecords(paymentsCsv(paymentRows(items, config.treasury, customers, undefined, T))).lines;

  it('adds the reconciliation columns after the ones a reader already has', () => {
    const [head = ''] = paymentsCsv([]).replace('\u{FEFF}', '').split('\n');
    expect(head).toMatch(
      /^Amount \(USDC\),.*,Stellar transaction,Source transaction,Sender,Reference,Customer ID first named,Credited to customer ID,Credited to customer name,Unmatched reason,Decision,Approved by,Settlement transaction,"Settlement date/,
    );
  });

  it('says what was named, who it was booked to, why, and who approved', () => {
    const [row] = read([item]);
    expect(row).toMatchObject({
      'Exact amount (USDC)': '1.0000200',
      'Source transaction': burnTx,
      'Customer ID first named': '999',
      'Credited to customer ID': '43',
      'Unmatched reason': 'Unknown customer ID 999',
      Decision: 'Matched by hand',
      'Approved by': G,
      'Settlement transaction': 'bb'.repeat(32),
      'Settlement date (ISO 8601, UTC)': new Date(T * 1000).toISOString(),
    });
  });

  it('keeps the credit and its approver apart from a later release', () => {
    const released = creditedThenReleased(G);
    const lines = read([released]);
    expect(lines).toHaveLength(2);
    for (const line of lines)
      expect(line).toMatchObject({
        Decision: 'Released',
        'Approved by': '',
        'Settlement transaction': 'ee'.repeat(32),
        'Credit transaction': 'bb'.repeat(32),
        'Credit date (ISO 8601, UTC)': new Date((T - 30) * 1000).toISOString(),
        'Credit approved by': G,
      });
  });

  const releasedWith = (extra: object) => {
    const released = creditedThenReleased(G);
    const settled = { ...released.deposit.chain?.settled, ...extra };
    return read([
      { ...released, deposit: { ...released.deposit, chain: { ...released.deposit.chain, settled } } } as DeskItem,
    ]);
  };

  it('gives both approvers of a released credit to the credit', () => {
    for (const line of releasedWith({ firstApprover: 'GA' }))
      expect(line).toMatchObject({ 'Approved by': '', 'Credit approved by': `GA and ${G}` });
  });

  it('says an approval was post-quantum', () => {
    const settled = { ...item.deposit.chain?.settled, postQuantum: true };
    const signed = { ...item, deposit: { ...item.deposit, chain: { ...item.deposit.chain, settled } } } as DeskItem;
    expect(read([signed])[0]?.['Approved by']).toBe(`Post-quantum key ${G}`);
  });

  it('says the approval of a released credit was post-quantum', () => {
    for (const line of releasedWith({ postQuantum: true }))
      expect(line).toMatchObject({ 'Approved by': '', 'Credit approved by': `Post-quantum key ${G}` });
  });

  it('takes an approver from an approval file only when its signature is valid and for the same decision', () => {
    const settled = { kind: 'refund', txHash: 'bb'.repeat(32) } as const;
    const approvedAs = (signature: string, kind: string): string | undefined => {
      const bare = stray({ ledgerTime: T - 60, amount: 1_000_000n }, settled);
      const approval = { signature, choice: { kind }, decision: { decidedBy: G } };
      return read([{ ...bare, approval } as unknown as DeskItem])[0]?.['Approved by'];
    };
    expect(approvedAs('valid', 'refund')).toBe(G);
    expect(approvedAs('unlisted', 'refund')).toBe('');
    expect(approvedAs('valid', 'credit')).toBe('');
  });

  it('says who a paid and a released arrival were booked to', () => {
    const released = creditedThenReleased(G);
    expect(read([paid(T - 100, 10_000_000n)])[0]?.['Credited to customer ID']).toBe('7');
    expect(read([released])[0]?.['Credited to customer ID']).toBe('43');
  });

  it('shows the credit of a released payment that was credited first', () => {
    const rows = paymentRows([creditedThenReleased(G)], config.treasury, config.customers, undefined, T);
    const html = paymentsHtml(rows);
    expect(html).toContain('<p class="matchwhy">Credited to customer ID 43 after review.</p>');
    expect(html).toContain('<b>Matched by hand</b>');
    expect(html).toContain('<b>Release payout</b>');
  });

  it('leaves a value the desk does not know empty', () => {
    const [row] = read([open]);
    expect(row).toMatchObject({
      'Credited to customer ID': '',
      'Credited to customer name': '',
      Decision: '',
      'Approved by': '',
      'Settlement transaction': '',
      'Settlement date (ISO 8601, UTC)': '',
    });
  });

  it('never lets a cell run as a formula, and keeps signed amounts as numbers', () => {
    const named = config.customers.map((c) => ({ ...c, label: c.id === 43n ? '=1+1' : '@sum' }));
    expect(read([item], named)[0]?.['Credited to customer name']).toBe("'=1+1");
    const sigil = config.customers.map((c) => ({ ...c, label: '@sum' }));
    expect(read([item], sigil)[0]?.['Credited to customer name']).toBe("'@sum");
    expect(read([refunded]).map((row) => row['Amount (USDC)'])).toContain('-0.3000');
    const tabbed = config.customers.map((c) => ({ ...c, label: '\t=1' }));
    expect(read([item], tabbed)[0]?.['Credited to customer name']).toBe("'\t=1");
  });

  it('shows the exact value of a rounded amount in the opened row', () => {
    const html = paymentsHtml(paymentRows([item], config.treasury, config.customers, undefined, T));
    expect(html).toContain('<dt>Exact amount</dt><dd>1.0000200 USDC</dd>');
  });
});

describe('a date range over money that arrived and left in different months', () => {
  const at = (iso: string): number => Date.parse(iso) / 1000;
  const item = stray(
    { ledgerTime: at('2026-11-30T23:00:00Z'), amount: 30_000_000n },
    { kind: 'refund', txHash: 'aa'.repeat(32), at: at('2026-12-02T10:00:00Z') },
  );
  const rows = paymentRows([item], config.treasury, config.customers, undefined, T);
  const state = (date: string) => ({ ...freshPayments, picks: { date } });
  const exported = (date: string): (string | undefined)[] =>
    paymentsCsv(filterPayments(rows, state(date), T))
      .split('\n')
      .slice(1)
      .map((line) => line.split(',')[2]);

  it('keeps only the movements dated inside the range, on the page and in the export', () => {
    for (const [date, direction, sign] of [
      ['2026-12-01..2026-12-31', 'Out', '−'],
      ['2026-11-01..2026-11-30', 'In', ''],
    ] as const) {
      expect(exported(date)).toEqual([direction]);
      expect(exportButton(rows, state(date), T).label).toBe('Export 1 row');
      const html = paymentsHtml(rows, state(date), T);
      expect(html).toContain('Showing 1-1 of 1');
      expect(html.includes('<tr class="out"')).toBe(direction === 'Out');
      expect(html).toContain(`<span class="num">${sign}<span`);
      expect(html).not.toContain('class="stmt"');
    }
    expect(exported('2026-11-01..2026-12-31')).toEqual(['Out', 'In']);
    expect(exported('2027-01-01..')).toEqual([]);
  });
});

describe('a reversed date range', () => {
  it('lists no rows and turns the export off', () => {
    const rows = paymentRows([paid(T - 100, 10_000_000n)], config.treasury, config.customers, undefined, T);
    const state = { picks: {}, query: '', page: 0 };
    pickFacet(state.picks, 'date', '2026-12-24..2026-12-20');
    expect(exportButton(rows, state, T)).toEqual({ label: 'Export 0 rows', disabled: true });
    expect(paymentsHtml(rows, state, T)).toContain('No payments match');
  });
});

describe('a searched hash with no match', () => {
  it('offers Find a deposit with the hash filled in', () => {
    const rows = paymentRows([paid(T - 100, 10_000_000n)], config.treasury, config.customers, undefined, T);
    const hash = `0x${'6d'.repeat(32)}`;
    expect(paymentsHtml(rows, { query: hash, picks: {}, page: 0 }, T)).toContain(
      `href="deposit.html?tx=${hash}">Look it up in Find a deposit</a>`,
    );
  });
});

describe('large amounts', () => {
  const rows = paymentRows([paid(T - 10, 12_345_000_001n)], config.treasury, config.customers, undefined, T);

  it('separates thousands where a person reads them and never in the CSV', () => {
    const html = paymentsHtml(rows);
    expect(html).toContain('<span title="1,234.5000001">1,234.50</span> USDC');
    expect(html).toContain('<dt>Exact amount</dt><dd>1,234.5000001 USDC</dd>');
    expect(paymentsCsv(rows)).toContain('1234.50,1234.5000001,');
  });

  it('finds the amount typed with or without the separator', () => {
    for (const query of ['1,234', '1234', '1,234.50'])
      expect(filterPayments(rows, { ...freshPayments, query }, T)).toHaveLength(1);
  });
});

describe('the Resolved export', () => {
  const G = 'GAPPROVER';
  const approvers = [{ publicKey: G, name: 'Ada' }];
  const released = creditedThenReleased(G);
  const foreign = stray(
    { ledgerTime: T - 90, asset: 'EURC:GISSUER', hookCustomerId: 43n },
    { kind: 'refund', txHash: 'aa'.repeat(32), at: T },
  );
  const table = (items: StrayItem[]) =>
    csvRecords(resolvedCsv(items, config.treasury, config.customers, approvers, items, T));

  it('holds the audit columns and the facts of each deposit, with no column twice', () => {
    const { names, lines } = table([released]);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining(['Amount', 'Exact amount', 'Decision', 'Settlement transaction', 'Credit approved by']),
    );
    expect(lines).toHaveLength(2);
    for (const line of lines)
      expect(line).toMatchObject({
        Asset: 'USDC',
        'Arrival date (ISO 8601, UTC)': new Date((T - 60) * 1000).toISOString(),
        'Arrival transaction': released.deposit.txHash,
        'Approved by': '',
        'Approver name': '',
        'Credit approved by': G,
        'Credit approver name': 'Ada',
      });
    expect(lines[0]?.['Likely owner']).not.toBeUndefined();
    expect(lines[0]?.['Evidence']).not.toBeUndefined();
    expect(names.slice(-2)).toEqual(['Gross sent (USDC)', 'CCTP fee (USDC)']);
  });

  it('calls both rows of a refund just sent Refund sent, as the page does', () => {
    const { lines } = table([foreign]);
    expect(lines.map((line) => [line['Decision'], line['Status']])).toEqual([
      ['Refund', 'Refund sent'],
      ['Refund', 'Refund sent'],
    ]);
  });

  it('keeps a deposit in another asset and names that asset', () => {
    const { lines } = table([foreign]);
    expect(lines.map((line) => line['Asset'])).toEqual(['EURC:GISSUER', 'EURC:GISSUER']);
  });
});

describe('burn amounts', () => {
  it('scales the six decimals of a burn to the seven of Stellar', () => {
    const [row] = rowsOf({ burns: [{ ...burn(T - 60), amount: 6_500_000n }], failed: [] }).filter(
      (r) => r.status === 'In transit',
    );
    expect(row?.amount).toBe(65_000_000n);
    expect(paymentsHtml(rowsOf({ burns: [{ ...burn(T - 60), amount: 6_500_000n }], failed: [] }))).toContain('6.50');
  });
});

describe('an approval that does not match what happened on chain', () => {
  it('names no approver on the settled rows', () => {
    const otherCustomer = {
      signature: 'valid' as const,
      by: 'A',
      decision: { decidedBy: `G${'A'.repeat(55)}` },
      at: '2026-12-19T09:38:00Z',
      verdict: 'credit',
      choice: { kind: 'credit' as const, customerId: 99n },
    };
    const item = { ...credited, approval: otherCustomer } as typeof credited;
    const csv = resolvedCsv([item], config.treasury, config.customers, [], [], T);
    expect(csv).not.toContain(otherCustomer.decision.decidedBy);
    const rows = paymentRows([item], config.treasury, config.customers, undefined, T);
    expect(paymentsCsv(rows)).not.toContain(otherCustomer.decision.decidedBy);
  });
});

describe('a released payment with the credit approval in the loaded file', () => {
  it('names nobody as the approver of the release', () => {
    const decidedBy = `G${'B'.repeat(55)}`;
    const creditSigned = {
      signature: 'valid' as const,
      by: 'A',
      decision: { decidedBy },
      at: '2026-12-19T09:38:00Z',
      verdict: 'credit',
      choice: { kind: 'credit' as const, customerId: 43n },
    };
    const released = stray(
      { ledgerTime: T - 60, amount: 4_000_000n },
      { kind: 'release', txHash: 'ee'.repeat(32), creditTx: 'bb'.repeat(32), customerId: '43', at: T },
    );
    const item = { ...released, approval: creditSigned } as typeof released;
    const rows = paymentRows([item], config.treasury, config.customers, undefined, T);
    expect(paymentsCsv(rows)).not.toContain(decidedBy);
    expect(resolvedCsv([item], config.treasury, config.customers, [], [], T)).not.toContain(decidedBy);
    expect(resolvedTable([item], config.treasury, config.customers, [])).not.toContain(decidedBy);
  });
});

describe('payments filters, paging and export', () => {
  const many = Array.from({ length: 23 }, (_, i): PaymentRow => ({
    status: i % 2 === 0 ? 'Matched by hand' : 'Refunded',
    amount: 10_000_000n,
    customer: `Customer ${String(i)}`,
    domain: 'stellar',
    time: T - i,
  }));

  it('shows ten rows a page with a range and disabled Previous on the first page', () => {
    const html = paymentsHtml(many);
    expect(html.match(/class="xb"/g)).toHaveLength(10);
    expect(html).toContain('Showing 1-10 of 34');
    expect(html).toMatch(/data-ppage="-1" disabled/);
  });

  it('shows the last page and disables Next', () => {
    const html = paymentsHtml(many, { ...freshPayments, page: 3 });
    expect(html.match(/class="xb"/g)).toHaveLength(4);
    expect(html).toContain('Showing 31-34 of 34');
    expect(html).toMatch(/data-ppage="1" disabled/);
  });

  it('steps back from the page it drew after the list shrank', () => {
    const state = { ...freshPayments, page: 9 };
    paymentsHtml(many, state);
    expect(state.page).toBe(3);
  });

  it('filters by status and by search text', () => {
    expect(filterPayments(many, { ...freshPayments, picks: { status: 'Refunded' } }, T)).toHaveLength(11);
    expect(filterPayments(many, { ...freshPayments, query: 'customer 22' }, T)).toHaveLength(1);
  });

  it('exports the screen amount, the exact amount and an ISO date with its time zone', () => {
    const exact: PaymentRow = {
      status: 'Matched by hand',
      amount: 14_998_050n,
      customer: 'Customer 7',
      domain: 'stellar',
      time: 1_797_333_998,
    };
    const [head, line] = paymentsCsv([exact]).split('\n');
    expect(head).toContain(
      'Amount (USDC),Exact amount (USDC),Movement,Status,Customer,Counterparty,Network,"Date (ISO 8601, UTC)",Stellar transaction,',
    );
    expect(line).toBe(
      `1.50,1.4998050,In,Matched by hand,Customer 7,,Stellar,2026-12-15T11:26:38.000Z,${','.repeat(16)}`,
    );
    expect(paymentsCsv([{ ...exact, amount: 9_999_000n, belowMinimum: true }]).split('\n')[1]).toMatch(
      /^0\.9999,0\.9999000,/,
    );
  });

  it('ends with the gross amount sent and the CCTP fee, empty where the record holds no fee', async () => {
    const { held, rows } = await recorded();
    const { names, lines } = csvRecords(paymentsCsv(rows));
    expect(names.slice(-3)).toEqual(['Credit approved by', 'Gross sent (USDC)', 'CCTP fee (USDC)']);
    const units = (text = ''): bigint => BigInt(text.replace('.', ''));
    let withFee = 0;
    for (const line of lines) {
      const deposit = held.find((d) => d.txHash === line['Stellar transaction']);
      if (line['Movement'] === 'In' && deposit?.fee !== undefined) {
        expect(units(line['Gross sent (USDC)']) - units(line['CCTP fee (USDC)'])).toBe(deposit.amount);
        expect(units(line['CCTP fee (USDC)'])).toBe(deposit.fee);
        withFee += 1;
      } else expect([line['Gross sent (USDC)'], line['CCTP fee (USDC)']]).toEqual(['', '']);
    }
    expect(withFee).toBe(held.filter((d) => d.fee !== undefined).length);
    expect(withFee).toBeGreaterThan(0);
  });

  it('exports the filtered rows as csv with quoting', () => {
    const csv = paymentsCsv(many.slice(0, 1).map((row) => ({ ...row, customer: 'A, "B"' })));
    expect(csv.split('\n')).toHaveLength(2);
    expect(csv).toContain('"A, ""B"""');
  });
});

describe('payments table', () => {
  it('shows the status badges, a reconciliation line and an expandable row per payment', () => {
    const html = paymentsHtml(rowsOf({ burns: [burn(T - 60)], failed: [] }));
    for (const word of ['Matched', 'Matched by hand', 'Refunded', 'In transit'])
      expect(html).toContain(`</svg>${word}</span>`);
    expect(html).toContain('href="#unmatched" data-go="unmatched">Unmatched');
    expect(html).toContain('Not yet on Stellar');
    expect(html).toContain('Refund payout');
    expect(html).toMatch(
      /<dl class="stmt"[^>]*>.*<dt>Matched<\/dt>.*<dt>Unmatched<\/dt>.*<div data-op="="><dt>Balance<\/dt>/s,
    );
    expect(html.match(/class="xb"/g)).toHaveLength(6);
  });

  it('states the reconciliation as one sum with the balance last', () => {
    const rows = paymentRows(
      [
        paid(T - 100, 10_000_000n),
        plain(
          { ledgerTime: T - 5, amount: 5_000_000n },
          { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T },
        ),
      ],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    const html = paymentsHtml(rows);
    const terms = [...html.matchAll(/<div(?: data-op="(.)")?><dt>([^<]*)<\/dt>/g)].map(([, op = '', label]) =>
      [op, label].join(' ').trim(),
    );
    expect(terms).toEqual(['Matched', '+ Unmatched', '+ Received', '− Paid out', '= Balance']);
    expect(html).not.toMatch(/<dd class="num">−/);
  });

  it('shows one result line instead of the statement while searching, and names a search that finds nothing', () => {
    const rows = paymentRows([paid(T - 100, 10_000_000n)], config.treasury, config.customers, undefined, T);
    const found = paymentsHtml(rows, { query: 'bob', picks: {}, page: 0 }, T);
    expect(found).not.toContain('class="stmt"');
    expect(found).toContain('<p class="recon">1 result: <span title="1.00">1.00</span> USDC in.</p>');
    const none = paymentsHtml(rows, { query: '<zzz', picks: {}, page: 0 }, T);
    expect(none).toContain('No payments match "&lt;zzz"');
    expect(none).toContain('Search by customer, amount, reference, invoice, network, sender or transaction.');
    expect(none).toContain('data-clear-search');
    const beside = paymentsHtml(rows, { query: 'inv-4302', picks: {}, page: 0, elsewhere: true }, T);
    expect(beside).toContain('The search box lists other results for this. Pick one there.');
    expect(paymentsHtml(rows)).toContain('class="stmt"');
  });

  it('prints a sum that adds up, keeping the exact figures in the titles', () => {
    const html = statementHtml({ ...totals([]), credited: 10_040_000n, unmatched: 10_040_000n, balance: 20_080_000n });
    expect([...html.matchAll(/<span title="([^"]*)">([^<]*)</g)].map(([, exact, shown]) => [exact, shown])).toEqual([
      ['1.004', '1.01'],
      ['1.004', '1.00'],
      ['2.008', '2.01'],
    ]);
  });

  it('prints exact figures when a part of the line is under half a cent, so it still adds up', () => {
    const html = statementHtml({ ...totals([]), credited: 10_000_000n, unmatched: 40_000n, balance: 10_040_000n });
    expect([...html.matchAll(/<dd class="num">([^<]*) USDC/g)].map(([, shown]) => shown)).toEqual([
      '1.00',
      '0.004',
      '1.004',
    ]);
  });

  it('gives two waiting burns of one transaction their own rows, and keeps one mark from burn to arrival', () => {
    const twins = rowsOf({ burns: [burn(T - 60), burn(T - 60)], failed: [] }).filter((r) => r.status === 'In transit');
    expect(new Set(twins.map((row) => detailId(row))).size).toBe(2);
    const marks = (rows: readonly PaymentRow[]): string[] =>
      [...paymentsHtml(rows, freshPayments, T).matchAll(/data-from="([^"]*)"/g)].map(([, from = '']) => from);
    const [waiting] = twins;
    if (!waiting) throw new Error('no waiting burn');
    const landed: PaymentRow = { ...waiting, status: 'Matched', key: 'tx-event', stellarTx: 'ab'.repeat(32) };
    expect(marks([landed])).toEqual(marks([waiting]));
    expect(marks([waiting])).toHaveLength(1);
  });

  it('says a released payment was matched to the customer', () => {
    expect(SETTLED_BADGES.Released).toContain('title="Matched to the customer, then sent out of the treasury."');
  });

  it('finds a reference of digits, and a hand match by either word or the Matched filter', () => {
    const item = paid(T - 100, 10_000_000n);
    const memo = { type: 'text', value: '20260012' };
    const rows = paymentRows(
      [{ ...item, deposit: { ...item.deposit, memo } } as DeskItem, credited],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    const found = (query: string, picks = {}): string[] =>
      filterPayments(rows, { query, picks, page: 0 }, T).map((row) => row.status);
    expect(found('20260012')).toEqual(['Matched']);
    expect(found('credited')).toEqual(['Matched by hand']);
    expect(found('matched')).toEqual(['Matched by hand', 'Matched']);
    expect(found('', { status: 'Matched' })).toEqual(['Matched by hand', 'Matched']);
    expect(found('', { status: 'Matched by hand' })).toEqual(['Matched by hand']);
    expect(paymentsCsv(rows).split('\r\n')[0]).toContain(',Sender,Reference,');
  });

  it('gives the payments of one Stellar transaction their own detail rows, and shows a long reference in full', () => {
    const item = paid(T - 100, 10_000_000n);
    const memo = { type: 'text', value: 'INV-2026-000000000000000000000042' };
    const of = (eventId: string): DeskItem =>
      ({ ...item, deposit: { ...item.deposit, memo, chain: { ...item.deposit.chain, eventId } } }) as DeskItem;
    const html = paymentsHtml(paymentRows([of('1'), of('2')], config.treasury, config.customers, undefined, T));
    const ids = [...html.matchAll(/aria-controls="(x-[^"]*)"/g)].map(([, id]) => id);
    expect(new Set(ids).size).toBe(2);
    expect(html).toContain(`title="${memo.value}"`);
    expect(html).toContain(`<dt>Reference</dt><dd class="mono">${memo.value}</dd>`);
  });

  it('leads an opened payment with why it was matched, then its steps with only the times that are known', () => {
    const item = {
      ...paid(T - 100, 10_000_000n),
      via: 'hook, via deposit address',
      links: [{ label: 'Sent from Ethereum Sepolia', value: `0x${'ab'.repeat(32)}` }],
    } as DeskItem;
    const at = paymentsHtml(paymentRows([item], config.treasury, config.customers, undefined, T));
    const detail = at.slice(at.indexOf('class="ex"'));
    expect(detail).toContain('<p class="matchwhy">Matched by customer ID 7 in the deposit address.</p>');
    const steps = [...detail.matchAll(/<li>.*?<\/li>/g)].map(([li]) => li.replace(/<[^>]*>/g, ' '));
    expect(steps.map((s) => s.trim().split(/\s{2,}/)[0])).toEqual([
      'Sent from Ethereum Sepolia',
      'Received on Stellar',
      'Matched',
    ]);
    expect(steps[0]).not.toContain('UTC');
    expect(detail).toContain(`href="https://sepolia.etherscan.io/tx/0x${'ab'.repeat(32)}"`);
    expect(steps[1]).toContain('UTC');
    expect(steps[2]).not.toContain('UTC');
    expect(detail).not.toContain('<dt>Network</dt>');
  });

  it('says which invoice or memo matched, and why an open deposit did not', () => {
    const memo = (value: string): DeskItem => {
      const item = paid(T - 100, 10_000_000n);
      return { ...item, via: 'memo', deposit: { ...item.deposit, memo: { type: 'text', value } } } as DeskItem;
    };
    const reference = config.customers.flatMap((c) => c.openInvoices)[0]?.reference ?? '';
    const why = (item: DeskItem): string | undefined =>
      paymentRows([item], config.treasury, config.customers, undefined, T)[0]?.why;
    expect(why(memo(reference))).toBe(`Matched by invoice ${reference} in the memo.`);
    expect(why(memo('7'))).toBe('Matched by customer ID 7 in the memo.');
    expect(paymentsHtml(rowsOf())).toContain('<p class="matchwhy">Not matched. Below 1.00 USDC minimum.</p>');
    expect(paymentsHtml(rowsOf())).toContain('<p class="matchwhy">Credited to customer ID 43 after review.</p>');
  });

  it('shows the reference a payment carried, and finds the payment by it', () => {
    const item = paid(T - 100, 10_000_000n);
    const carried = { ...item, deposit: { ...item.deposit, memo: { type: 'text', value: 'INV-<9>' } } } as DeskItem;
    const rows = paymentRows([carried], config.treasury, config.customers, undefined, T);
    const html = paymentsHtml(rows);
    expect(html).toContain('<th class="hide-sm">Reference</th>');
    expect(html).toContain('<td class="hide-sm">INV-&lt;9&gt;</td>');
    expect(html).not.toContain('Direction');
    expect(filterPayments(rows, { ...freshPayments, query: 'inv-<9' }, T)).toHaveLength(1);
  });

  it('leaves the reference column out when no payment in the whole list carries one', () => {
    const rows = paymentRows([paid(T - 100, 10_000_000n)], config.treasury, config.customers, undefined, T);
    const html = paymentsHtml(rows);
    expect(html).not.toContain('Reference</th>');
    expect(html).not.toContain('<td class="hide-sm">—</td>');
    expect(html).toContain('<td colspan="6">');
  });

  it('keeps the id of a payment detail when a newer payment arrives above it', () => {
    const early = { ...paid(T - 100, 10_000_000n) };
    const older = { ...early, deposit: { ...early.deposit, txHash: 'a1'.repeat(32) } } as DeskItem;
    const newer = { ...early, deposit: { ...early.deposit, txHash: 'b2'.repeat(32), ledgerTime: T - 5 } } as DeskItem;
    const ids = (items: DeskItem[]): string[] =>
      [
        ...paymentsHtml(paymentRows(items, config.treasury, config.customers, undefined, T)).matchAll(
          /aria-controls="(x-[^"]*)"/g,
        ),
      ].map(([, id = '']) => id);
    const [before] = ids([older]);
    expect(ids([older, newer])[1]).toBe(before);
  });

  it('states the reconciliation in the table only, with no sentence repeating its figures', () => {
    const released = plain(
      { ledgerTime: T - 20, amount: 2_000_000n, hookCustomerId: 5n, txHash: 'f'.repeat(64) },
      { kind: 'release', txHash: 'ee'.repeat(32), at: T },
    );
    const payout = plain(
      { ledgerTime: T - 5, amount: 5_000_000n },
      { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T },
    );
    const rows = paymentRows(
      [released, refunded, paid(T - 100, 10_000_000n), payout],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    const text = paymentsHtml(rows).replace(/<[^>]*>/g, '');
    expect(text).not.toMatch(/Recorded inflow|less refunded|Nothing in transit|has not reached/);
    expect(text).toMatch(/Paid out0\.50 USDC/);
    expect(paymentsHtml(rows)).not.toContain('class="recon"');
  });

  it('shows the same rows as the export, money out signed and marked, with the refund and release legs', () => {
    const released = plain(
      { ledgerTime: T - 20, amount: 11_000_220n, hookCustomerId: 5n, txHash: 'f'.repeat(64) },
      { kind: 'release', txHash: 'ee'.repeat(32), at: T },
    );
    const rows = paymentRows(
      [released, refunded, credited, paid(T - 100, 10_000_000n)],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    const html = paymentsHtml(rows);
    const shown = [...html.matchAll(/<tr( class="out")? data-search=/g)].map(([, out]) =>
      out === undefined ? 'In' : 'Out',
    );
    const exported = paymentsCsv(rows)
      .split('\n')
      .slice(1)
      .map((line) => line.split(',')[2]);
    expect(shown).toEqual(exported);
    expect(exported.filter((direction) => direction === 'Out')).toHaveLength(2);
    expect(html.match(/<tr class="out"/g)).toHaveLength(2);
  });

  it('shows the recipient of a payout to the approver own key and of a release to any address', () => {
    const signer = 'GBP5TNABPM56T6YJ4JMH4VDNC4GYE2PUGPWDOVQS4GIFFFNZVWD4ACPY';
    const outsider = 'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI';
    const released = plain(
      { ledgerTime: T - 20, amount: 11_000_220n, hookCustomerId: 5n },
      { kind: 'release', txHash: 'ee'.repeat(32), at: T, customerId: '7', to: outsider },
    );
    const payout = plain(
      { ledgerTime: T - 5, amount: 5_000_000n },
      { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T, to: signer, approver: signer },
    );
    const rows = paymentRows([released, payout], config.treasury, config.customers, undefined, T);
    const html = paymentsHtml(rows);
    expect(html).toContain(`<dt>Paid to</dt><dd class="mono">${signer}</dd>`);
    expect(html).toContain(`<dt>Paid to</dt><dd class="mono">${outsider}</dd>`);
    const out = paymentsCsv(rows)
      .split('\n')
      .slice(1)
      .map((line) => line.split(','))
      .filter((cells) => cells[2] === 'Out');
    expect(out.map((cells) => cells[5]).sort()).toEqual([outsider, signer].sort());
  });

  it('names the recipient of an outgoing row, never the signer', () => {
    const to = 'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI';
    const released = plain(
      { ledgerTime: T - 20, amount: 11_000_220n, hookCustomerId: 5n },
      { kind: 'release', txHash: 'ee'.repeat(32), at: T, customerId: '7', to },
    );
    const payout = plain(
      { ledgerTime: T - 5, amount: 5_000_000n },
      { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T, to },
    );
    const rows = paymentRows([released, refunded, payout], config.treasury, config.customers, undefined, T);
    expect(paymentsHtml(rows)).toContain('<th class="hide-sm">Counterparty</th>');
    const lines = paymentsCsv(rows)
      .split('\n')
      .slice(1)
      .map((line) => line.split(','));
    const out = lines.filter((cells) => cells[2] === 'Out');
    expect(out.filter((cells) => cells[3] !== 'Refund sent').map((cells) => cells[5])).toEqual([to, to]);
    expect(paymentsHtml(rows)).toContain(`<dt>Paid to</dt><dd class="mono">${to}</dd>`);
    expect(out.map((cells) => cells[5])).toContain(rows.find((row) => row.status === 'Refunded')?.sender);
  });

  it('says the other party of a payout is not recorded when the chain does not say', () => {
    const payout = plain(
      { ledgerTime: T - 5, amount: 5_000_000n },
      { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T },
    );
    const rows = paymentRows([payout], config.treasury, config.customers, undefined, T);
    expect(paymentsHtml(rows)).toContain('<td class="hide-sm">Not recorded</td>');
  });

  it('shows a paid arrival the admin released as released, not credited, in the rows, the export and the balance', () => {
    const settled = { kind: 'release' as const, txHash: 'ee'.repeat(32), customerId: '7', at: T - 10 };
    const released = {
      ...stray({ ledgerTime: T - 50, amount: 20_000_000n }, settled),
      status: 'paid',
      customerId: 7n,
      customer: 'Bob GmbH',
      via: 'hook',
    } as unknown as DeskItem;
    const rows = paymentRows([released], config.treasury, config.customers, undefined, T);
    expect(rows.map((row) => row.status)).toEqual(['Released']);
    expect(totals(rows).credited).toBe(0n);
    expect(totals(rows).balance).toBe(0n);
    expect(
      paymentsCsv(rows)
        .split('\n')
        .slice(1)
        .map((line) => line.split(',')[2]),
    ).toEqual(['Out', 'In']);
  });

  it('gives money in, money out and money returned their own badge colours', () => {
    const html = paymentsHtml(
      paymentRows(
        [
          plain(
            { ledgerTime: T - 20, amount: 11_000_220n, hookCustomerId: 5n },
            { kind: 'release', txHash: 'ee'.repeat(32) },
          ),
          refunded,
          credited,
        ],
        config.treasury,
        config.customers,
        undefined,
        T,
        seen,
      ),
    );
    expect(html).toMatch(/class="badge ok"><svg[^>]*><use href="#i-user"[^>]*\/><\/svg>Matched by hand/);
    expect(html).toMatch(/class="badge out" title="[^"]+"><svg[^>]*><use[^>]*\/><\/svg>Released/);
    expect(html).toMatch(/class="badge ret"><svg[^>]*><use[^>]*\/><\/svg>Refunded/);
  });

  it('writes the exact amount with seven decimals on every row', () => {
    const csv = paymentsCsv(rowsOf());
    const exact = csv
      .split('\n')
      .slice(1)
      .map((line) => line.split(',')[1] ?? '');
    expect(exact.length).toBeGreaterThan(0);
    for (const value of exact) expect(value).toMatch(/^-?\d+\.\d{7}$/);
  });

  it('puts the pager inside the card, shows the Date, Amount, Status and Network chips and the network as plain text', () => {
    const html = paymentsHtml(rowsOf());
    expect(html).toMatch(/<div class="tbl">.*<div class="pg">.*<\/div><\/div>/s);
    for (const id of ['date', 'amount', 'status', 'network']) expect(html).toContain(`data-facet="${id}"`);
    expect(html).not.toContain('class="tag"');
    expect(html).toContain('<td class="hide-sm">Ethereum Sepolia</td>');
    expect(html).not.toMatch(/0x[0-9a-fA-F…]+ \(/);
  });

  it('names the Refunded status Refunds in the Status filter', () => {
    expect(paymentsHtml(rowsOf())).toContain('<option value="Refunded">Refunds</option>');
  });

  it('shows a payout as a negative amount, names what it paid out and mutes the row', () => {
    const payout = stray(
      { ledgerTime: T - 5, amount: 40_000_000n },
      { kind: 'payout', txHash: 'cc'.repeat(32), amount: 20_000_000n },
    );
    const [row] = paymentRows([payout], config.treasury, config.customers, undefined, T);
    expect(row?.customer).toBe('Unrecorded funds paid out');
    const html = paymentsHtml(row ? [row] : []);
    expect(html).toContain('<tr class="out"');
    expect(html).toContain('<span class="num">−<span title="2.00">2.00</span> USDC</span>');
    expect(paymentsCsv(row ? [row] : [])).toContain('\n-2.00,-2.0000000,Out,Paid out');
  });

  it('records a payout as money out against the plain transfer that funded it', () => {
    const payout = plain(
      { ledgerTime: T - 5, amount: 5_000_000n },
      { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T + 40 },
    );
    const rows = paymentRows([payout], config.treasury, config.customers, undefined, T);
    expect(rows.map((row) => [row.status, row.customer, row.time])).toEqual([
      ['Paid out', 'Unrecorded funds paid out', T + 40],
      ['Received', 'Transfer with no payment record', T - 5],
    ]);
    expect(totals(rows)).toMatchObject({ other: 5_000_000n, outgoing: 5_000_000n, balance: 0n });
  });

  it('keeps what a partial payout left in the treasury', () => {
    const rows = paymentRows(
      [plain({ amount: 40_000_000n }, { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n })],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    expect(totals(rows)).toMatchObject({ received: 40_000_000n, paidOut: 5_000_000n, balance: 35_000_000n });
  });

  it('lets a payout larger than its transfer take the balance below zero', () => {
    const rows = paymentRows(
      [plain({ amount: 10_000_000n }, { kind: 'payout', txHash: 'cc'.repeat(32), amount: 30_000_000n })],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    expect(totals(rows).balance).toBe(-20_000_000n);
  });

  it('takes a payout against a customer deposit out of the balance and leaves it credited', () => {
    const rows = paymentRows(
      [
        {
          ...paid(T - 100, 10_000_000n),
          deposit: {
            ...paid(T - 100, 10_000_000n).deposit,
            chain: {
              network: 'testnet',
              ledger: 1,
              eventId: 'e',
              settled: { kind: 'payout', txHash: 'dd'.repeat(32), amount: 4_000_000n, at: T },
            },
          },
        },
      ],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    expect(rows.map((row) => row.status)).toEqual(['Paid out', 'Matched']);
    expect(totals(rows)).toMatchObject({ credited: 10_000_000n, paidOut: 4_000_000n, balance: 6_000_000n, other: 0n });
  });

  it('counts a release as money out and a refund likewise', () => {
    const released = plain(
      { ledgerTime: T - 20, amount: 11_000_220n, hookCustomerId: 5n },
      { kind: 'release', txHash: 'ee'.repeat(32), at: T },
    );
    const rows = paymentRows([released, refunded], config.treasury, config.customers, undefined, T);
    expect(rows.map((row) => row.status).sort()).toEqual(['Refunded', 'Released']);
    expect(totals(rows)).toMatchObject({ balance: 0n, inflow: 14_000_220n, outgoing: 14_000_220n });
  });

  it('exports signed movements that sum to the balance, each out-leg with its own transaction', () => {
    const payout = plain(
      { ledgerTime: T - 5, amount: 40_000_000n },
      { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T },
    );
    const released = plain(
      { ledgerTime: T - 20, amount: 11_000_220n, hookCustomerId: 5n, txHash: 'f'.repeat(64) },
      { kind: 'release', txHash: 'ee'.repeat(32), at: T },
    );
    const rows = paymentRows([payout, released, refunded, credited], config.treasury, config.customers, undefined, T);
    const lines = paymentsCsv(rows)
      .split('\n')
      .slice(1)
      .map((line) => line.split(','));
    const sum = lines.reduce((total, cells) => total + BigInt(Math.round(Number(cells[1]) * 1e7)), 0n);
    expect(sum).toBe(totals(rows).balance);
    expect(
      lines
        .filter((cells) => cells[2] === 'Out')
        .map((cells) => cells[8])
        .sort(),
    ).toEqual(['aa'.repeat(32), 'cc'.repeat(32), 'ee'.repeat(32)]);
  });

  it('leaves a payment still in transit out of the export, so the exact column sums to the balance', () => {
    const rows = paymentRows([credited], config.treasury, config.customers, { burns: [burn(T - 60)], failed: [] }, T);
    expect(rows.some((row) => row.status === 'In transit')).toBe(true);
    const sum = paymentsCsv(rows)
      .split('\n')
      .slice(1)
      .reduce((total, line) => total + BigInt(Math.round(Number(line.split(',')[1]) * 1e7)), 0n);
    expect(sum).toBe(totals(rows).balance);
  });

  it('does not change a past period when a payout lands later', () => {
    const before = paymentRows(
      [plain({ ledgerTime: T - 5, amount: 40_000_000n })],
      config.treasury,
      config.customers,
      undefined,
      T + 60,
    );
    const after = paymentRows(
      [
        plain(
          { ledgerTime: T - 5, amount: 40_000_000n },
          { kind: 'payout', txHash: 'cc'.repeat(32), amount: 5_000_000n, at: T + 30 },
        ),
      ],
      config.treasury,
      config.customers,
      undefined,
      T + 60,
    );
    const past = (rows: PaymentRow[]) => inflow(rows, T + 60, '7d');
    expect(past(after).total).toBe(past(before).total);
  });

  it('shows an amount under the minimum with four decimals and never rounds it up to the minimum', () => {
    const dust = stray({ ledgerTime: T, amount: 9_999_000n, hookCustomerId: 7n });
    const html = paymentsHtml(paymentRows([dust], config.treasury, config.customers, undefined, T));
    expect(html).toContain('<span class="num">0.9999 USDC</span>');
  });

  it('says in plain words that transit is unknown when the live read failed, and dates the figures', () => {
    const html = paymentsHtml(rowsOf(), { ...freshPayments, saved: T });
    expect(html).toContain('Could not read payments in transit. Reload to try again.');
    expect(html).toContain('<span class="asof">As of 15 Dec, 11:26 UTC</span>');
    expect(html).not.toContain('Nothing in transit');
  });

  it('shows the customer name with the ID as secondary text, and finds a customer by name', () => {
    const rows = rowsOf();
    expect(paymentsHtml(rows)).toContain('<td>Bob GmbH <span class="muted">Customer 7</span></td>');
    expect(filterPayments(rows, { ...freshPayments, query: 'bob' }, T).map((row) => row.customer)).toEqual([
      'Customer 7',
    ]);
  });

  it('says how many rows the export will hold, filtered or not', () => {
    const rows = rowsOf();
    for (const state of [
      freshPayments,
      { ...freshPayments, query: 'bob' },
      { ...freshPayments, picks: { status: 'Refunded' } },
    ]) {
      const file = paymentsCsv(filterPayments(rows, state, T))
        .split('\n')
        .slice(1);
      const count = String(file.length);
      expect(exportButton(rows, state, T).label).toBe(`Export ${count} ${file.length === 1 ? 'row' : 'rows'}`);
      if (state !== freshPayments)
        expect(paymentsHtml(rows, state, T)).toContain(`${count} ${file.length === 1 ? 'result' : 'results'}`);
    }
    expect(exportButton(rows, { ...freshPayments, query: 'zzzz' }, T)).toEqual({
      label: 'Export 0 rows',
      disabled: true,
    });
  });

  it('leaves an in-transit payment out of the count and says so beside the results', () => {
    const open = rowsOf({ burns: [burn(T - 60)], failed: [] });
    const state = { ...freshPayments, query: '7' };
    const html = paymentsHtml(open, state, T);
    expect(html).toContain('1 still in transit, not exported.');
    expect(exportButton(open, state, T).label).toBe(
      `Export ${String(paymentsCsv(filterPayments(open, state, T)).split('\n').length - 1)} row`,
    );
  });

  it('names a row left out of an unfiltered export only when there is one', () => {
    const open = rowsOf({ burns: [burn(T - 60)], failed: [] });
    expect(paymentsHtml(open, freshPayments, T)).toContain('<p class="recon">1 still in transit, not exported.</p>');
    expect(paymentsHtml(rowsOf(), freshPayments, T)).not.toContain('not exported');
  });

  it('writes Refund sent on the outgoing half in the file, and finds it by those words', () => {
    const statuses = csvRecords(paymentsCsv(rowsOf())).lines.map((line) => [line['Movement'], line['Status']]);
    expect(statuses).toContainEqual(['Out', 'Refund sent']);
    expect(statuses).toContainEqual(['In', 'Refunded']);
    expect(statuses).not.toContainEqual(['Out', 'Refunded']);
    expect(filterPayments(rowsOf(), { ...freshPayments, query: 'refund sent' }, T)).not.toEqual([]);
  });

  it('calls the money sent back Refund sent, and the arrival it belongs to Refunded', () => {
    const html = paymentsHtml(rowsOf());
    expect(html.match(/Refund sent<\/span>/g)).toHaveLength(1);
    expect(html).toMatch(/<tr class="out"[^>]*>(?:(?!<\/tr>).)*Refund sent/);
    expect(html.match(/Refunded<\/span>/g)).toHaveLength(1);
  });

  it('calls the arrival Refund sent too while the refund is not confirmed', () => {
    const rows = rowsOf(undefined, new Map());
    expect(paymentsHtml(rows)).not.toContain('Refunded</span>');
    const statuses = csvRecords(paymentsCsv(rows)).lines.map((line) => line['Status']);
    expect(statuses).not.toContain('Refunded');
  });

  it('finds the payment that paid an invoice by the invoice number', () => {
    const credit = stray(
      { ledgerTime: T - 60, amount: 11_000_220n, hookCustomerId: 999n },
      { kind: 'credit', txHash: 'bb'.repeat(32), customerId: '43' },
    );
    const rows = paymentRows([credit, open], config.treasury, config.customers, undefined, T);
    expect(filterPayments(rows, { ...freshPayments, query: 'INV-4301' }, T).map((row) => row.customer)).toEqual([
      'Customer 43',
    ]);
  });

  it('matches a numeric search to the customer id exactly and hides paging when nothing matches', () => {
    const rows = rowsOf();
    expect(filterPayments(rows, { ...freshPayments, query: '99' }, T).map((row) => row.customer)).toEqual([
      'Unknown customer ID 99',
    ]);
    expect(filterPayments(rows, { ...freshPayments, query: '9' }, T)).toHaveLength(0);
    const none = paymentsHtml(rows, { ...freshPayments, query: 'zzzz' });
    expect(none).toContain('No payments match');
    expect(none).not.toContain('data-ppage');
  });

  it('keeps a numeric search finding amounts, and ignores leading zeros on an id', () => {
    const rows = rowsOf();
    expect(filterPayments(rows, { ...freshPayments, query: '0.4' }, T).map((row) => row.amount)).toEqual([4_000_000n]);
    expect(filterPayments(rows, { ...freshPayments, query: '099' }, T).map((row) => row.customer)).toContain(
      'Unknown customer ID 99',
    );
  });

  it('finds a transaction by any part of its hash of at least four characters, and by every amount shown', () => {
    const rows = rowsOf();
    const hashed = paymentRows(
      [stray({ ledgerTime: T - 5, txHash: 'c0de1234'.repeat(8) }, { kind: 'refund', txHash: 'f00dbeef'.repeat(8) })],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    expect(filterPayments(hashed, { ...freshPayments, query: 'e1234c0' }, T)).toHaveLength(1);
    expect(filterPayments(hashed, { ...freshPayments, query: 'dbee' }, T)).toHaveLength(1);
    expect(filterPayments(hashed, { ...freshPayments, query: 'd12' }, T)).toHaveLength(0);
    expect(filterPayments(rows, { ...freshPayments, query: '0.2000' }, T).map((row) => row.status)).toEqual([
      'Unmatched',
    ]);
    const same = paymentRows(
      [paid(T - 5, 15_000_000n), paid(T - 6, 15_000_000n), paid(T - 7, 10_000_000n)],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    expect(filterPayments(same, { ...freshPayments, query: '1.50' }, T)).toHaveLength(2);
    const hidden = paymentRows(
      [paid(T - 5, 11_000_220n), paid(T - 6, 10_000_000n)],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    expect(filterPayments(hidden, { ...freshPayments, query: '0022' }, T)).toHaveLength(0);
    expect(filterPayments(hidden, { ...freshPayments, query: '22' }, T)).toHaveLength(0);
    expect(filterPayments(hidden, { ...freshPayments, query: '0' }, T)).toHaveLength(0);
    const burnt = paymentRows(
      [
        {
          ...stray({ ledgerTime: T - 5, txHash: 'c0de1234'.repeat(8) }),
          status: 'paid',
          customerId: 7n,
          customer: 'Bob',
          via: 'hook',
        } as unknown as DeskItem,
      ],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    const withBurn = burnt.map((row) => ({ ...row, sourceTx: `0x${'9a8b'.repeat(16)}` }));
    expect(filterPayments(withBurn, { ...freshPayments, query: '9a8b9a' }, T)).toHaveLength(1);
  });

  it('names the treasuries the recorded snapshot books, the current one first and no older one without a deposit', () => {
    const held = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8'));
    const { treasury, history = [] } = config.deployments as typeof config.deployments & {
      history?: { treasury: { id: string } }[];
    };
    expect(bookedTreasuries(held, config.deployments)).toEqual([treasury.id, history.at(-1)?.treasury.id]);
    expect(bookedTreasuries([], config.deployments)).toEqual([treasury.id]);
  });

  it('settles a stray at the treasury it sits in, and the current one otherwise', () => {
    const held = parseDeposits(readFileSync(new URL('../../data/desk-snapshot.json', import.meta.url), 'utf8'));
    const { treasury, history = [] } = config.deployments as typeof config.deployments & {
      history?: { treasury: { id: string } }[];
    };
    const older = held.find((d) => d.hookCustomerId === 999n);
    expect(older).toBeDefined();
    expect(settlingTreasury(older ?? { destination: '' }, config.deployments)).toBe(history.at(-1)?.treasury.id);
    expect(
      settlingTreasury({ destination: 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37' }, config.deployments),
    ).toBe(treasury.id);
  });

  it('says so when there are no payments', () => {
    expect(paymentsHtml([])).toContain('No payments yet');
  });

  it('matches the treasury USDC balance read from the chain on the recorded snapshot', async () => {
    const { rows } = await recorded();
    const t = totals(rows);
    const onChain = 162_998_610n + 194_998_200n;
    expect(t.balance).toBe(onChain);
    expect(t.balance).toBe(t.inflow + t.other - t.outgoing);
    const csv = paymentsCsv(rows)
      .split('\n')
      .slice(1)
      .reduce((total, line) => total + BigInt(Math.round(Number(line.split(',')[1]) * 1e7)), 0n);
    expect(csv).toBe(onChain);
  });
});

describe('what a filter says', () => {
  it('counts the results, or says that nothing matches', () => {
    const rows = paymentRows([paid(T, 10_000_000n)], config.treasury, config.customers, undefined, T);
    expect(filterLine(rows, freshPayments, T)).toBe('1 result');
    expect(filterLine(rows, { ...freshPayments, query: 'nobody' }, T)).toBe('No payments match');
  });
});
