import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { fakeLive } from '../live/fake.ts';
import { runRecover } from '../recovery/cli.ts';
import { formatUsdc } from '../recovery/format.ts';
import { alice, bob, deposit, evmSender, treasury } from '../recovery/fixtures.ts';
import { demoApprovals, deskItems, depositOf, parseArrivals, strayLines } from '../desk/items.ts';
import { Keypair } from '@stellar/stellar-sdk';
import { parseCustomers, parseDeposits } from '../recovery/load.ts';
import { renderPage, STYLE } from '../desk/document.ts';
import { DESK_TITLE, deskBody, escapeHtml } from '../desk/html.ts';
import { runDemo } from './run.ts';
import { readRefunds } from '../refund/refund.ts';

const fixtures = fileURLToPath(new URL('../../test/fixtures/demo', import.meta.url));
const customersPath = fileURLToPath(new URL('../../data/customers.json', import.meta.url));
const approvers = fileURLToPath(new URL('../../data/approvers.json', import.meta.url));
const deployments = fileURLToPath(new URL('../../data/deployments.json', import.meta.url));
const json = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

function recoverPage(deposits: unknown[]): string {
  const files: Record<string, string> = { d: json(deposits), c: json({ treasury, customers: [alice, bob] }) };
  const write = vi.fn();
  const result = runRecover(['--html', 'out.html', 'd', 'c'], (path) => files[path] ?? '', write);
  expect(result.code).toBe(0);
  return write.mock.calls[0]?.[1] as string;
}

async function demoPage(read = (path: string): string => readFileSync(path, 'utf8')): Promise<string> {
  const write = vi.fn();
  const result = await runDemo(['--html', 'out.html'], {
    read,
    write,
    live: () => fakeLive(),
    fixtures,
    customers: customersPath,
    approvers,
    deployments,
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
  });
  expect(result.code).toBe(0);
  return write.mock.calls[0]?.[1] as string;
}

const cards = (page: string): string[] =>
  page
    .split('<article')
    .slice(1)
    .map((c) => c.split('</article>')[0] ?? '');
const approvedCard = (c: string): boolean => c.includes('Signature valid.');

