import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk/base';
import { mountMemos } from './memos.ts';
import { DEMO_ACCOUNT, EXAMPLES } from './memos-model.ts';
import { FakeElement as BaseElement, elementsById } from './testing.ts';
import { fakeWorld, HASH, record, SENDER as DEPOSITOR, address, type Sent } from '../memos/send-back.fake.ts';

const SENDER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));

class FakeElement extends BaseElement {
  focused = '';
  tagName = 'BUTTON';
  parentElement = null;
  attributes: Record<string, string> = {};
  controls: FakeElement[] = [];
  redrawn: FakeElement[] = [];
  readonly written: string[] = [];
  readonly drawn: string[] = [];
  override get innerHTML(): string {
    return super.innerHTML;
  }
  override set innerHTML(html: string) {
    super.innerHTML = html;
    this.drawn.push(html);
    this.controls = this.redrawn;
  }
  override get textContent(): string {
    return super.textContent;
  }
  override set textContent(text: string) {
    super.textContent = text;
    this.written.push(text);
  }
  before = (): void => undefined;
  after = (): void => undefined;
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  focus(): void {
    this.focused = 'itself';
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  scrollIntoView = (): void => undefined;
  matches(selector: string): boolean {
    return Object.entries(this.attributes).some(([name, value]) =>
      [`[${name}]`, `[${name}="${value}"]`].includes(selector),
    );
  }
  contains(element: FakeElement): boolean {
    return this.controls.includes(element);
  }
  override querySelectorAll = (selector: string): FakeElement[] => (selector.startsWith('a, ') ? this.controls : []);
  holdsFocusable(selector: string): void {
    this.holds(selector, new FakeElement()).focus = () => {
      this.focused = selector;
    };
  }
  readonly listeners = new Map<string, (event: unknown) => void>();
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, listener);
  }
  closest(selector: string): FakeElement | null {
    const parts: Partial<Record<string, string>> = {
      '[data-memo-example]': 'memoExample',
      '[data-memo-check]': 'memoCheck',
      '[data-memo-row]': 'memoRow',
      '[data-memo-back]': 'memoBack',
    };
    const part = parts[selector] ?? 'memoRetry';
    return part in this.dataset ? this : null;
  }
}

beforeEach(() => {
  Object.assign(viewport, { phone: false, state: null, backs: 0 });
  vi.useFakeTimers();
});

const viewport = { phone: false, state: null as unknown, backs: 0 };

const released = new Map<string, () => void>();

function mount() {
  const byId = elementsById(() => new FakeElement());
  byId('memo-body').holdsFocusable(`[data-memo-check="${TOKEN}"]`);
  vi.stubGlobal('matchMedia', () => ({ matches: viewport.phone, addEventListener: () => undefined }));
  const answer = { status: 200, sender: 200, asked: 0, records: [] as object[] };
  vi.stubGlobal('history', {
    get state() {
      return viewport.state;
    },
    pushState: (state: unknown) => (viewport.state = state),
    replaceState: (state: unknown) => (viewport.state = state),
    back: () => (viewport.backs += 1),
  });
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('HTMLInputElement', FakeElement);
  vi.stubGlobal('addEventListener', (type: string, listener: () => void) => released.set(type, listener));
  const page: { activeElement?: FakeElement; getElementById: typeof byId } = { getElementById: byId };
  vi.stubGlobal('document', page);
  vi.stubGlobal('fetch', (url: string) => {
    answer.asked += 1;
    const asked = url.includes(SENDER) ? { records: [], status: answer.sender } : answer;
    return Promise.resolve(Response.json({ _embedded: { records: asked.records } }, { status: asked.status }));
  });
  const host = new FakeElement();
  host.holdsFocusable('#memo-form [type="submit"]');
  const banner = vi.fn();
  mountMemos(host as unknown as HTMLElement, banner);
  const click = (part: string, value = ''): void => {
    const target = new FakeElement();
    target.dataset[part] = value;
    host.listeners.get('click')?.({ target });
  };
  const submit = (account?: string): void => {
    if (account !== undefined) byId('memo-account').value = account;
    host.listeners.get('submit')?.({ preventDefault: () => undefined });
  };
  const shows = async (part: string): Promise<void> => {
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      expect(byId('memo-status').textContent + byId('memo-body').innerHTML).toContain(part);
    });
  };
  return { byId, host, page, answer, banner, click, submit, shows };
}

