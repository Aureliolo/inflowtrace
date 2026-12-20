import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from './testing.ts';

const hold = vi.hoisted(() => ({ requests: [] as string[], burn: undefined as { onStep?: (step: 'approve' | 'burn', hash: string) => void; onAllowance?: (enough: boolean) => void } | undefined, signed: undefined as ((signed: { hash: string; expires: number }) => void) | undefined, offline: false }));

vi.mock('@stellar/freighter-api', () => ({}));
vi.mock('./wallet.ts', () => ({ connect: () => Promise.resolve('0x' + '22'.repeat(20)), isContract: () => Promise.resolve(false), useChain: () => Promise.resolve() }));
vi.mock('../burn/fee.ts', async (original) => ({ ...(await original<object>()), fetchFastFeeBps: () => Promise.reject(new Error('no fee')) }));
vi.mock('../burn/send.ts', async (original) => ({
  ...(await original<object>()),
  submitBurn: (_call: unknown, _account: unknown, options: typeof hold.burn) => {
    hold.requests.push('burn');
    hold.burn = options;
    return new Promise(() => undefined);
  },
}));
vi.mock('./pay-stellar.ts', async (original) => ({
  ...(await original<object>()),
  connectFreighter: () => Promise.resolve('G' + 'A'.repeat(55)),
  sendUsdc: (_f: unknown, _t: unknown, _s: unknown, onSigned: typeof hold.signed) => {
    hold.requests.push('stellar');
    hold.signed = onSigned;
    return new Promise(() => undefined);
  },
}));
vi.mock('./pay-follow.ts', () => ({
  readsOf: () => ({ latestLedger: () => Promise.resolve(100), source: () => Promise.resolve({ state: 'pending' }) }),
  walletNonce: () => Promise.resolve(undefined),
  pollOnce: (_reads: unknown, want: { burn?: bigint }, previous: object | undefined) =>
    Promise.resolve(hold.offline ? undefined : { session: { openedAt: 1, held: 0n, base: 0n, ledger: 100, ...previous }, progress: want.burn === undefined ? { stage: 'waiting' } : { stage: 'sent', sent: want.burn } }),
}));

class FakeElement {
  readonly dataset: Record<string, string>;
  constructor(dataset: Record<string, string>) {
    this.dataset = dataset;
  }
  closest(selector: string): FakeElement | null {
    const name = /\[data-(\w+)\]/.exec(selector)?.[1];
    return name !== undefined && this.dataset[name] !== undefined ? this : null;
  }
}

const customerId = config.deployments.customerIds?.[0] ?? '';
const store = new Map<string, string>();

async function boot(): Promise<{ page: () => string; press: (dataset: Record<string, string>) => Promise<void>; wait: (ms: number) => Promise<void> }> {
  const listeners = new Map<string, (event: unknown) => void>();
  const app = { innerHTML: '', addEventListener: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn) };
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('location', { search: `?id=${customerId}&amount=2` });
  vi.stubGlobal('history', { length: 1 });
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined }));
  vi.stubGlobal('document', { title: '', activeElement: null, documentElement: { dataset: {} }, querySelectorAll: () => [], addEventListener: () => undefined, getElementById: (id: string) => (id === 'app' ? app : null) });
  vi.stubGlobal('window', { ethereum: {}, setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms), clearTimeout: (id: number) => { globalThis.clearTimeout(id); } });
  vi.resetModules();
  await import('./pay.ts');
  const wait = async (ms: number): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms);
  };
  const press = async (dataset: Record<string, string>): Promise<void> => {
    listeners.get('click')?.({ target: new FakeElement(dataset), preventDefault: () => undefined });
    await wait(0);
  };
  await wait(0);
  return { page: () => app.innerHTML, press, wait };
}

async function openEvmRequest(): Promise<Awaited<ReturnType<typeof boot>>> {
  const page = await boot();
  await page.press({ method: 'wallet' });
  await page.press({ act: 'connect' });
  await page.press({ act: 'pay' });
  return page;
}

beforeEach(() => {
  vi.useFakeTimers();
  store.clear();
  hold.requests = [];
  hold.burn = undefined;
  hold.signed = undefined;
  hold.offline = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('pay page wallet request', () => {
  it('sends one request when Pay is pressed twice', async () => {
    const page = await openEvmRequest();
    await page.press({ act: 'pay' });
    expect(hold.requests).toEqual(['burn']);
  });

  it('keeps the network and sends no second request when the network is switched during the request', async () => {
    const page = await openEvmRequest();
    await page.press({ net: 'stellar' });
    expect(page.page()).toMatch(/data-net="ethereum-sepolia" aria-pressed="true"/);
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    await page.press({ act: 'pay' });
    expect(hold.requests).toEqual(['burn']);
  });

  it('shows the busy wallet panel with the tabs disabled as soon as Pay is pressed', async () => {
    const page = await openEvmRequest();
    expect(page.page()).toContain('Finish or reject the request in your wallet first.');
  });

  it('warns not to pay again once the request has been open for a minute', async () => {
    const page = await openEvmRequest();
    await page.wait(59_000);
    expect(page.page()).not.toContain('Still waiting on your wallet.');
    await page.wait(1000);
    expect(page.page()).toContain('Still waiting on your wallet.');
  });

  it('keeps the wallet panel under the offline note when a status read fails during the request', async () => {
    const page = await openEvmRequest();
    hold.offline = true;
    await page.wait(10_000);
    const html = page.page();
    expect(html).toContain('Cannot check for payments right now.');
    expect(html.indexOf('Cannot check for payments')).toBeLessThan(html.indexOf('Confirm the request in your wallet'));
  });

  it('reads Send USDC, not Approve USDC spending, when the allowance already covers the payment', async () => {
    const page = await openEvmRequest();
    hold.burn?.onAllowance?.(true);
    await page.wait(0);
    expect(page.page()).toContain('Send USDC');
    expect(page.page()).not.toContain('Approve USDC spending');
  });
});

describe('pay page after a reload', () => {
  const resumes = async (page: Awaited<ReturnType<typeof boot>>, network: string): Promise<void> => {
    const [saved] = [...store.entries()].filter(([key]) => key.startsWith('inflowtrace-pay:'));
    expect(JSON.parse(saved?.[1] ?? '{}')).toMatchObject({ sent: { tx: 'ab'.repeat(32), network } });
    expect(page.page()).toContain('Do not pay again');
    const again = await boot();
    expect(again.page()).toContain('Do not pay again');
    expect(again.page()).not.toContain('data-act="pay"');
    expect(again.page()).not.toContain('data-net=');
  };

  it('follows a signed Ethereum payment instead of offering payment again', async () => {
    const page = await openEvmRequest();
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await page.wait(0);
    await resumes(page, 'ethereum-sepolia');
  });

  it('follows a signed Stellar payment instead of offering payment again', async () => {
    const page = await boot();
    await page.press({ method: 'wallet' });
    await page.press({ net: 'stellar' });
    await page.press({ act: 'connect' });
    await page.press({ act: 'pay' });
    hold.signed?.({ hash: 'ab'.repeat(32), expires: 9 });
    await page.wait(0);
    await resumes(page, 'stellar');
  });
});
