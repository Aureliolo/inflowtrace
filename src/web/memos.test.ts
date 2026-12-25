import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk/base';
import { mountMemos } from './memos.ts';
import { DEMO_ACCOUNT, EXAMPLES } from './memos-model.ts';
import { fakeWorld, HASH, record, SENDER as DEPOSITOR } from '../memos/send-back.fake.ts';

const SENDER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));

class FakeElement {
  innerHTML = '';
  textContent = '';
  value = '';
  dataset: Record<string, string> = {};
  focused = '';
  querySelector(selector: string): { focus: () => void } {
    return {
      focus: () => {
        this.focused = selector;
      },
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount() {
  const elements = new Map<string, FakeElement>();
  const byId = (id: string): FakeElement => {
    const found = elements.get(id) ?? new FakeElement();
    elements.set(id, found);
    return found;
  };
  const answer = { status: 200, sender: 200, asked: 0, records: [] as object[] };
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLInputElement', FakeElement);
  vi.stubGlobal('document', { getElementById: byId });
  vi.stubGlobal('fetch', (url: string) => {
    answer.asked += 1;
    const asked = url.includes(SENDER) ? { records: [], status: answer.sender } : answer;
    return Promise.resolve(Response.json({ _embedded: { records: asked.records } }, { status: asked.status }));
  });
  const host = new FakeElement();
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
  return { byId, answer, banner, click, submit, shows };
}

const POOLED = EXAMPLES[0][1];
const TOKEN = String(20n << 32n);

async function withDeposit(directory = { status: 404, body: {} as object }) {
  vi.setSystemTime('2026-12-22T15:00:00Z');
  const page = mount();
  await page.shows('Done. 0 deposits read');
  const fake = fakeWorld({ directory, sent: [{ tx: HASH, to: POOLED }], accounts: { [DEPOSITOR]: record() } });
  vi.stubGlobal('fetch', async (url: string) => {
    const response = await fake.io.fetch(url, { method: 'GET', headers: {} });
    return Response.json(await response.json(), { status: response.status });
  });
  page.submit(POOLED);
  await page.shows('Check refund');
  return { ...page, fake };
}

describe('checking a refund on the page', () => {
  it('shows the four fields on mainnet and builds nothing', async () => {
    const { byId, click, shows } = await withDeposit();
    click('memoCheck', TOKEN);
    await shows('No sign against a refund');
    const body = byId('memo-body').innerHTML;
    expect(byId('memo-body').focused).toBe(`[data-memo-check="${TOKEN}"]`);
    for (const label of ['pay to', 'asset', 'amount', 'return memo'])
      expect(body).toContain(`aria-label="Copy ${label}"`);
    expect(body).not.toContain('Copy unsigned transaction');
    expect(body).not.toContain('AAAA');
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

describe('checking an account again', () => {
  it('keeps the earlier result when the new read fails', async () => {
    const { byId, answer, click, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    answer.status = 429;
    submit();
    await shows('Horizon is busy.');
    click('memoExample', EXAMPLES[0][1]);
    expect(byId('memo-status').textContent).toContain('Done. 0 deposits read');
  });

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

  it('keeps a complete result, and says when it was read, when senders cannot be checked again', async () => {
    const { byId, answer, submit, shows } = mount();
    answer.records = [unmemoed()];
    submit();
    await shows('Done. 1 deposit read');
    answer.sender = 500;
    submit();
    await shows('Could not check every sender.');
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
    await shows('Horizon is busy.');
    expect(byId('memo-status').textContent).toContain('Showing the result read at');
    expect(byId('memo-body').innerHTML).toContain('Not checked');
  });

  it('shows a typed account its earlier result beside the failure, and Retry asks Horizon again', async () => {
    const { byId, answer, click, submit, shows } = mount();
    await shows('Done. 0 deposits read');
    submit(StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1)));
    await shows('Done. 0 deposits read');
    answer.status = 429;
    submit();
    await shows('Horizon is busy.');
    expect(byId('memo-body').innerHTML).toContain('No XLM or USDC deposits');
    answer.status = 200;
    const before = answer.asked;
    click('memoRetry');
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      expect(byId('memo-body').innerHTML).not.toContain('Horizon is busy.');
    });
    expect(answer.asked).toBeGreaterThan(before);
  });
});