const unmemoed = (): object => ({
  paging_token: '1',
  type: 'payment',
  transaction_successful: true,
  created_at: new Date().toISOString(),
  transaction_hash: 'hash',
  from: SENDER,
  to: EXAMPLES[0][1],
  amount: '5.0000000',
  asset_type: 'native',
  transaction: { memo_type: 'none' },
});

const button = (attributes: Record<string, string> = {}): FakeElement =>
  Object.assign(new FakeElement(), { attributes });

const POOLED = EXAMPLES[0][1];
const TOKEN = String(20n << 32n);

async function withDeposit(directory = { status: 404, body: {} as object }, earlier: Sent[] = []) {
  vi.setSystemTime('2026-12-22T15:00:00Z');
  const page = mount();
  await page.shows('Done. 0 deposits read');
  const fake = fakeWorld({
    directory,
    sent: [{ tx: HASH, to: POOLED }, ...earlier],
    accounts: { [DEPOSITOR]: record() },
  });
  vi.stubGlobal('fetch', async (url: string) => {
    const response = await fake.io.fetch(url, { method: 'GET', headers: {} });
    return Response.json(await response.json(), { status: response.status });
  });
  // The background check stops on this, so each test starts with the row not checked.
  fake.world.failing = { part: '/transactions/', status: 429 };
  page.submit(POOLED);
  await page.shows(`Done. ${String(1 + earlier.length)} deposit`);
  await vi.advanceTimersByTimeAsync(10_000);
  fake.world.failing = undefined;
  page.click('memoRow', TOKEN);
  await page.shows('Check before refunding');
  return { ...page, fake };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('checking a refund on the page', () => {
  it('shows the four fields on mainnet and builds nothing', async () => {
    const { byId, click, shows } = await withDeposit();
    click('memoCheck', TOKEN);
    await shows('No sign against a refund');
    const body = byId('memo-body').innerHTML;
    for (const label of ['pay to', 'asset', 'amount', 'return memo'])
      expect(body).toContain(`aria-label="Copy ${label}"`);
    expect(body).not.toContain('Copy unsigned transaction');
    expect(body).not.toContain('AAAA');
  });

  it('suggests no customer where every order gets a new memo', async () => {
    const orders = Array.from({ length: 30 }, (_, i) => ({
      from: address(10 + i),
      to: POOLED,
      memo: `order${String(i)}`,
      day: 19,
    }));
    const { byId, click, shows } = await withDeposit(undefined, [...orders, { to: POOLED, memo: 'old', day: 18 }]);
    expect(byId('memo-body').innerHTML).toContain('No owner named');
    click('memoCheck', TOKEN);
    await shows('No sign against a refund');
    expect(byId('memo-body').innerHTML).not.toContain('Crediting');
  });

  it('announces the check and then its answer', async () => {
    const { byId, click, shows } = await withDeposit();
    const said = byId('memo-said');
    const before = said.written.length;
    click('memoCheck', TOKEN);
    await shows('No sign against a refund');
    expect(said.written.slice(before)).toEqual([
      'Checking the sender and earlier payments. Nothing is sent.',
      'No sign against a refund',
    ]);
  });

  it('puts the focus back on the row button when it was on the pressed button', async () => {
    const { byId, page, click, shows } = await withDeposit();
    page.activeElement = button({ 'data-memo-check': TOKEN });
    click('memoCheck', TOKEN);
    await shows('No sign against a refund');
    expect(byId('memo-body').focused).toBe(`[data-memo-check="${TOKEN}"]`);
  });

  it('brings the answer into view when the check starts and when it ends', async () => {
    const { byId, click, shows } = await withDeposit();
    const box = new FakeElement();
    const scroll = vi.fn();
    box.scrollIntoView = scroll;
    byId('memo-body').holds('.memo-result', box);
    click('memoCheck', TOKEN);
    await shows('No sign against a refund');
    expect(scroll.mock.calls).toEqual([[{ block: 'nearest' }], [{ block: 'nearest' }]]);
  });

  it('leaves the focus of somebody typing elsewhere', async () => {
    const { byId, page, click, shows } = await withDeposit();
    page.activeElement = button({ id: 'memo-account' });
    click('memoCheck', TOKEN);
    await shows('No sign against a refund');
    expect(byId('memo-body').focused).toBe('');
  });

  it('escapes the name StellarExpert gives and offers the question', async () => {
    const { byId, click, shows } = await withDeposit({ status: 200, body: { name: '<img src=x>' } });
    click('memoCheck', TOKEN);
    await shows('Do not refund yet');
    const body = byId('memo-body').innerHTML;
    expect(body).toContain('&lt;img src=x&gt;');
    expect(body).not.toContain('<img');
    expect(body).toContain('Copy question');
  });

  it('drops the answer when another account is opened', async () => {
    const { byId, click, submit, shows } = await withDeposit();
    click('memoCheck', TOKEN);
    submit(address(40));
    await shows('Done. 0 deposits read');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(byId('memo-body').innerHTML).not.toContain('No sign against a refund');
  });

  it('turns the banner to testnet for the demo and asks no mainnet server', async () => {
    const { banner, click, fake } = await withDeposit();
    const before = fake.urls.length;
    click('memoExample', DEMO_ACCOUNT);
    await vi.advanceTimersByTimeAsync(5000);
    expect(banner).toHaveBeenLastCalledWith(true);
    expect(fake.urls.slice(before).filter((url) => url.startsWith('https://horizon.stellar.org'))).toEqual([]);
  });
});

describe('checking the newest rows unasked', () => {
  const sent = (count: number): Sent[] =>
    Array.from({ length: count }, (_, i) => ({ tx: String(10 + i).repeat(32), from: address(50 + i), to: POOLED }));

  async function opened(count: number, failing?: { part: string; status: number }) {
    vi.setSystemTime('2026-12-22T15:00:00Z');
    const page = mount();
    await page.shows('Done. 0 deposits read');
    const fake = fakeWorld({
      sent: sent(count),
      accounts: Object.fromEntries(sent(count).map(({ from = '' }) => [from, record()])),
      failing,
    });
    vi.stubGlobal('fetch', async (url: string) => {
      const response = await fake.io.fetch(url, { method: 'GET', headers: {} });
      return Response.json(await response.json(), { status: response.status });
    });
    page.submit(POOLED);
    await page.shows(`Done. ${String(count)} deposit`);
    await vi.advanceTimersByTimeAsync(60_000);
    const checked = (): string[] => fake.urls.flatMap((url) => /\/transactions\/(\w{2})/.exec(url)?.[1] ?? []);
    return { ...page, fake, checked };
  }

  it('checks the eight newest, newest first, and says so once', async () => {
    const { byId, checked } = await opened(9);
    expect(checked()).toEqual(['18', '17', '16', '15', '14', '13', '12', '11']);
    expect(byId('memo-strip').innerHTML).toContain('0 of 8 <small>not clear to refund</small>');
    expect(byId('memo-strip').innerHTML).toContain('8 newest checked.');
    const said = byId('memo-said').written;
    expect(said.filter((line) => line.startsWith('Refund check'))).toEqual([
      'Refund check done. 0 of 8 not clear to refund.',
    ]);
    expect(said).not.toContain('No sign against a refund');
  });

  const firstToken = (html: string): string => /data-memo-row="(\d+)"/.exec(html)?.[1] ?? '';

  it('shows a checked row at once and reads it anew on a press', async () => {
    const { byId, click, checked } = await opened(1);
    const token = firstToken(byId('memo-body').innerHTML);
    click('memoRow', token);
    expect(byId('memo-body').innerHTML).toContain('<h3>No sign against a refund</h3>');
    expect(byId('memo-body').innerHTML).toContain('Checked 15:00 UTC');
    expect(byId('memo-body').innerHTML).toContain('>Check again</button>');
    expect(byId('memo-body').innerHTML).toContain('aria-label="Check again before refunding ');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    click('memoCheck', token);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(checked()).toEqual(['10', '10']);
    expect(byId('memo-body').innerHTML).toContain('Checked 15:06 UTC');
  });

  it.each([
    ['keeps an automatic verdict under 10 minutes old', 5, 1],
    ['reads an automatic verdict again after 10 minutes', 11, 2],
  ])('%s when the account is opened again', async (_name, minutes, reads) => {
    const { click, shows, checked } = await opened(1);
    await vi.advanceTimersByTimeAsync(minutes * 60_000);
    click('memoExample', POOLED);
    await shows('Done. 1 deposit');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(checked()).toHaveLength(reads);
  });

  it('does not say the check is done when a rate limit cuts it short', async () => {
    const { byId, checked } = await opened(3, { part: `/transactions/${'11'.repeat(32)}`, status: 429 });
    expect(new Set(checked())).toEqual(new Set(['12', '11']));
    expect(byId('memo-strip').innerHTML).toContain('1 newest checked.');
    expect(byId('memo-said').written.filter((line) => line.startsWith('Refund check'))).toEqual([]);
  });

  it('stops on a rate limit and keeps the buttons without an error', async () => {
    const { byId, checked } = await opened(3, { part: '/transactions/', status: 429 });
    expect(new Set(checked())).toEqual(new Set(['12']));
    expect(byId('memo-strip').innerHTML).toContain('Not checked');
    expect(byId('memo-body').innerHTML).not.toContain('gave no answer');
  });

  it('stops when another account is opened', async () => {
    const { byId, submit, shows } = await opened(0);
    const fake = fakeWorld({ sent: sent(3), accounts: {} });
    vi.stubGlobal('fetch', async (url: string) => {
      const response = await fake.io.fetch(url, { method: 'GET', headers: {} });
      return Response.json(await response.json(), { status: response.status });
    });
    submit(POOLED);
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(100);
      expect(fake.urls.some((url) => url.includes('/transactions/'))).toBe(true);
    });
    submit(address(40));
    await shows('Done. 0 deposits read');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.urls.filter((url) => url.includes('/transactions/'))).toHaveLength(1);
    expect(byId('memo-strip').innerHTML).not.toContain('not clear to refund');
  });
});

