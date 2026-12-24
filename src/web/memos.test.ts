import { afterEach, describe, expect, it, vi } from 'vitest';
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
    return selector === '[data-memo-example]' && 'memoExample' in this.dataset ? this : null;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('checking an account again', () => {
  it('keeps the earlier result when the new read fails', async () => {
    const elements = new Map<string, FakeElement>();
    const byId = (id: string): FakeElement => {
      const found = elements.get(id) ?? new FakeElement();
      elements.set(id, found);
      return found;
    };
    let status = 200;
    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('HTMLInputElement', FakeElement);
    vi.stubGlobal('document', { getElementById: byId });
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ _embedded: { records: [] } }, { status })));
    const host = new FakeElement();
    mountMemos(host as unknown as HTMLElement);
    const shows = async (part: string): Promise<void> => {
      await vi.waitFor(
        () => {
          expect(byId('memo-status').textContent + byId('memo-body').innerHTML).toContain(part);
        },
        { timeout: 10_000 },
      );
    };
    await shows('Done. 0 deposits read');
    status = 429;
    host.listeners.get('submit')?.({ preventDefault: () => undefined });
    await shows('Horizon is busy.');
    const example = new FakeElement();
    example.dataset['memoExample'] = EXAMPLES[0][1];
    host.listeners.get('click')?.({ target: example });
    expect(byId('memo-status').textContent).toContain('Done. 0 deposits read');
  }, 20_000);
});
