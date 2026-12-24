import { afterEach, describe, expect, it, vi } from 'vitest';
import { LAPSED_HTML, SENT_HOLD_SECONDS } from './actions.ts';
import { keepDesk, savedDesk, type DeskView } from './desk-model.ts';
import type * as Model from './sandbox-model.ts';
import type * as Simulate from './simulate.ts';
import { sandboxConfig } from './sandbox-model.ts';
import { mountSandbox } from './sandbox.ts';
import { SANDBOX_TREASURY, stray, withSandboxTreasury } from './testing.ts';

const chain = vi.hoisted(() => ({ read: undefined as (() => unknown) | undefined }));

vi.mock('./sandbox-model.ts', async (original) => {
  const model = await original<typeof Model>();
  const openSandboxStrays: typeof model.openSandboxStrays = (...args) =>
    chain.read
      ? (Promise.resolve(chain.read()) as ReturnType<typeof model.openSandboxStrays>)
      : model.openSandboxStrays(...args);
  return { ...model, openSandboxStrays };
});
vi.mock('../scan/balance.ts', () => ({ readBalance: () => Promise.resolve(80_000_000n) }));
vi.mock('./simulate.ts', async (original) => ({
  ...(await original<typeof Simulate>()),
  trySettlement: () => new Promise(() => undefined),
}));

class FakeElement {
  innerHTML = '';
  textContent = '';
  value = '';
  hidden = false;
  disabled = false;
  dataset: Record<string, string> = {};
  listeners = new Map<string, (event: unknown) => void>();
  addEventListener(name: string, listener: (event: unknown) => void): void {
    this.listeners.set(name, listener);
  }
  insertAdjacentHTML(_where: string, html: string): void {
    this.innerHTML = html + this.innerHTML;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
  replaceChildren(): void {
    this.innerHTML = '';
  }
  closest(): this {
    return this;
  }
}

function mount(fetchFn: () => Promise<unknown>) {
  const config = withSandboxTreasury(SANDBOX_TREASURY);
  const sandbox = sandboxConfig(config);
  if (!sandbox) throw new Error('no sandbox');
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  };
  const view = {
    fromLedger: 1,
    latestLedger: 2,
    intro: [],
    deposits: [stray({ destination: SANDBOX_TREASURY }).deposit],
  } as unknown as DeskView;
  keepDesk(storage, sandbox, view, 1_797_336_000, 80_000_000n);
  const elements = new Map<string, FakeElement>();
  const byId = (id: string): FakeElement =>
    elements.get(id) ?? elements.set(id, new FakeElement()).get(id) ?? new FakeElement();
  for (const name of ['Element', 'HTMLElement', 'HTMLDialogElement', 'HTMLInputElement', 'HTMLButtonElement'])
    vi.stubGlobal(name, FakeElement);
  vi.stubGlobal('document', { body: new FakeElement(), getElementById: byId, querySelectorAll: () => [] });
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('fetch', fetchFn);
  mountSandbox(byId('app') as unknown as HTMLElement, config);
  return { desk: byId('sandbox-desk'), balance: byId('sandbox-balance'), storage, sandbox };
}

const buttons = (html: string, marker: string): string[] =>
  html.match(new RegExp(`<button[^>]*${marker}[^>]*>`, 'g')) ?? [];

describe('Test mode on saved data', () => {
  afterEach(() => {
    chain.read = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('marks the balance and offers no decision while the live read runs', async () => {
    const { desk, balance } = mount(() => new Promise(() => undefined));
    await vi.waitFor(() => {
      expect(desk.innerHTML).toContain('Updating.');
    });
    expect(balance.innerHTML).toContain('As of');
    expect(desk.innerHTML).not.toContain('data-sandbox=');
    const picks = buttons(desk.innerHTML, 'data-pick');
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.filter((button) => !button.includes(' disabled'))).toEqual([]);
  });

  it('gives the approve button back once an unanswered transaction can no longer land', async () => {
    vi.useFakeTimers();
    const open: { read?: unknown } = {};
    chain.read = () => open.read;
    const { desk, storage, sandbox } = mount(() => Promise.reject(new TypeError('fetch failed')));
    const saved = await savedDesk(storage, sandbox);
    open.read = { view: saved?.view, strays: [], config: sandbox };
    await vi.advanceTimersByTimeAsync(10);
    const pick = new FakeElement();
    pick.dataset = { pick: stray().deposit.txHash, key: 'refund' };
    desk.listeners.get('click')?.({ target: pick });
    const id = /data-sandbox="([^"]+)"/.exec(desk.innerHTML)?.[1] ?? '';
    expect(id).not.toBe('');
    const press = new FakeElement();
    press.dataset = { sandbox: id };
    desk.listeners.get('click')?.({ target: press });
    await vi.advanceTimersByTimeAsync(10);
    expect(desk.innerHTML).not.toContain('data-sandbox=');
    await vi.advanceTimersByTimeAsync((SENT_HOLD_SECONDS + 2) * 1000);
    expect(desk.innerHTML).toContain('data-sandbox=');
    expect(desk.innerHTML).toContain(LAPSED_HTML);
  });

  it('keeps the failure notice and the balance mark when the card is drawn again', async () => {
    const { desk, balance } = mount(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
    await vi.waitFor(() => {
      expect(desk.innerHTML).toContain('The live read failed');
    }, 5000);
    const pick = new FakeElement();
    pick.dataset = { pick: stray().deposit.txHash, key: 'refund' };
    desk.listeners.get('click')?.({ target: pick });
    expect(desk.innerHTML).toContain('The live read failed');
    expect(balance.innerHTML).toContain('As of');
  });
});
