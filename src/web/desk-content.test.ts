import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { amountHtml, paidTable, strayCards, ownTable } from '../desk/html.ts';
import { deskItems, type DeskItem } from '../desk/items.ts';
import { groupDesk } from '../desk/html.ts';
import { alice, bob } from '../recovery/fixtures.ts';
import { treasuriesOf } from '../deploy/record.ts';
import { paymentRows } from './payments.ts';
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

describe('payments', () => {
  const paid = (ledgerTime: number, via: string) =>
    ({
      ...stray({ ledgerTime, amount: BigInt(ledgerTime % 1000) * 10_000_000n }),
      status: 'paid',
      customerId: 7n,
      customer: 'Bob GmbH',
      via,
    }) as unknown as Parameters<typeof paidTable>[0][number];

  it('lists the newest payment first', () => {
    const html = paidTable([paid(1_797_000_001, 'hook'), paid(1_797_000_003, 'hook'), paid(1_797_000_002, 'hook')]);
    expect([...html.matchAll(/data-label="Amount"><span title="([^"]+)"/g)].map((m) => Number(m[1]))).toEqual([
      3, 2, 1,
    ]);
  });

  it('says how a payment was attributed in plain words', () => {
    const html = paidTable([
      paid(1_797_000_000, 'hook'),
      paid(1_797_000_001, 'hook, via deposit address'),
      paid(1_797_000_002, 'memo'),
      paid(1_797_000_003, 'muxed'),
    ]);
    expect(html).toContain('Customer id in the transfer');
    expect(html).toContain('>Deposit address<');
    expect(html).toContain('Memo on the transfer');
    expect(html).toContain('Customer id in the address');
    expect(html).not.toMatch(/data-label="Attributed by">hook/);
  });

  it('marks the table so the phone shows each payment as a compact card', () => {
    expect(paidTable([paid(1_797_000_000, 'hook')])).toContain('<table class="ledger">');
    expect(readFileSync(new URL('./styles.css', import.meta.url), 'utf8')).toContain('.ledger tr {\n    display: grid');
  });
});