describe('what is open after a press', () => {
  it('keeps the past case on first load and opens the first row of another account', async () => {
    const { byId, answer, click, shows } = mount();
    await shows('Done. 0 deposits read');
    expect(byId('memo-body').innerHTML).toContain('data-memo-row="case" aria-current="true"');
    answer.records = [{ ...unmemoed(), to: EXAMPLES[1][1] }];
    click('memoExample', EXAMPLES[1][1]);
    await shows('Done. 1 deposit read');
    expect(byId('memo-body').innerHTML).toContain('data-memo-row="1" aria-current="true"');
    expect(byId('memo-body').innerHTML.indexOf('data-memo-row="case"')).toBeLessThan(
      byId('memo-body').innerHTML.indexOf('data-memo-row="1"'),
    );
  });

  it('selects nothing for another account with no rows of its own', async () => {
    const { byId, click, shows } = mount();
    await shows('Done. 0 deposits read');
    click('memoExample', EXAMPLES[1][1]);
    await shows('Done. 0 deposits read');
    await vi.advanceTimersByTimeAsync(5000);
    expect(byId('memo-body').innerHTML).toContain('data-memo-row="case"');
    expect(byId('memo-body').innerHTML).not.toContain('aria-current');
    expect(byId('memo-body').innerHTML).toContain('Choose a deposit to see it here.');
    click('memoRow', 'case');
    expect(byId('memo-body').innerHTML).toContain('data-memo-row="case" aria-current="true"');
    expect(byId('memo-body').innerHTML).not.toContain('Choose a deposit');
  });

  it('marks the address field and says what is wrong beside it', async () => {
    const { byId, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    submit('hello');
    await vi.advanceTimersByTimeAsync(5000);
    expect(byId('memo-account').getAttribute('aria-invalid')).toBe('true');
    expect(byId('memo-bad').innerHTML).toContain('An account address starts with G.');
    expect(byId('memo-body').innerHTML).not.toContain('aria-current');
    submit(POOLED);
    await shows('Done. 0 deposits read');
    expect(byId('memo-account').getAttribute('aria-invalid')).toBe('false');
    expect(byId('memo-bad').innerHTML).toBe('');
  });
});

describe('the look of the page', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');

  it('gives a figure’s caption its own line on a phone', () => {
    expect(css).toContain('#memo-strip .kpi-v small {\n    display: block;');
  });

  it('centres each copy button of the refund fields on its row', () => {
    expect(css).toContain('.memo-result .kv {\n  align-self: stretch;\n  align-items: center;');
    expect(css).toContain('.memo-result .addr {\n  align-items: center;');
  });
});