describe('review page', () => {
  it('escapes a memo that holds a script tag', () => {
    const page = recoverPage([deposit({ memo: { type: 'text', value: '<script>alert(1)</script>"x"' } })]);
    expect(page).not.toContain('<script');
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&quot;x&quot;');
  });

  it('escapes every special character', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });

  it('counts paid, to credit, to refund, held and needs-review deposits in the header', async () => {
    const page = await demoPage();
    const total = (name: string): string => new RegExp(`<span>${name}</span><b>(\\d+)</b>`).exec(page)?.[1] ?? '0';
    const count = (kind: string): string =>
      String(cards(page).filter((c) => c.includes(`class="stray ${kind} suggested"`) && !approvedCard(c)).length);
    expect(total('Paid')).toBe('5');
    const inState = (state: string): number => cards(page).filter((c) => c.includes(` ${state}"`)).length;
    expect(total('Approved')).toBe(String(inState('approved')));
    expect(total('Settled')).toBe(String(inState('done')));
    expect(inState('done')).toBeGreaterThan(0);
    expect(total('To credit')).toBe(count('credit'));
    expect(total('To refund')).toBe(count('refund'));
    expect(total('Held')).toBe(count('hold'));
    expect(total('Needs review')).toBe(count('review'));
    expect(
      Number(count('credit')) +
        Number(count('refund')) +
        Number(count('hold')) +
        Number(count('review')) +
        Number(total('Approved')) +
        Number(total('Settled')),
    ).toBe(cards(page).length);
    expect(page).toContain('<span>Paid</span><b>5</b><span class="muted" title="5.99988 USDC">6.00 USDC</span>');
  });

  it('gives a suggested, an approved and a finished card three different looks, and says so in the tag', async () => {
    const page = await demoPage();
    const state = (s: string): string => cards(page).find((c) => c.includes(` ${s}"`)) ?? '';
    expect(state('suggested')).toMatch(/<span class="badge (info|warn|ok)">(Suggested|Held|Needs review)/);
    expect(state('approved')).toMatch(/<span class="badge ok">Approved /);
    expect(state('done')).toContain('<span class="badge info">Settled: refunded</span>');
    expect(STYLE).toMatch(/\.cards \.stray\.approved \{\s*border-color: var\(--ok\)/);
    expect(STYLE).not.toMatch(/\.stray\.done \.amt \{/);
  });

  it('wraps the full hash values so they read whole, with no sideways scroll', () => {
    const rule = /\.full code \{([^}]*)\}/.exec(STYLE)?.[1] ?? '';
    expect(rule).toContain('overflow-wrap: anywhere');
    expect(rule).not.toMatch(/nowrap|overflow-x/);
  });

  it('flags a refund that ran without a valid approval, never as calmly done', () => {
    const read = (path: string): string => readFileSync(path, 'utf8');
    const { customers, treasury: desk } = parseCustomers(read(customersPath));
    const refunds = readRefunds(read, `${fixtures}/refunds.json`);
    const unsettled = new Set(refunds.map((r) => r.stray));
    const deposits = [
      ...parseArrivals(read(`${fixtures}/arrivals.json`)).map(depositOf),
      ...parseDeposits(read(`${fixtures}/strays.json`)),
    ].map((d) => {
      const { chain } = d;
      if (!chain || !unsettled.has(d.txHash)) return d;
      return {
        ...d,
        chain: Object.fromEntries(Object.entries(chain).filter(([key]) => key !== 'settled')) as typeof chain,
      };
    });
    const items = deskItems({ deposits, records: [], customers, treasury: desk, approvers: [], refunds });
    const page = renderPage(items, desk, []);
    const alert = cards(page).filter((c) => c.includes(' alert"'));
    expect(alert.length).toBeGreaterThan(0);
    for (const c of alert) {
      expect(c).toContain('<span class="badge bad">Refunded, not approved</span>');
      expect(c).not.toContain('Settled');
    }
    expect(cards(page).filter((c) => c.includes(' done"'))).toHaveLength(
      items.filter((i) => i.status === 'stray' && i.deposit.chain?.settled).length,
    );
    expect(
      items.flatMap((i) => (i.status === 'stray' && i.state === 'alert' ? strayLines(i) : [])).join('\n'),
    ).toContain('without a valid approval');
  });

  it("prints each deposit's full hash, the one approve --tx needs", () => {
    const read = (path: string): string => readFileSync(path, 'utf8');
    const { customers, treasury: desk } = parseCustomers(read(customersPath));
    const deposits = parseDeposits(read(`${fixtures}/strays.json`));
    const items = deskItems({ deposits, records: [], customers, treasury: desk, approvers: [], refunds: [] });
    const strays = items.filter((i) => i.status === 'stray');
    expect(strays.length).toBeGreaterThan(0);
    for (const i of strays) expect(strayLines(i).join('\n')).toContain(i.deposit.txHash);
  });

  it("lists the treasury's own transfers apart, not as strays", () => {
    const sender = 'GOWN';
    const items = deskItems({
      deposits: [deposit({ sender, sourceChain: 'stellar' })],
      records: [],
      customers: [alice, bob],
      treasury: { ...treasury, ownAccounts: [sender] },
    });
    const page = renderPage(items, treasury, []);
    expect(items.map((i) => i.status)).toEqual(['own']);
    expect(page).toContain("Treasury's own transfers");
    expect(cards(page)).toHaveLength(0);
  });

  it('styles a refund card apart from a credit card, and sums each', () => {
    const page = recoverPage([
      deposit({ txHash: 'refund1', amount: 12_3450000n }),
      deposit({ txHash: 'credit1', sender: evmSender, amount: 250_0000000n }),
    ]);
    const [refund = '', credit = ''] = cards(page);
    expect(refund).toContain('class="stray refund suggested"');
    expect(refund).toContain('Suggested refund');
    expect(credit).toContain('class="stray credit suggested"');
    expect(credit).toContain('Suggested credit');
    expect(page).toContain('<span>To refund</span><b>1</b><span class="muted" title="12.345 USDC">12.35 USDC</span>');
    expect(page).toContain('<span>To credit</span><b>1</b><span class="muted" title="250.00 USDC">250.00 USDC</span>');
  });

  it('shows a hand-written deposit as an example and a chain deposit as plain USDC under a header that names the network, with the ids in a detail line', async () => {
    const page = recoverPage([deposit()]);
    expect(cards(page)[0]).toContain('<span title="100.00">100.00</span> USDC (Hand-written example)');
    expect(page).toContain('Treasury asset: USDC (Stellar testnet).');
    const demo = cards(await demoPage());
    expect(demo.filter((c) => c.includes('Hand-written example'))).toHaveLength(4);
    for (const c of demo) expect(c.includes('Hand-written example')).toBe(c.includes('Hand-written deposit'));
    for (const c of demo.filter((x) => !x.includes('Hand-written deposit')))
      expect(c).not.toMatch(/<h3 class="amt">[^<]*Stellar testnet\)/);
    expect(page).toContain(`<p class="detail">Asset ids: ${treasury.assets[0] ?? ''}</p>`);
  });

  it('labels every table cell so a narrow screen can stack the rows instead of scrolling', async () => {
    const page = await demoPage();
    expect(page).toContain('<td data-label="Chain record">');
    expect(STYLE).not.toContain('min-width: 560px');
  });

  it('shows no tile for a state with no deposits', async () => {
    const page = await demoPage();
    expect(page).not.toContain('<b>0</b>');
  });

  it('keeps an event id whole under full values, and keeps the table headings whole', async () => {
    const page = await demoPage();
    expect(page).toContain('<code class="hash">Event: 0026996601054621696-0000000007</code>');
    expect(STYLE).toMatch(/th \{[^}]*white-space: nowrap/);
  });

  it('sizes the tile row to its tiles, so no tile sits alone on a row', async () => {
    for (const page of [await demoPage(), recoverPage([deposit()])]) {
      const tiles = page.match(/<div class="total /g)?.length ?? 0;
      expect(page).toContain(
        `<section class="totals" style="--n:${String(tiles)};--half:${String(Math.ceil(tiles / 2))}">`,
      );
    }
    expect(STYLE).toContain('repeat(var(--half), 1fr)');
    expect(STYLE).toContain('.decision {\n  margin-top: auto');
  });

  it('names the deployment on each card and paid row only when the deposits span two', async () => {
    const record = JSON.parse(readFileSync(deployments, 'utf8')) as {
      treasury: { id: string };
      history: { treasury: { id: string } }[];
    };
    const older = record.history.at(-1)?.treasury.id ?? '';
    const strays = readFileSync(`${fixtures}/strays.json`, 'utf8');
    const first = (JSON.parse(strays) as { destination: string }[]).at(-1)?.destination ?? '';
    const page = await demoPage((path) =>
      path.endsWith('strays.json') ? strays.replace(first, record.treasury.id) : readFileSync(path, 'utf8'),
    );
    expect(
      cards(page).filter((c) => c.includes(`Older deployment, treasury ${older.slice(0, 6)}...${older.slice(-6)}`)),
    ).not.toHaveLength(0);
    expect(
      cards(page).filter((c) =>
        c.includes(`Current deployment, treasury ${record.treasury.id.slice(0, 6)}...${record.treasury.id.slice(-6)}`),
      ),
    ).not.toHaveLength(0);
    expect(page).toContain('<th>Deployment</th>');
    for (const single of [await demoPage(), recoverPage([deposit()])])
      expect(single).not.toContain('deployment, treasury');
  });

  it('writes amounts at two decimals unless more are needed', () => {
    expect([0n, 1_0000000n, 1_5000000n, 1_2345678n, 100n].map(formatUsdc)).toEqual([
      '0.00',
      '1.00',
      '1.50',
      '1.2345678',
      '0.00001',
    ]);
  });

  it('marks a needs-review card, with ranked owners, and says nothing is approved', () => {
    const page = recoverPage([deposit({ sender: evmSender, memo: { type: 'text', value: 'zzz' } })]);
    const [card = ''] = cards(page);
    expect(card).toContain('class="stray review suggested"');
    expect(card).toContain('Needs review');
    expect(card).toContain('<b>Alice Ltd</b> (id 258) <span class="badge">Possible match</span>');
    expect(card).not.toContain('score 50');
    expect(card).toContain('Suggested decision:');
    expect(card).toContain('Not approved yet.');
    expect(card).not.toMatch(/signed by|Signature/i);
  });

  it('marks a held card and never credits it', () => {
    const page = recoverPage([deposit({ amount: 5n })]);
    const [card = ''] = cards(page);
    expect(card).toContain('class="stray hold suggested"');
    expect(card).toContain('hold, not credited');
    expect(card).not.toContain('credit customer');
  });

  it('links only deposits that have a chain record, and shows one approval by the demo key', async () => {
    const page = await demoPage();
    const records = parseArrivals(readFileSync(`${fixtures}/arrivals.json`, 'utf8'));
    for (const a of records) {
      expect(page).toContain(`href="https://sepolia.etherscan.io/tx/${a.burnTx}"`);
      expect(page).toContain(`href="https://stellar.expert/explorer/testnet/tx/${a.receiveTx}"`);
    }
    const handWritten = cards(page).filter((c) => c.includes('Hand-written deposit'));
    expect(handWritten).toHaveLength(4);
    for (const c of handWritten) expect(c).not.toContain('href=');
    expect(page).not.toContain('does not match');
    expect(page.match(/Approved by Demo approver \(demo key, testnet only\)/g)).toHaveLength(1);
    expect(page.match(/Not approved yet\./g)).toHaveLength(cards(page).length - 7);
    expect(page).not.toMatch(/<script|src=|https?:\/\/[^"]*\.(css|js)/);
  });

  it('prints no waiting line once a deposit is settled, and says when approvals could not be read', () => {
    const decisions = [
      { approver: { kind: 'pq' as const, id: 'ab' }, choice: { kind: 'credit' as const, customerId: '7' }, ledger: 1 },
    ];
    const settled = { kind: 'refund' as const, txHash: 'f'.repeat(64) };
    const chain = { network: 'testnet' as const, ledger: 1, eventId: 'e' };
    const render = (extra: object) => {
      const items = deskItems({
        deposits: [deposit({ chain, ...extra })],
        records: [],
        customers: [alice],
        treasury,
      });
      const [item] = items.flatMap((i) => (i.status === 'stray' ? [i] : []));
      if (!item) throw new Error('no stray');
      return `${strayLines(item).join('\n')}\n${deskBody(items, treasury, [])}`;
    };
    expect(render({ decisions })).toContain('Waiting for a second approver.');
    expect(render({ decisions, chain: { ...chain, settled } })).not.toContain('Waiting for a second approver.');
    const unread = render({ approvalsUnread: true });
    expect(unread).toContain('Approvals could not be read.');
    expect(unread).not.toContain('Not approved yet.');
  });

  it('writes the approval state as its own sentence with a capital letter', async () => {
    const page = await demoPage();
    const strays = cards(page);
    expect(strays.filter((c) => c.includes('Signature valid.'))).toHaveLength(1);
    for (const c of strays) {
      expect(/<p class="decision">([^<]*)<\/p>/.exec(c)?.[1]).not.toMatch(/[^.]\.\.(?!\.)|\. signature/);
      expect(c).toMatch(
        /<p[^>]*>(Approved by [^<]*\. Signature valid\.|Not approved yet\.|Waiting for a second approver\.<br>[^<]*|(?:Refunded on chain by the treasury\.|Credited to customer \d+ on chain by the treasury\.|Paid out on chain by an approver, since no arrival record held it\.)(?: Approved by [^<]*\.)?)<\/p>/,
      );
    }
    expect(page).not.toContain('signature valid');
    expect(page).not.toContain('not approved yet');
  });

  it('shows the on-chain refund, credit release and payout as done cards with their settle links', async () => {
    const page = await demoPage();
    const done = cards(page).filter((c) => c.includes(' done"'));
    expect(
      done.filter(
        (c) =>
          c.includes('<span class="badge ok">Settled: credited</span>') &&
          c.includes(
            'https://stellar.expert/explorer/testnet/tx/07b5805c64c0de46b7eadd7e44e82bd48b797f60479774d07a63d642a74ae9ea',
          ) &&
          c.includes('Credited to customer 43 on chain by the treasury.'),
      ),
    ).toHaveLength(1);
    expect(
      done.filter(
        (c) =>
          c.includes('<span class="badge">Settled: paid out</span>') &&
          c.includes(
            'https://stellar.expert/explorer/testnet/tx/a860ba088459eb2dddea673d5a7455a58b1d8554773831973e10382647a85401',
          ),
      ),
    ).toHaveLength(1);
    expect(
      done.filter(
        (c) =>
          c.includes('<span class="badge info">Settled: refunded</span>') &&
          c.includes(
            'https://stellar.expert/explorer/testnet/tx/38b3326095f44207eb6d29832b945bba24b8cb38e982a078d0a55c7bf2f1c171',
          ),
      ),
    ).toHaveLength(1);
  });

  it('shows an approval by a key that is not on the approvers list as invalid, never as approved', () => {
    const customers = parseCustomers(readFileSync(customersPath, 'utf8'));
    const deposits = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const approvals = demoApprovals(
      deskItems({ deposits, records: [], ...customers }),
      customers.customers,
      Keypair.random(),
      new Date('2026-12-15T12:00:00Z'),
    );
    const page = renderPage(
      deskItems({ deposits, records: [], ...customers, approvals, approvers: [] }),
      customers.treasury,
      [],
    );
    expect(page).toContain(
      '<span class="bad">Signed by a key not on the approvers list.</span> Not approved. Signed by unknown signer',
    );
    expect(page).not.toContain('Signature valid.');
    expect(page).not.toMatch(/Approved by/);
  });

  it('does not suggest a refund to an invalid sender', () => {
    const page = recoverPage([deposit({ sender: '<b>notanaddress', memo: null })]);
    const [card = ''] = cards(page);
    expect(card).not.toContain('refund to');
    expect(card).toContain('needs review');
    expect(card).not.toContain('<b>notanaddress');
  });

  it('calls a recover deposit with no chain record hand-written', () => {
    const card = cards(recoverPage([deposit({ amount: 5n })]))[0] ?? '';
    expect(card).toContain('Hand-written deposit, no chain record.');
  });

  it('shows the explorer link, ledger, event and CCTP nonce of a scanned deposit, never hand-written', () => {
    const chain = {
      network: 'testnet',
      ledger: 1234,
      eventId: '0005301-0000000002',
      cctp: { sourceDomain: 6, nonce: 'n0nce', sender: evmSender },
    };
    const hash = 'ab'.repeat(32);
    const card = cards(recoverPage([deposit({ txHash: hash, amount: 5n, chain } as never)]))[0] ?? '';
    expect(card).toContain(`href="https://stellar.expert/explorer/testnet/tx/${hash}"`);
    for (const value of ['1234', '0005301-0000000002', 'n0nce']) expect(card).toContain(value);
    expect(card).not.toContain('Hand-written');
  });

  it('calls the counter of a booked Stellar payment a booking number, not a CCTP nonce', () => {
    const chain = {
      network: 'testnet',
      ledger: 1234,
      eventId: '0005301-0000000002',
      cctp: { sourceDomain: 27, nonce: 'b00k1ng', sender: evmSender },
    };
    const card = cards(recoverPage([deposit({ amount: 5n, chain } as never)]))[0] ?? '';
    expect(card).toContain('Booking number');
    expect(card).not.toContain('CCTP nonce');
  });

  it('puts the reason and owners before the links, keeps ledger values under full values and aligns cards to the start', async () => {
    const page = await demoPage();
    const card = cards(page).find((c) => c.includes('Ledger:')) ?? '';
    expect(card.indexOf('Likely owners')).toBeLessThan(card.indexOf('<ul><li>'));
    expect(card.indexOf('class="lead"')).toBeLessThan(card.indexOf('<ul><li>'));
    expect(card).not.toContain('Reason: ');
    expect(card.indexOf('Ledger:')).toBeGreaterThan(card.indexOf('<details class="full">'));
    expect(card).not.toMatch(/<li>(Ledger|Event|CCTP nonce)/);
    expect(STYLE).toMatch(/\.cards \{[^}]*align-items: start/);
  });

  it('puts the tiles and cards before any explanation, and keeps hashes whole', async () => {
    const page = await demoPage();
    const tiles = page.indexOf('class="totals"');
    expect(tiles).toBeGreaterThan(0);
    expect(tiles).toBeLessThan(page.indexOf('<article'));
    expect(page.indexOf('The desk only suggests')).toBeGreaterThan(page.indexOf('Paid arrivals'));
    const burn = /title="(0x[0-9a-f]{64})"/.exec(page)?.[1] ?? '';
    expect(burn).not.toBe('');
    expect(page).toContain(`<span class="hash" title="${burn}">${burn.slice(0, 10)}...${burn.slice(-6)}</span>`);
    expect(page).toContain(`<code class="hash">Sent from Ethereum Sepolia: ${burn}</code>`);
    expect(STYLE).toMatch(/\.hash \{[^}]*white-space: nowrap/);
  });

  it('lists the open strays before the done ones, and both before the paid arrivals', async () => {
    const page = await demoPage();
    const done = cards(page).map((c) => c.includes(' done"'));
    expect(done).toContain(true);
    expect(done).toContain(false);
    expect(done.lastIndexOf(false)).toBeLessThan(done.indexOf(true));
    expect(page.lastIndexOf('</article>')).toBeLessThan(page.indexOf('<h2>Paid arrivals</h2>'));
  });

  it('shows a wrong asset on its card and keeps it out of the USDC totals', () => {
    const page = recoverPage([
      deposit({ asset: 'EVIL:<i>x</i>', amount: 90000000n, memo: { type: 'id', value: '258' } }),
    ]);
    const [card = ''] = cards(page);
    expect(card).toContain('EVIL:&lt;i&gt;x&lt;/i&gt;');
    expect(card).not.toContain('9.00 USDC');
    expect(page).toContain('<span>Held</span><b>1</b><span class="muted" title="0.00 USDC">0.00 USDC</span>');
  });

  it('exits 2 without the customers file', () => {
    expect(runRecover(['--html', 'out.html', 'd'], () => '', vi.fn()).code).toBe(2);
  });

  it('gives the same desk as a fragment, so a live page can show it without the document around it', () => {
    const items = deskItems({ deposits: [deposit({})], records: [], customers: [alice], treasury });
    const body = deskBody(items, treasury, ['A note.']);
    expect(body).toContain('<h2>Unmatched deposits</h2>');
    expect(body).not.toContain('<html');
    expect(body).not.toContain('<h1>');
    expect(renderPage(items, treasury, ['A note.'])).toContain(`${DESK_TITLE}\n${body}`);
  });
});
