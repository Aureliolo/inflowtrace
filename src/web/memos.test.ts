import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk/base';
import { mountMemos } from './memos.ts';
import { EXAMPLES } from './memos-model.ts';

class FakeElement {
  innerHTML = '';
  textContent = '';
  value = '';
  dataset: Record<string, string> = {};
  readonly listeners = new Map<string, (event: unknown) => void>();
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, listener);
  }
  closest(selector: string): FakeElement | null {
    const part = selector === '[data-memo-example]' ? 'memoExample' : 'memoRetry';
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
  const answer = { status: 200, asked: 0 };
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLInputElement', FakeElement);
  vi.stubGlobal('document', { getElementById: byId });
  vi.stubGlobal('fetch', () => {
    answer.asked += 1;
    return Promise.resolve(Response.json({ _embedded: { records: [] } }, { status: answer.status }));
  });
  const host = new FakeElement();
  mountMemos(host as unknown as HTMLElement);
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
  return { byId, answer, click, submit, shows };
}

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