describe('the statement and the search key hint', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');

  it('turns into one line per figure with a ruled balance in a narrow card', () => {
    expect(css).toContain('#payments-body {\n  container-type: inline-size;');
    expect(css).toMatch(/@container \(width < 700px\) \{\s*\.stmt \{\s*flex-direction: column;/);
    expect(css).toMatch(/\.stmt div:last-child \{\s*border-top: 1px solid/);
  });

  it('shows the slash key only where there is a pointer to hover, and not while focused or filled', () => {
    expect(css).toMatch(/\.search kbd \{\s*display: none;/);
    expect(css).toMatch(/@media \(hover: hover\) \{\s*\.search:not\(:focus-within\) input:placeholder-shown \+ kbd/);
    expect(readFileSync(new URL('./desk-shell.ts', import.meta.url), 'utf8')).toContain(
      '<kbd aria-hidden="true">/</kbd></label>',
    );
  });
});

describe('a re-read on the desk', () => {
  const desk = readFileSync(new URL('./desk.ts', import.meta.url), 'utf8');

  it('says that the search box finds invoices', () => {
    expect(readFileSync(new URL('./desk-shell.ts', import.meta.url), 'utf8')).toContain(
      'placeholder="Search customers, invoices, transactions"',
    );
  });

  it('moves the Updated line also when nothing changed', () => {
    expect(desk).toContain("showRows(current);\n      byId('status').innerHTML = statusLine(current, readAt);");
  });

  it('refreshes in full after falling behind, and keeps the minute pace while books and chain differ', () => {
    expect(desk).toContain('if (turn.behind) {\n      await refresh();');
    expect(desk).toContain('void reread();');
    expect(desk).toContain('waits.ran(turn.complete && !circleSilent);');
  });
});

describe('a pressed button', () => {
  it('goes a shade darker and 1 px down, and stays still under reduced motion', () => {
    const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
    const block = /@media \(prefers-reduced-motion: no-preference\) \{[^@]*?:active \{[^}]*\}/.exec(css)?.[0];
    expect(block).toContain(':is(button, .btn):not(:disabled):active');
    expect(block).toContain('filter: brightness(0.92);');
    expect(block).toContain('translate: 0 1px;');
    expect(block).toContain('translate 120ms');
  });
});

describe('the card headings', () => {
  it('keeps a gap between a heading icon and its label', () => {
    expect(readFileSync(new URL('./styles.css', import.meta.url), 'utf8')).toContain(
      '.kpi-h .ic {\n  margin-right: var(--s2)',
    );
  });
});

describe('a stray held for its amount', () => {
  it('shows the exact amount in the header, not a rounded one', () => {
    const item = stray({ amount: 9_999_000n, hookCustomerId: 7n });
    expect(item.exception.belowMinimum).toBe(true);
    const html = strayCards([item], config.treasury, () => '', 'none');
    expect(html).toContain('<h3 class="amt"><span>0.9999</span> USDC');
    expect(html).not.toContain('1.00</span>');
  });
});

describe('stray owners', () => {
  it('names a strong or a possible match instead of a score', () => {
    const item = { ...stray({ hookCustomerId: 43n }), choice: { kind: 'credit' as const, customerId: 43n } };
    const html = strayCards(
      [{ ...item, candidates: item.candidates.map((c) => ({ ...c, score: 100 })) }],
      config.treasury,
      () => '',
      'none',
    );
    expect(html).toMatch(/<span class="badge ok">Strong match<\/span>/);
    expect(html).not.toMatch(/score \d/);
  });

  it('gives Strong only to the candidate the suggestion names', () => {
    const item = { ...stray({ hookCustomerId: 43n }), choice: { kind: 'credit' as const, customerId: 43n } };
    const [first] = item.candidates;
    if (!first) throw new Error('expected a candidate');
    const strong = { ...first, score: 100 };
    const other = { ...strong, customerId: 99n, label: 'Other Ltd' };
    const named = strayCards([{ ...item, candidates: [strong, other] }], config.treasury, () => '', 'none');
    expect(named.match(/Strong match/g)).toHaveLength(1);
    expect(named).toContain('Other Ltd</b> (id 99) <span class="badge">Possible match');
    const held = strayCards(
      [{ ...item, choice: { kind: 'hold' as const }, candidates: [strong, other] }],
      config.treasury,
      () => '',
      'none',
    );
    expect(held).not.toContain('Strong match');
  });
});

describe('stray approver', () => {
  it('names the approver on a settled stray when a valid approval record exists', () => {
    const done = stray({}, { kind: 'refund', txHash: 'b'.repeat(64) });
    const approval = {
      signature: 'valid' as const,
      by: 'Ada',
      at: '2026-12-01',
      verdict: 'refund',
      choice: { kind: 'refund' as const },
    };
    expect(strayCards([{ ...done, approval } as typeof done], config.treasury, () => '', 'none')).toContain(
      'Refunded on chain by the treasury. Approved by Ada.',
    );
    expect(strayCards([done], config.treasury, () => '', 'none')).not.toContain('Approved by');
  });

  it('does not name the approver when the signed choice differs from the settlement', () => {
    const done = stray({}, { kind: 'refund', txHash: 'b'.repeat(64) });
    const approval = {
      signature: 'valid' as const,
      by: 'Ada',
      at: '2026-12-01',
      verdict: 'credit 99',
      choice: { kind: 'credit' as const, customerId: 99n },
    };
    expect(strayCards([{ ...done, approval } as typeof done], config.treasury, () => '', 'none')).not.toContain(
      'Approved by Ada',
    );
    const hold = { ...approval, verdict: 'hold', choice: { kind: 'hold' as const } };
    const paid = stray({}, { kind: 'payout', txHash: 'c'.repeat(64) });
    expect(strayCards([{ ...paid, approval: hold } as typeof paid], config.treasury, () => '', 'none')).not.toContain(
      'Approved by Ada',
    );
  });
});

describe('settled stray', () => {
  const html = strayCards(
    [stray({ hookCustomerId: 43n }, { kind: 'refund', txHash: 'b'.repeat(64) })],
    config.treasury,
    () => '',
    'none',
  );
  const detail = html.slice(html.indexOf('<article'));

  it('says what was done before anything else and labels the old suggestion', () => {
    expect(detail.indexOf('Refunded on chain by the treasury.')).toBeLessThan(detail.indexOf('class="lead"'));
    expect(detail).toContain('<p class="decision">Suggested at the time: ');
    expect(detail).not.toContain('Suggested decision');
    expect(detail).not.toContain('Not approved yet');
  });

  it('says what the desk suggested then and now when the decision followed an older ranking', () => {
    const done = {
      ...stray({ hookCustomerId: 43n }, { kind: 'refund', txHash: 'b'.repeat(64) }),
      choice: { kind: 'credit' as const, customerId: 43n },
      verdict: 'credit customer 43 (Alice Ltd)',
    };
    const approval = {
      signature: 'valid' as const,
      by: 'Ada',
      at: '2026-12-16T20:17:03.670Z',
      verdict: 'refund to 0x1 on Ethereum Sepolia',
      choice: { kind: 'refund' as const },
    };
    const html = strayCards([{ ...done, approval } as typeof done], config.treasury, () => '', 'none');
    expect(html).toContain(
      'An approver chose refund on 2026-12-16, from what the desk showed then. Today the desk suggests credit customer 43 (Alice Ltd).',
    );
    expect(html).not.toContain('overrode');
  });

  it('says a suggestion that still stands only once', () => {
    expect(detail).not.toContain('Today the desk suggests');
    expect(strayCards([stray()], config.treasury, () => '', 'none')).not.toContain('Today the desk suggests');
  });

  it('keeps the plain label on an open stray', () => {
    expect(strayCards([stray()], config.treasury, () => '', 'none')).toContain('Suggested decision: ');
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

describe('treasury list', () => {
  const paid = {
    ...stray({ ledgerTime: 1_797_333_998, amount: 12_000_000n }),
    status: 'paid',
    customerId: 7n,
    customer: 'Bob GmbH',
    via: 'hook',
  } as unknown as DeskItem;
  const rows = paymentRows([paid], config.treasury, config.customers, undefined, 1_797_334_000);

  it('shows the network, accepted networks, smallest amount and deploy date', () => {
    const html = treasuryList(config.deployments, config.treasury);
    expect(html).toContain('<dt>Network</dt><dd>Stellar testnet</dd>');
    expect(html).toContain(
      '<dt>Accepts</dt><dd>Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Avalanche Fuji and Stellar</dd>',
    );
    expect(html).toContain('<dt>Minimum deposit</dt>');
    expect(html).toContain('<dt>Deployed (UTC)</dt><dd>20 Dec, 18:49</dd>');
    expect(html).not.toContain('History');
    expect(html).not.toContain('Test SDF');
    expect(html).not.toContain('RPC');
  });

  it('copies every contract ID it shows', () => {
    const html = treasuryList(config.deployments, config.treasury, rows);
    for (const id of [config.deployments.treasury.id, config.deployments.receiver.id, config.deployments.usdc]) {
      expect(html).toContain(`<span class="mono">${id}</span><button class="btn icb" type="button" data-copy="${id}"`);
    }
  });

  it('splits the balance by contract, each with an explorer link', () => {
    const [current, previous] = treasuriesOf(config.deployments);
    const html = treasuryList(config.deployments, config.treasury, rows, undefined, [
      { treasury: current?.treasury ?? '', balance: 60_000_000n },
      { treasury: previous?.treasury ?? '', balance: 223_000_000n },
    ]);
    expect(html).toContain(
      '<dt>Current contract</dt><dd><span title="6.00">6.00</span> USDC <a class="ext" href="https://stellar.expert/explorer/testnet/contract/' +
        (current?.treasury ?? '') +
        '"',
    );
    expect(html).toContain(
      '<dt>Previous contract</dt><dd><span title="22.30">22.30</span> USDC <a class="ext" href="https://stellar.expert/explorer/testnet/contract/' +
        (previous?.treasury ?? '') +
        '"',
    );
    expect(html).toContain('The older treasury keeps its balance. New payments go to the current one.');
    expect(html).toContain(`data-copy="${previous?.treasury ?? ''}"`);
    expect(treasuryList({ ...config.deployments, history: [] }, config.treasury)).not.toContain('Previous contract');
  });

  it('keeps the previous contract listed when the chain read fails', () => {
    const [, previous] = treasuriesOf(config.deployments);
    expect(
      treasuryList(config.deployments, config.treasury, rows, undefined, undefined, [previous?.treasury ?? '']),
    ).toContain('Previous contract');
  });

  it('shows the balance with a vault icon', () => {
    const html = treasuryList(config.deployments, config.treasury, rows);
    expect(html).toContain('href="#i-vault"');
    expect(html).toContain('<span title="1.20">1.20</span><small>USDC</small>');
  });
});

it('drops the header Send button while the page body shows its own', () => {
  expect(readFileSync(new URL('./styles.css', import.meta.url), 'utf8')).toContain(
    'body:has([data-view]:not([hidden]) :is([data-send], [data-try-send]):not([hidden] *)) .top .tsend {\n  display: none;',
  );
});

it('keeps the small controls at least 24 px', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const rule = (selector: string): string => css.split(`\n${selector} {\n`)[1]?.split('}')[0] ?? '';
  expect(rule('.fchip .fclear')).toContain('min-width: 24px;\n  min-height: 24px;');
  expect(rule('.xb')).toContain('min-height: 24px;');
  expect(rule('.resolved .xb')).toContain('min-height: 24px;');
  expect(rule('.dc-ev .dc-lnk')).not.toContain('min-height');
});
