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
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  focus(): void {
    this.focused = 'itself';
  }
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
    };
    const part = parts[selector] ?? 'memoRetry';
    return part in this.dataset ? this : null;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

function mount() {
  const byId = elementsById(() => new FakeElement());
  byId('memo-body').holdsFocusable(`[data-memo-check="${TOKEN}"]`);
  const answer = { status: 200, sender: 200, asked: 0, records: [] as object[] };
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLInputElement', FakeElement);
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
  page.submit(POOLED);
  await page.shows('Check refund');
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
    submit(POOLED);
    await shows('Done. 1 deposit read');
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

describe('drawing the page again', () => {
  it.each<[string, Record<string, string>]>([
    ['a Retry button', { 'data-memo-retry': '' }],
    ['a Check refund button', { 'data-memo-check': TOKEN }],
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
    const { byId, answer, click, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
    const records = Array.from({ length: 501 }, (_, i) => ({
      ...unmemoed(),
      paging_token: String(i + 1),
      transaction_hash: `hash${String(i)}`,
      from: i === 500 ? SENDER : DEPOSITOR,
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
