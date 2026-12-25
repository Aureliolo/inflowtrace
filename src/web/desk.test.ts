import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { RECORDED } from '../refund/stellar.ts';
import type { Outcome } from './actions.ts';
import type { DecisionView } from './decision-card.ts';
import type { DecisionHooks } from './decision-card-mount.ts';
import type * as Model from './desk-model.ts';
import type * as SandboxModel from './sandbox-model.ts';
import type * as Unmatched from './unmatched.ts';
import deployments from '../../data/deployments.json' with { type: 'json' };

interface Desk {
  hooks: unknown;
  views: unknown[];
  decisions: unknown[];
  answer: () => Promise<unknown>;
  reads: number;
  down: boolean;
  transits: ((read: unknown) => void)[];
  again: Mock<() => void>;
  test: Mock<() => Promise<void>>;
}

const voted = (kind: 'stellar' | 'pq', id: string): unknown => ({
  approver: { kind, id },
  choice: { kind: 'refund', burner: '0x1' },
  ledger: 1,
});

const desk = vi.hoisted((): Desk => ({
  hooks: undefined,
  views: [],
  decisions: [],
  answer: () => new Promise(() => undefined),
  reads: 0,
  down: false,
  transits: [],
  again: vi.fn(),
  test: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../data/deployments.json?raw', async () => {
  const { default: record } = await import('../../data/deployments.json');
  return { default: JSON.stringify({ ...record, approverLimit: '10000000' }) };
});
vi.mock('./polyfill.ts', () => ({}));
vi.mock('./memos.ts', () => ({ mountMemos: vi.fn() }));
vi.mock('./sandbox.ts', () => ({ mountSandbox: () => desk.test }));
vi.mock('./customers.ts', () => ({ mountPayLink: vi.fn(), customersHtml: () => '', payLinkButton: () => '' }));
vi.mock('./transit.ts', async (original) => ({
  ...(await original<object>()),
  readTransit: () =>
    new Promise((done) => {
      desk.transits.push(done);
    }),
}));
vi.mock('../scan/balance.ts', () => ({ readBalance: () => Promise.reject(new Error('down')) }));
vi.mock('@stellar/freighter-api', () => ({ isConnected: () => new Promise(() => undefined) }));
vi.mock('./freighter.ts', async (original) => ({
  ...(await original<object>()),
  connectApprover: () =>
    Promise.resolve({ status: 'approver', address: deployments.approver, name: 'Ann', signer: {} }),
}));
vi.mock('./decision-card-mount.ts', () => ({
  mountDecisionCard: (_host: unknown, hooks: unknown) => {
    desk.hooks = hooks;
    return { show: (view: unknown) => desk.views.push(view), focusAmount: vi.fn() };
  },
}));
vi.mock('./sandbox-model.ts', async (original) => {
  const real = await original<typeof SandboxModel>();
  return {
    ...real,
    refundWatcher: (deps: Parameters<typeof real.refundWatcher>[0]) => ({
      ...real.refundWatcher(deps),
      again: desk.again,
    }),
  };
});
vi.mock('./unmatched.ts', async (original) => ({
  ...(await original<typeof Unmatched>()),
  approveChoice: (...args: Parameters<typeof Unmatched.approveChoice>) => {
    args[4]('h'.repeat(64));
    return desk.answer();
  },
}));
vi.mock('./desk-model.ts', async (original) => {
  const real = await original<typeof Model>();
  const { stray } = await import('./testing.ts');
  const read = (config: Parameters<typeof real.snapshotDesk>[1]) => {
    const { deposit } = stray({ destination: config.deployments.treasury.id, amount: 20_000_000n });
    return real.snapshotDesk([{ ...deposit, decisions: desk.decisions as never }], config);
  };
  return {
    ...real,
    keepDesk: vi.fn(),
    savedDesk: async (_storage: unknown, config: Parameters<typeof read>[0]) => ({ view: await read(config) }),
    loadDesk: (_fetch: unknown, config: Parameters<typeof read>[0]) => {
      desk.reads += 1;
      return desk.down ? Promise.reject(new TypeError('fetch failed')) : read(config);
    },
  };
});

class Fake {
  innerHTML = '';
  textContent = '';
  value = '';
  hidden = false;
  disabled = false;
  dataset: Record<string, string> = {};
  classList = { toggle: vi.fn(), contains: () => false };
  children: Fake[] = [];
  private readonly found = new Map<string, Fake>();
  get firstElementChild(): Fake {
    return this.querySelector('first');
  }
  querySelector(selector: string): Fake {
    const child = this.found.get(selector) ?? new Fake();
    this.found.set(selector, child);
    return child;
  }
  querySelectorAll(): Fake[] {
    return [];
  }
  addEventListener = vi.fn();
  removeAttribute = vi.fn();
  blur = vi.fn();
  scrollIntoView = vi.fn();
  setAttribute = vi.fn();
  toggleAttribute = vi.fn();
  replaceChildren = vi.fn();
  closest(): null {
    return null;
  }
  focus = vi.fn();
}

async function open(hash = '#unmatched'): Promise<(id: string) => Fake> {
  const elements = new Map<string, Fake>();
  const byId = (id: string): Fake => {
    const found = elements.get(id) ?? new Fake();
    if (id === 'strays-open')
      found.children = found.children.length > 0 ? found.children : [new Fake(), new Fake(), new Fake()];
    elements.set(id, found);
    return found;
  };
  for (const name of ['Element', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement'])
    vi.stubGlobal(name, Fake);
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    addEventListener: vi.fn(),
    setTimeout: vi.fn(),
    setInterval: vi.fn(),
    clearTimeout: vi.fn(),
    scrollTo: vi.fn(),
  });
  vi.stubGlobal('document', {
    body: new Fake(),
    documentElement: new Fake(),
    activeElement: null,
    getElementById: byId,
    querySelector: (): Fake | null => null,
    querySelectorAll: () => [],
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('location', { hash });
  vi.stubGlobal('addEventListener', vi.fn());
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal('history', { state: null, replaceState: vi.fn(), pushState: vi.fn() });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  await import('./desk.ts');
  return byId;
}

const hooks = (): DecisionHooks => desk.hooks as DecisionHooks;
const view = (): DecisionView => desk.views.at(-1) as DecisionView;

describe('approving on the main desk above the approver limit', () => {
  afterEach(() => {
    desk.down = false;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('tries a failed desk read again by itself', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    desk.down = true;
    await open();
    await vi.advanceTimersByTimeAsync(100);
    const before = desk.reads;
    desk.down = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(desk.reads).toBe(before + 1);
  });

  it('asks about refunds again when the tab is shown again', async () => {
    vi.resetModules();
    await open();
    const spied = document as unknown as { addEventListener: Mock<(type: string, listen: () => void) => void> };
    for (const [type, listen] of spied.addEventListener.mock.calls) if (type === 'visibilitychange') listen();
    expect(desk.again).toHaveBeenCalledOnce();
  });

  it('takes Enter from Unmatched to the payment the search suggested, also after Escape', async () => {
    vi.resetModules();
    const byId = await open();
    await vi.waitFor(() => {
      expect(desk.hooks).toBeDefined();
    });
    const box = byId('top-search');
    const pushState = vi.fn();
    vi.stubGlobal('history', { state: null, replaceState: vi.fn(), pushState });
    const press = (key: string): void => {
      for (const [type, listen] of box.addEventListener.mock.calls as [string, (event: unknown) => void][])
        if (type === 'keydown') listen({ key, preventDefault: vi.fn() });
    };
    for (const keys of [['Enter'], ['ArrowDown', 'Escape', 'Enter']]) {
      pushState.mockClear();
      box.value = '2.00';
      for (const key of keys) press(key);
      expect(pushState).toHaveBeenLastCalledWith(null, '', '#payments');
    }
  });

  it('records the first approval, then keeps it when the second one is refused', async () => {
    await open();
    await vi.waitFor(() => {
      expect(desk.hooks).toBeDefined();
    });
    hooks().connect();
    await vi.waitFor(() => {
      expect(view().wallet).toBeUndefined();
    });

    let answer: (outcome: Outcome) => void = () => undefined;
    desk.answer = () =>
      new Promise((done) => {
        answer = (outcome) => {
          done({ outcome, declined: false });
        };
      });
    hooks().approve({ kind: 'refund' }, false);
    expect(view().progress?.first).toBe(true);
    desk.decisions = [voted('stellar', deployments.approver)];
    answer({ ok: false, message: RECORDED });
    await vi.waitFor(() => {
      expect(view().approvals?.second).toBe('other');
    });
    expect(view().progress).toBeUndefined();

    desk.decisions = [voted('pq', 'second')];
    hooks().lookAgain();
    await vi.waitFor(() => {
      expect(view().approvals?.second).toBe('you');
    });
    hooks().approve({ kind: 'refund' }, false);
    expect(view().progress).toBeDefined();
    expect(view().progress?.first).toBeUndefined();
    answer({ ok: false, message: 'Error(Contract, #5)' });
    await vi.waitFor(() => {
      expect(view().failure).toBe('Error(Contract, #5)');
    });
    expect(view().progress).toBeUndefined();
    expect(view().approvals?.second).toBe('you');
  });
});

describe('what the desk tells a screen reader and keeps from slow reads', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('marks the current page and the open deposit with a value', async () => {
    vi.resetModules();
    const byId = await open();
    await vi.waitFor(() => {
      expect(desk.hooks).toBeDefined();
    });
    const { stray } = await import('./testing.ts');
    const [current, other] = [new Fake(), new Fake()];
    current.dataset = { go: 'unmatched', tx: stray().deposit.txHash };
    other.dataset = { go: 'home', tx: 'other' };
    const list = byId('strays-open').children[2]?.firstElementChild;
    if (list) list.querySelectorAll = () => [current, other] as never[];
    hooks().lookAgain();
    await vi.waitFor(() => {
      expect(current.setAttribute).toHaveBeenCalledWith('aria-current', 'true');
    });
    expect(other.removeAttribute).toHaveBeenCalledWith('aria-current');

    current.setAttribute.mockClear();
    (document as unknown as { querySelectorAll: () => Fake[] }).querySelectorAll = () => [current, other];
    const { addEventListener } = window as unknown as { addEventListener: Mock<(...args: unknown[]) => void> };
    for (const [type, listen] of addEventListener.mock.calls) if (type === 'hashchange') (listen as () => void)();
    expect(current.setAttribute).toHaveBeenCalledWith('aria-current', 'page');
  });

  it('puts no heading in the side menu before the page heading', async () => {
    vi.resetModules();
    const byId = await open();
    expect(byId('app').innerHTML).toContain('<p>Public</p>');
    expect(byId('app').innerHTML).not.toContain('<h4');
  });

  it('shows the first source read while a newer one is still out', async () => {
    vi.resetModules();
    desk.transits = [];
    const byId = await open('#home');
    await vi.waitFor(() => {
      expect(desk.transits).toHaveLength(1);
    });
    hooks().lookAgain();
    await vi.waitFor(() => {
      expect(desk.transits).toHaveLength(2);
    });
    desk.transits[0]?.({ burns: [], failed: [] });
    await vi.waitFor(() => {
      expect(byId('home-body').innerHTML).toContain('No payments in transit');
    });
  });

  it('keeps the newer source read when an older one answers last', async () => {
    vi.resetModules();
    desk.transits = [];
    const byId = await open('#home');
    await vi.waitFor(() => {
      expect(desk.transits).toHaveLength(1);
    });
    const [older] = desk.transits;
    hooks().lookAgain();
    await vi.waitFor(() => {
      expect(desk.transits).toHaveLength(2);
    });
    desk.transits[1]?.({ burns: [], failed: [] });
    await vi.waitFor(() => {
      expect(byId('home-body').innerHTML).toContain('No payments in transit');
    });
    older?.({ burns: [], failed: [0, 6, 3, 2, 1] });
    await new Promise((done) => {
      setTimeout(done);
    });
    expect(byId('home-body').innerHTML).not.toContain('No data');
  });
});

describe('the minute read on the Test mode page', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function testMode() {
    vi.useFakeTimers();
    vi.resetModules();
    const byId = await open('#sandbox');
    const { setInterval, addEventListener } = window as unknown as Record<string, Mock<(...args: unknown[]) => void>>;
    const tick = setInterval?.mock.calls.find(([, every]) => every === 60_000)?.[0] as () => void;
    const move = (): void => {
      for (const [type, listen] of addEventListener?.mock.calls ?? [])
        if (type === 'pointermove') (listen as () => void)();
    };
    const card = byId('sandbox-card');
    card.hidden = true;
    desk.test.mockClear();
    const reads = (): number => {
      desk.test.mockClear();
      tick();
      return desk.test.mock.calls.length;
    };
    return { card, move, reads };
  }

  it('reads once a minute while no deposit card is shown', async () => {
    const { reads } = await testMode();
    expect(reads()).toBe(1);
    expect(reads()).toBe(1);
  });

  it('makes no read while a card is open', async () => {
    const { card, reads } = await testMode();
    card.hidden = false;
    expect(reads()).toBe(0);
    card.hidden = true;
    expect(reads()).toBe(1);
  });

  it('reads while the card shown is finished', async () => {
    const { card, reads } = await testMode();
    card.hidden = false;
    card.dataset['over'] = 'true';
    expect(reads()).toBe(1);
  });

  it('makes no read while hidden, in a dialog or idle, and reads again after a pointer move', async () => {
    const { move, reads } = await testMode();
    const page = document as unknown as { hidden: boolean; querySelector: () => Fake | null };
    page.hidden = true;
    expect(reads()).toBe(0);
    page.hidden = false;
    page.querySelector = () => new Fake();
    expect(reads()).toBe(0);
    page.querySelector = () => null;
    vi.advanceTimersByTime(30 * 60_000);
    expect(reads()).toBe(0);
    move();
    expect(reads()).toBe(1);
  });
});