describe('drawing the page again', () => {
  it.each<[string, Record<string, string>]>([
    ['a Retry button', { 'data-memo-retry': '' }],
    ['a Check before refunding button', { 'data-memo-check': TOKEN }],
  ])('keeps the focus on %s through a redraw', async (_name, attributes) => {
    const { byId, page, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    const [old, other, next] = [button(attributes), button(), button(attributes)];
    const body = byId('memo-body');
    body.controls = [old];
    body.redrawn = [other, next];
    page.activeElement = old;
    submit();
    expect([other.focused, next.focused]).toEqual(['', 'itself']);
  });

  it('moves the focus to Check account when Retry is pressed by keyboard', async () => {
    const { host, page, click, shows } = mount();
    await shows('Done. 0 deposits read');
    page.activeElement = button({ 'data-memo-retry': '' });
    click('memoRetry');
    expect(host.focused).toBe('#memo-form [type="submit"]');
  });

  it('writes the same skeleton once in a read', async () => {
    const { byId, answer, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    answer.records = [{ ...unmemoed(), transaction: { memo_type: 'text', memo: '1' } }];
    const body = byId('memo-body');
    const before = body.drawn.length;
    submit();
    await shows('Done. 1 deposit read');
    expect(body.drawn.slice(before).filter((html) => html.includes('rows-skel'))).toHaveLength(1);
  });

  it('announces the start and the end of a read, not its counter', async () => {
    const { byId, answer, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    answer.records = [unmemoed()];
    const said = byId('memo-said');
    const before = said.written.length;
    submit();
    await shows('Done. 1 deposit read');
    expect(byId('memo-status').written).toContain('Checking deposit 1 of 1.');
    expect(said.written.slice(before)).toEqual([
      'Reading the last 7 days.',
      expect.stringContaining('Done. 1 deposit read'),
    ]);
  });
});

describe('picking a deposit', () => {
  const found = () => {
    const [row, other, back, split] = [button(), button(), button(), button()];
    const scrolled: string[] = [];
    split.scrollIntoView = () => void scrolled.push('split');
    row.scrollIntoView = () => void scrolled.push('row');
    row.dataset['memoRow'] = 'case';
    other.dataset['memoRow'] = TOKEN;
    return { row, other, back, split, scrolled };
  };
  const withRows = async () => {
    const page = mount();
    await page.shows('Done. 0 deposits read');
    const parts = found();
    const body = page.byId('memo-body');
    body.holds('[data-memo-row="case"]', parts.row);
    body.holds('.det:not([hidden]) [data-memo-back]', parts.back);
    body.holds('.memo-split', parts.split);
    body.querySelectorAll = (selector) => (selector === '[data-memo-row]' ? [parts.row, parts.other] : []);
    const press = (key: string, target: FakeElement): void => {
      page.host.listeners.get('keydown')?.({ key, target, preventDefault: () => undefined });
    };
    return { ...page, ...parts, body, press };
  };

  it('opens the detail at its top on a phone, and Back returns to the row', async () => {
    viewport.phone = true;
    const { body, row, back, scrolled, click } = await withRows();
    click('memoRow', 'case');
    expect(body.innerHTML).toContain('data-m="detail"');
    expect([back.focused, scrolled]).toEqual(['itself', ['split']]);
    click('memoBack');
    expect(body.innerHTML).toContain('data-m="list"');
    expect([row.focused, scrolled]).toEqual(['itself', ['split', 'row']]);
  });

  it('moves between rows with the arrow keys, and selects on a wide screen', async () => {
    const { body, row, other, back, press } = await withRows();
    press('ArrowDown', row);
    expect([other.focused, back.focused]).toEqual(['itself', '']);
    expect(body.innerHTML).toContain('data-m="list"');
    press('ArrowUp', other);
    expect(row.focused).toBe('itself');
    expect(body.innerHTML).toContain('data-m="detail"');
  });

  it('returns to the list on the phone’s own Back', async () => {
    viewport.phone = true;
    const { body, row, click } = await withRows();
    click('memoRow', 'case');
    expect(viewport.state).toEqual({ memo: true });
    viewport.state = null;
    released.get('popstate')?.();
    expect(body.innerHTML).toContain('data-m="list"');
    expect(row.focused).toBe('itself');
  });

  it('goes back in history from its own Back button', async () => {
    viewport.phone = true;
    const { click } = await withRows();
    click('memoRow', 'case');
    click('memoBack');
    expect(viewport.backs).toBe(1);
  });

  it('keeps the arrow keys to the focus on a phone', async () => {
    viewport.phone = true;
    const { body, row, other, press } = await withRows();
    press('ArrowDown', row);
    expect(other.focused).toBe('itself');
    expect(body.innerHTML).toContain('data-m="list"');
  });

  it('draws a press at once and holds a read until the press is let go', async () => {
    const { body, click, submit } = await withRows();
    body.attributes = { ':active': '' };
    body.matches = () => true;
    click('memoRow', 'case');
    expect(body.innerHTML).toContain('data-m="detail"');
    const before = body.drawn.length;
    submit();
    expect(body.drawn.length).toBe(before);
    body.matches = () => false;
    released.get('pointerup')?.();
    await vi.advanceTimersByTimeAsync(1);
    expect(body.drawn.length).toBe(before + 1);
  });

  it('marks the chosen example', async () => {
    const page = mount();
    const chosen = button();
    chosen.dataset['memoExample'] = EXAMPLES[0][1];
    const other = button();
    other.dataset['memoExample'] = DEMO_ACCOUNT;
    page.host.querySelectorAll = () => [chosen, other];
    page.click('memoExample', EXAMPLES[0][1]);
    expect([chosen.attributes['aria-pressed'], other.attributes['aria-pressed']]).toEqual(['true', 'false']);
    await page.shows('Done. 0 deposits read');
  });
});

describe('checking an account again', () => {
  it('keeps the earlier result when the new read fails', async () => {
    const { byId, answer, click, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    answer.status = 429;
    submit();
    await shows("Stellar's server is busy.");
    click('memoExample', EXAMPLES[0][1]);
    expect(byId('memo-status').textContent).toContain('Done. 0 deposits read');
  });

  it('keeps a complete result, and says when it was read, when senders cannot be checked again', async () => {
    const { byId, answer, submit, shows } = mount();
    answer.records = [unmemoed()];
    submit();
    await shows('Done. 1 deposit read');
    answer.sender = 500;
    submit();
    await shows('Could not check every sender.');
    expect(byId('memo-body').innerHTML).not.toContain('role="alert"');
    expect(byId('memo-said').textContent).toBe(`Could not check every sender. ${byId('memo-status').textContent}`);
    expect(byId('memo-status').textContent).toMatch(/^Showing the result read at .+ UTC\.$/);
    expect(byId('memo-strip').innerHTML).toContain('No memo');
    expect(byId('memo-body').innerHTML).toContain('Unknown sender');
  });

  it('keeps a result with an unchecked sender when the next read fails', async () => {
    const { byId, answer, submit, shows } = mount();
    answer.records = [unmemoed()];
    answer.sender = 500;
    submit();
    await shows('Done. 1 deposit read');
    answer.status = 429;
    submit();
    await shows("Stellar's server is busy.");
    expect(byId('memo-status').textContent).toContain('Showing the result read at');
    expect(byId('memo-body').innerHTML).not.toContain('role="alert"');
    expect(byId('memo-said').textContent).toBe(`Stellar's server is busy. ${byId('memo-status').textContent}`);
    expect(byId('memo-body').innerHTML).toContain('Not checked');
  });

  it('reads again, not from memory, when the sender of an odd memo was not reached', async () => {
    const { answer, click, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
    const records = Array.from({ length: 501 }, (_, i) => ({
      ...unmemoed(),
      paging_token: String(i + 1),
      transaction_hash: `hash${String(i)}`,
      from: SENDER,
      to: account,
      transaction: { memo_type: 'text', memo: i === 500 ? '1000001' : '100000' },
    }));
    vi.stubGlobal('fetch', (url: string) => {
      answer.asked += 1;
      const found = url.includes('cursor=') ? [] : records;
      const status = url.includes(SENDER) ? 500 : 200;
      return Promise.resolve(Response.json({ _embedded: { records: found } }, { status }));
    });
    submit(account);
    await shows('Could not check every sender.');
    const before = answer.asked;
    click('memoExample', account);
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      expect(answer.asked).toBeGreaterThan(before);
    });
  });

  it('shows a typed account its earlier result beside the failure, and Retry asks Horizon again', async () => {
    const { byId, answer, click, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    submit(StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1)));
    await shows('Done. 0 deposits read');
    answer.status = 429;
    submit();
    await shows("Stellar's server is busy.");
    expect(byId('memo-body').innerHTML).toContain('No XLM or USDC deposits');
    answer.status = 200;
    const before = answer.asked;
    click('memoRetry');
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      expect(byId('memo-body').innerHTML).not.toContain("Stellar's server is busy.");
    });
    expect(answer.asked).toBeGreaterThan(before);
  });
});
