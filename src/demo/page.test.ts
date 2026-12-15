import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { fakeLive } from '../live/fake.ts';
import { runRecoverHtml } from '../recovery/html.ts';
import { alice, bob, deposit, evmSender, treasury } from '../recovery/fixtures.ts';
import { deskItems, parseArrivals } from './demo.ts';
import { Keypair } from '@stellar/stellar-sdk';
import { parseCustomers, parseDeposits } from '../recovery/load.ts';
import { escapeHtml, renderPage } from './page.ts';
import { runDemo } from './run.ts';

const fixtures = fileURLToPath(new URL('../../test/fixtures/demo', import.meta.url));
const json = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

function recoverPage(deposits: unknown[]): string {
  const files: Record<string, string> = { d: json(deposits), c: json({ treasury, customers: [alice, bob] }) };
  const write = vi.fn();
  const result = runRecoverHtml(['--html', 'out.html', 'd', 'c'], (path) => files[path] ?? '', write);
  expect(result.code).toBe(0);
  return write.mock.calls[0]?.[1] as string;
}

async function demoPage(): Promise<string> {
  const write = vi.fn();
  const result = await runDemo(['--html', 'out.html'], {
    read: (path) => readFileSync(path, 'utf8'),
    write,
    live: () => fakeLive(),
    fixtures,
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
  });
  expect(result.code).toBe(0);
  return write.mock.calls[0]?.[1] as string;
}

const cards = (page: string): string[] => page.split('<article').slice(1).map((c) => c.split('</article>')[0] ?? '');

describe('stray review page', () => {
  it('escapes a memo that holds a script tag', () => {
    const page = recoverPage([deposit({ memo: { type: 'text', value: '<script>alert(1)</script>"x"' } })]);
    expect(page).not.toContain('<script');
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&quot;x&quot;');
  });

  it('escapes every special character', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });

  it('counts paid, stray, held and needs-review deposits in the header', async () => {
    const page = await demoPage();
    const total = (name: string): string => new RegExp(`<span>${name}</span><b>(\\d+)</b>`).exec(page)?.[1] ?? '';
    expect(total('Paid')).toBe('1');
    expect(total('Stray')).toBe(String(cards(page).length));
    expect(total('Held')).toBe(String(cards(page).filter((c) => c.includes('class="card hold"')).length));
    expect(total('Needs review')).toBe(String(cards(page).filter((c) => c.includes('class="card review"')).length));
    expect(page).toContain('<span>Paid</span><b>1</b><span class="muted">1.0000000 USDC</span>');
  });

  it('marks a needs-review card, with ranked owners, and says an unsigned run is unsigned', () => {
    const page = recoverPage([deposit({ sender: evmSender, memo: { type: 'text', value: 'zzz' } })]);
    const [card = ''] = cards(page);
    expect(card).toContain('class="card review"');
    expect(card).toContain('Needs review');
    expect(card).toContain('Alice Ltd (id 258), score 50');
    expect(card).toContain('Not signed, no approver key.');
  });

  it('marks a held card and never credits it', () => {
    const page = recoverPage([deposit({ amount: 5n })]);
    const [card = ''] = cards(page);
    expect(card).toContain('class="card hold"');
    expect(card).toContain('hold, not credited');
    expect(card).not.toContain('credit customer');
  });

  it('links only deposits that have a chain record, and signs the demo decisions', async () => {
    const page = await demoPage();
    const records = parseArrivals(readFileSync(`${fixtures}/arrivals.json`, 'utf8'));
    for (const a of records) {
      expect(page).toContain(`href="https://sepolia.etherscan.io/tx/${a.burnTx}"`);
      expect(page).toContain(`href="https://stellar.expert/explorer/testnet/tx/${a.receiveTx}"`);
    }
    const handWritten = cards(page).filter((c) => c.includes('Hand-written deposit'));
    expect(handWritten).toHaveLength(5);
    for (const c of handWritten) expect(c).not.toContain('href=');
    expect(page).not.toContain('Signature INVALID');
    expect(page).not.toMatch(/<script|src=|https?:\/\/[^"]*\.(css|js)/);
  });

  it('writes the signature state as its own sentence', async () => {
    const page = await demoPage();
    const strays = cards(page);
    expect(strays.filter((c) => c.includes('Signature valid.'))).toHaveLength(strays.length);
    for (const c of strays) expect(/<p class="decision">([^<]*)<\/p>/.exec(c)?.[1]).not.toMatch(/[^.]\.\.(?!\.)|\. signature/);
    expect(page).not.toContain('signature valid');
  });

  it('shows an INVALID signature in the bad span', () => {
    const customers = parseCustomers(readFileSync(`${fixtures}/customers.json`, 'utf8'));
    const deposits = parseDeposits(readFileSync(`${fixtures}/strays.json`, 'utf8'));
    const items = deskItems({ deposits, records: [], ...customers, signer: Keypair.random(), approver: Keypair.random().publicKey(), now: new Date('2026-12-15T12:00:00Z') });
    const page = renderPage(items, customers.treasury, [], 'none');
    expect(page).toContain('<span class="bad">Signature INVALID.</span>');
    expect(page).not.toContain('Signature valid.');
  });

  it('does not suggest a refund to an invalid sender', () => {
    const page = recoverPage([deposit({ sender: '<b>notanaddress', memo: null })]);
    const [card = ''] = cards(page);
    expect(card).not.toContain('refund to');
    expect(card).toContain('needs review');
    expect(card).not.toContain('<b>notanaddress');
  });

  it('says a recover deposit has no chain record in this run, not that it is hand-written', () => {
    const card = cards(recoverPage([deposit({ amount: 5n })]))[0] ?? '';
    expect(card).toContain('No chain record in this run.');
    expect(card).not.toContain('Hand-written');
  });

  it('shows a wrong asset on its card and keeps it out of the USDC totals', () => {
    const page = recoverPage([deposit({ asset: 'EVIL:<i>x</i>', amount: 90000000n, memo: { type: 'id', value: '258' } })]);
    const [card = ''] = cards(page);
    expect(card).toContain('EVIL:&lt;i&gt;x&lt;/i&gt;');
    expect(card).not.toContain('9.0000000 USDC');
    expect(page).toContain('<span>Stray</span><b>1</b><span class="muted">0.0000000 USDC</span>');
    expect(page).toContain('<span>Held</span><b>1</b><span class="muted">0.0000000 USDC</span>');
  });

  it('exits 2 without an output path', () => {
    expect(runRecoverHtml(['d', 'c'], () => '', vi.fn()).code).toBe(2);
  });
});
