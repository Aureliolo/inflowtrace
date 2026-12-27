import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { RECORDED } from '../refund/stellar.ts';
import type { Outcome } from './actions.ts';
import type { Arrived, Transit } from './transit.ts';
import type { DecisionView } from './decision-card.ts';
import type { DecisionHooks } from './decision-card-mount.ts';
import type * as Model from './desk-model.ts';
import type * as SandboxModel from './sandbox-model.ts';
import type * as Unmatched from './unmatched.ts';
import deployments from '../../data/deployments.json' with { type: 'json' };
import { FakeElement, elementsById } from './testing.ts';

interface Desk {
  hooks: unknown;
  views: unknown[];
  decisions: unknown[];
  answer: () => Promise<unknown>;
  reads: number;
  down: boolean;
  circle: boolean;
  arrived: Arrived | undefined;
  transits: ((read: unknown) => void)[];
  again: Mock<() => void>;
  test: Mock<() => Promise<void>>;
  mine: unknown;
  settled: boolean;
  live: boolean;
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
  circle: false,
  arrived: undefined,
  transits: [],
  again: vi.fn(),
  test: vi.fn(() => Promise.resolve()),
  mine: undefined,
  settled: false,
  live: false,
}));

vi.mock('../../data/deployments.json?raw', async () => {
  const { default: record } = await import('../../data/deployments.json');
  return { default: JSON.stringify({ ...record, approverLimit: '10000000' }) };
});
vi.mock('./polyfill.ts', () => ({}));
vi.mock('./memos.ts', () => ({ mountMemos: vi.fn() }));
vi.mock('./sandbox.ts', () => ({
  mountSandbox: (...args: unknown[]) => {
    desk.mine = (args[2] as { onMine: unknown }).onMine;
    return desk.test;
  },
}));
vi.mock('./customers.ts', () => ({ mountPayLink: vi.fn(), customersHtml: () => '', payLinkButton: () => '' }));
vi.mock('./transit.ts', async (original) => ({
  ...(await original<object>()),
  readTransit: (_readers: unknown, arrived: Arrived) =>
    new Promise((done) => {
      desk.arrived = arrived;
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
    const first = { ...deposit, decisions: desk.decisions as never };
    if (!desk.live) return real.snapshotDesk([first], config);
    const settled = { kind: 'credit' as const, txHash: 'd'.repeat(64), customerId: '43' };
    const chain = first.chain && { ...first.chain, ...(desk.settled && { settled }) };
    const second = { ...deposit, txHash: 'c'.repeat(64), ledgerTime: deposit.ledgerTime + 300 };
    return real.snapshotDesk([{ ...first, ...(chain && { chain }) }, second], config).then((view) => {
      delete view.recordedOnly;
      return view;
    });
  };
  return {
    ...real,
    keepDesk: vi.fn(),
    savedDesk: async (_storage: unknown, config: Parameters<typeof read>[0]) => ({ view: await read(config) }),
    loadDesk: async (
      _fetch: unknown,
      config: Parameters<typeof read>[0],
      options: Parameters<typeof real.loadDesk>[2],
    ) => {
      desk.reads += 1;
      const unsure = () => undefined;
      if (desk.circle)
        await Promise.all(
          ['0x1', '0x2', '0x3'].map(async (nonce) => options?.signed?.lookup?.(0, { nonce }).catch(unsure)),
        );
      return desk.down ? Promise.reject(new TypeError('fetch failed')) : read(config);
    },
  };
});

class Fake extends FakeElement {
  disabled = false;
  validity = { badInput: false };
  classList = { toggle: vi.fn(), contains: () => false };
  addEventListener = vi.fn();
  removeAttribute = vi.fn();
  blur = vi.fn();
  scrollIntoView = vi.fn();
  setAttribute = vi.fn();
  toggleAttribute = vi.fn();
  replaceChildren = vi.fn();
  closest: (selector: string) => Fake | null = () => null;
  contains: (node: unknown) => boolean = () => false;
  isConnected = true;
  focus = vi.fn();
}

const media = { matches: false, addEventListener: vi.fn() };

async function open(hash = '#unmatched'): Promise<(id: string) => Fake> {
  const byId = elementsById(() => new Fake());
  const split = new Fake();
  split.children = [new Fake()];
  const strays = byId('strays-open');
  strays.children = [new Fake(), new Fake(), split];
  strays.holds('.det-wrap', new Fake());
  for (const name of ['Element', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement'])
    vi.stubGlobal(name, Fake);
  vi.stubGlobal('window', {
    matchMedia: () => media,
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('approving on the main desk above the approver limit', () => {
  afterEach(() => {
    desk.down = false;
    desk.circle = false;
    desk.live = false;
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

  it('says Circle has not answered and drops the line when a Retry is answered', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    desk.circle = true;
    desk.live = true;
    const fetchFn = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchFn);
    const byId = await open('#home');
    const slot = byId('slot');
    const page = document as unknown as {
      querySelectorAll: (selector: string) => Fake[];
      addEventListener: Mock<(type: string, listen: (event: unknown) => void) => void>;
    };
    page.querySelectorAll = (selector) => (selector === '[data-offline]' ? [slot] : []);
    await vi.advanceTimersByTimeAsync(5000);
    expect(slot.innerHTML).toContain('Circle has not answered');
    expect(slot.innerHTML).toContain('data-retry');
    expect(fetchFn).toHaveBeenCalledTimes(9);

    fetchFn.mockResolvedValue(new Response('', { status: 404 }));
    const retry = new Fake();
    retry.closest = (selector) => (selector === '[data-retry]' ? retry : null);
    for (const [type, listen] of page.addEventListener.mock.calls) if (type === 'click') listen({ target: retry });
    await vi.advanceTimersByTimeAsync(100);
    expect(slot.innerHTML).toBe('');
  });

  async function silentHome() {
    vi.useFakeTimers();
    vi.resetModules();
    desk.circle = true;
    desk.live = true;
    desk.transits.length = 0;
    const fetchFn = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchFn);
    const byId = await open('#home');
    await vi.advanceTimersByTimeAsync(5000);
    return { byId, fetchFn };
  }

  const answerTransit = async (read: Transit): Promise<void> => {
    for (const done of desk.transits.splice(0)) done(read);
    await vi.advanceTimersByTimeAsync(5000);
  };

  it('asks Circle about payments in transit and keeps the ones it knew while Circle is silent', async () => {
    const { byId, fetchFn } = await silentHome();
    const asked = fetchFn.mock.calls.length;
    void desk.arrived?.(0, '0xbb');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchFn.mock.calls.length).toBeGreaterThan(asked);
    const burn = { tx: '0xaa' as const, domain: 0, amount: 7_770_000n, time: Math.floor(Date.now() / 1000) };
    await answerTransit({ burns: [burn], failed: [] });
    expect(byId('home-body').innerHTML).toContain('7.77');

    const retry = new Fake();
    retry.closest = (selector) => (selector === '[data-retry]' ? retry : null);
    const { addEventListener } = document as unknown as { addEventListener: Mock<(...args: unknown[]) => void> };
    for (const [type, listen] of addEventListener.mock.calls)
      if (type === 'click') (listen as (event: unknown) => void)({ target: retry });
    await vi.advanceTimersByTimeAsync(5000);
    await answerTransit({ burns: [], failed: [0] });
    expect(byId('home-body').innerHTML).toContain('7.77');
  });

  it('backs off the minute read while Circle is silent without calling the server unreachable', async () => {
    const { byId } = await silentHome();
    await answerTransit({ burns: [], failed: [] });
    const { setInterval, addEventListener } = window as unknown as Record<string, Mock<(...args: unknown[]) => void>>;
    const tick = setInterval?.mock.calls.find(([, every]) => every === 60_000)?.[0] as () => void;
    const before = desk.reads;
    for (let minute = 0; minute < 6; minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      for (const [type, listen] of addEventListener?.mock.calls ?? [])
        if (type === 'pointermove') (listen as () => void)();
      tick();
      await vi.advanceTimersByTimeAsync(5000);
      await answerTransit({ burns: [], failed: [] });
    }
    expect(desk.reads - before).toBeGreaterThan(0);
    expect(desk.reads - before).toBeLessThan(4);
    expect(byId('status').innerHTML).not.toContain('class="bad"');
  });

  it('logs why a desk read failed', async () => {
    vi.resetModules();
    desk.down = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await open();
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.any(TypeError));
    });
  });

  it('says where to look for a linked deposit that is not listed, under a banner in plain words', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    desk.down = true;
    const byId = await open(`#unmatched/${'f'.repeat(64)}`);
    await vi.advanceTimersByTimeAsync(100);
    expect(byId('link-note').textContent).toBe('This deposit is not in the list. Try Find a deposit.');
    expect(byId('net').innerHTML).toContain('Testnet. Test USDC, no real money.');
    expect((document as unknown as { title: string }).title).toMatch(/ \| Inflowtrace$/u);
  });

  it('names the real Stellar network on the memo page', async () => {
    vi.resetModules();
    const byId = await open('#memos');
    expect(byId('net').innerHTML).toContain('Reads the real Stellar network and sends nothing there.');
    expect(byId('net').toggleAttribute).toHaveBeenLastCalledWith('data-live', true);
    expect((document as unknown as { title: string }).title).toMatch(/ \| Inflowtrace$/u);
  });

  it('asks about refunds again when the tab is shown again', async () => {
    vi.resetModules();
    await open();
    const spied = document as unknown as { addEventListener: Mock<(type: string, listen: () => void) => void> };
    for (const [type, listen] of spied.addEventListener.mock.calls) if (type === 'visibilitychange') listen();
    expect(desk.again).toHaveBeenCalledOnce();
  });

  it('counts the late payment from when it was sent, so a reload does not restart the wait', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    vi.resetModules();
    await open('#home');
    const later = vi.spyOn(globalThis, 'setTimeout');
    const onMine = desk.mine as (payment: unknown, arrived: boolean) => void;
    onMine({ txHash: '0xa', amount: '1', sentAt: Date.now() / 1000 - 29 * 60 }, false);
    expect(later).toHaveBeenLastCalledWith(expect.any(Function), 60_000);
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
    answer({ ok: false, kind: 'recorded', message: RECORDED });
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
    answer({ ok: false, kind: 'failed', message: 'Error(Contract, #5)' });
    await vi.waitFor(() => {
      expect(view().failure).toBe('Error(Contract, #5)');
    });
    expect(view().progress).toBeUndefined();
    expect(view().approvals?.second).toBe('you');
  });
});

describe('a deposit that someone else settles while it is open', () => {
  afterEach(() => {
    desk.settled = false;
    desk.live = false;
  });

  it.each([
    ['a later read', () => undefined],
    [
      'a refused press',
      () => {
        desk.answer = () =>
          Promise.resolve({ outcome: { ok: false, kind: 'failed', message: 'Error(Contract, #3)' }, declined: false });
        hooks().approve({ kind: 'refund' }, false);
      },
    ],
  ])('stays on the card after %s', async (_name, act) => {
    vi.resetModules();
    desk.live = true;
    desk.decisions = [];
    desk.views = [];
    desk.hooks = undefined;
    await open();
    await vi.waitFor(() => {
      expect(view().id).toBe('a'.repeat(64));
    });
    hooks().connect();
    await vi.waitFor(() => {
      expect(view().wallet).toBeUndefined();
    });
    expect(view().twinApart).toBe(300);
    desk.settled = true;
    act();
    hooks().lookAgain();
    await vi.waitFor(() => {
      expect(view().stayed).toBe(true);
    });
    expect(view().id).toBe('a'.repeat(64));
    expect(view().progress?.state).toBe('resolved');
  });
});

describe('what the desk tells a screen reader and keeps from slow reads', () => {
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
    expect(byId('app').innerHTML).toContain('title="Does not count Test mode deposits."');
    expect(byId('app').innerHTML).toContain('Test mode deposits are not listed or counted here.');
  });

  async function homeReadingSources() {
    vi.resetModules();
    desk.transits = [];
    const byId = await open('#home');
    await vi.waitFor(() => {
      expect(desk.transits).toHaveLength(1);
    });
    return byId;
  }

  it('shows the first source read while a newer one is still out', async () => {
    const byId = await homeReadingSources();
    hooks().lookAgain();
    await vi.waitFor(() => {
      expect(desk.transits).toHaveLength(2);
    });
    desk.transits[0]?.({ burns: [], failed: [] });
    await vi.waitFor(() => {
      expect(byId('home-body').innerHTML).toContain('<span title="0.00">0.00</span> <small>USDC</small></b>');
    });
  });

  it('keeps the newer source read when an older one answers last', async () => {
    const byId = await homeReadingSources();
    const [older] = desk.transits;
    hooks().lookAgain();
    await vi.waitFor(() => {
      expect(desk.transits).toHaveLength(2);
    });
    desk.transits[1]?.({ burns: [], failed: [] });
    await vi.waitFor(() => {
      expect(byId('home-body').innerHTML).toContain('<span title="0.00">0.00</span> <small>USDC</small></b>');
    });
    older?.({ burns: [], failed: [0, 6, 3, 2, 1] });
    await new Promise((done) => {
      setTimeout(done);
    });
    expect(byId('home-body').innerHTML).not.toContain('No data');
  });
});

describe('where the keyboard and the screen reader are left', () => {
  afterEach(() => {
    desk.down = false;
    media.matches = false;
  });

  interface Page {
    activeElement: Fake | null;
    querySelector: (selector: string) => Fake | null;
    querySelectorAll: (selector: string) => Fake[];
    addEventListener: Mock<(...args: unknown[]) => void>;
  }
  const page = (): Page => document as unknown as Page;

  const fire = (
    listened: { addEventListener: { mock: { calls: unknown[][] } } },
    type: string,
    target?: Fake,
  ): void => {
    for (const [name, listen] of listened.addEventListener.mock.calls)
      if (name === type) (listen as (event: unknown) => void)({ target, preventDefault: () => undefined });
  };

  const pressed = (selector: string): Fake => {
    const target = new Fake();
    target.closest = (asked) => (asked === selector ? target : null);
    return target;
  };

  const found = (wanted: Record<string, Fake>): void => {
    page().querySelector = (selector) => wanted[selector] ?? null;
  };

  async function start(hash: string) {
    desk.hooks = undefined;
    vi.resetModules();
    const byId = await open(hash);
    await vi.waitFor(() => {
      expect(desk.hooks).toBeDefined();
    });
    return byId;
  }

  it('focuses the heading of a page opened from inside the content', async () => {
    const byId = await start('#home');
    byId('main').contains = () => true;
    const heading = new Fake();
    found({ '[data-view="treasury"] h1': heading });
    const link = pressed('[data-go]');
    link.dataset = { go: 'treasury' };
    fire(page(), 'click', link);
    expect(heading.setAttribute).toHaveBeenCalledWith('tabindex', '-1');
    expect(heading.focus).toHaveBeenCalled();
  });

  it('empties the result count when another page opens', async () => {
    const byId = await start('#customers');
    byId('filtered').textContent = 'No customers match';
    const link = pressed('[data-go]');
    link.dataset = { go: 'treasury' };
    fire(page(), 'click', link);
    expect(byId('filtered').textContent).toBe('');
  });

  it('makes the page behind the phone menu inert until the menu closes', async () => {
    const byId = await start('#home');
    const main = new Fake();
    found({ '.main': main });
    fire(byId('menu'), 'click');
    expect(main.toggleAttribute).toHaveBeenLastCalledWith('inert', true);
    fire(byId('menu-close'), 'click');
    expect(main.toggleAttribute).toHaveBeenLastCalledWith('inert', false);
  });

  it('gives focus back to the wallet button, and keeps its message while focus is in it', async () => {
    const byId = await start('#unmatched');
    const button = new Fake();
    found({ 'button#connect': button });
    page().activeElement = button;
    const again = byId('wal').holds('button, a', new Fake());
    fire(byId('wal'), 'click', pressed('button#connect'));
    await vi.waitFor(() => {
      expect(again.focus).toHaveBeenCalled();
    });

    const toast = byId('wallet-status');
    toast.contains = () => true;
    const { setTimeout } = window as unknown as { setTimeout: Mock };
    const expire = setTimeout.mock.calls.find(([, after]) => after === 12_000)?.[0] as () => void;
    expire();
    expect(toast.replaceChildren).not.toHaveBeenCalled();

    again.focus.mockClear();
    fire(page(), 'click', pressed('[data-toast-close]'));
    expect(again.focus).toHaveBeenCalled();
  });

  it('writes the offline notice once and gives focus back to Retry', async () => {
    const byId = await start('#unmatched');
    let writes = 0;
    const slot = new Fake();
    Object.defineProperty(slot, 'innerHTML', {
      set: () => {
        writes += 1;
      },
    });
    page().querySelectorAll = (selector) => (selector === '[data-offline]' ? [slot] : []);
    desk.down = true;
    const retry = pressed('[data-retry]');
    page().activeElement = retry;
    for (let press = 1; press <= 2; press += 1) {
      retry.focus.mockClear();
      fire(page(), 'click', retry);
      await vi.waitFor(() => {
        expect(retry.focus).toHaveBeenCalled();
      });
    }
    expect(writes).toBe(1);
    expect(byId('app').innerHTML).toContain('id="approvals-status" role="status"');
  });

  it('puts focus in the search box after Clear search, or on the heading on a phone', async () => {
    const byId = await start('#payments');
    const heading = new Fake();
    found({ '[data-view="payments"] h1': heading });
    fire(page(), 'click', pressed('[data-clear-search]'));
    expect(byId('top-search').focus).toHaveBeenCalled();
    media.matches = true;
    fire(page(), 'click', pressed('[data-clear-search]'));
    expect(heading.focus).toHaveBeenCalled();
  });

  it('says how many customers a search leaves once typing pauses', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const byId = await open('#customers');
    await vi.advanceTimersByTimeAsync(100);
    byId('top-search').value = 'nobody';
    fire(byId('top-search'), 'input');
    expect(byId('filtered').textContent).toBe('');
    await vi.advanceTimersByTimeAsync(250);
    expect(byId('filtered').textContent).toBe('No customers match');
  });

  it('stays on Home while a search is typed, and opens Payments on Enter', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const byId = await open('#home');
    await vi.advanceTimersByTimeAsync(100);
    const pushState = vi.fn();
    vi.stubGlobal('history', { state: null, replaceState: vi.fn(), pushState });
    const box = byId('top-search');
    box.value = 'nobody';
    fire(box, 'input');
    await vi.advanceTimersByTimeAsync(250);
    expect(pushState).not.toHaveBeenCalled();
    for (const [type, listen] of box.addEventListener.mock.calls as [string, (event: unknown) => void][])
      if (type === 'keydown') listen({ key: 'Enter', preventDefault: vi.fn() });
    expect(pushState).toHaveBeenCalled();
  });

  it('says on Customers that the search lists a payment when no customer matches', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const byId = await open('#customers');
    await vi.advanceTimersByTimeAsync(100);
    const said = new Fake();
    const none = Object.assign(new Fake(), { querySelector: () => said });
    found({ '#customers-body [data-none]': none });
    byId('top-search').value = '2.00';
    fire(byId('top-search'), 'input');
    await vi.advanceTimersByTimeAsync(250);
    expect(said.textContent).toBe('No customers match, but the search box lists other results');
  });

  it('keeps the Open tab count of all open deposits while a filter hides them', async () => {
    const byId = await start('#unmatched');
    class Select extends Fake {}
    vi.stubGlobal('HTMLSelectElement', Select);
    const select = new Select();
    select.dataset = { facet: 'status' };
    select.value = 'nothing has this';
    const total = byId('count-unmatched').textContent;
    fire(byId('strays-open'), 'change', select);
    expect(byId('count-open').textContent).toBe(total);
  });

  it('keeps a half typed date in its field, marks an end before the start and drops a cleared one', async () => {
    const byId = await start('#payments');
    class Select extends FakeElement {}
    vi.stubGlobal('HTMLSelectElement', Select);
    const host = byId('payments-body');
    const day = (end: string): Fake => {
      const input = host.holds(`[data-end="${end}"]`, new Fake());
      input.dataset = { facet: 'date', end };
      return input;
    };
    const from = day('from');
    const to = day('to');
    await vi.waitFor(() => {
      expect(host.innerHTML).toContain('data-facet="date"');
    });
    const type = (input: Fake, value: string): void => {
      input.value = value;
      fire(host, 'change', input);
    };

    type(from, '2026-12-02');
    expect(host.innerHTML).toContain('data-end="from" min="2000-01-01" value="2026-12-02"');
    type(to, '2026-12-01');
    expect(host.innerHTML).toContain('From is after To.');
    expect(host.innerHTML).toContain('value="2026-12-01" aria-invalid="true"');

    const before = host.innerHTML;
    from.validity.badInput = true;
    type(from, '');
    expect(host.innerHTML).toBe(before);

    from.validity.badInput = false;
    from.focus.mockClear();
    type(from, '');
    expect(host.innerHTML).not.toContain('From is after To.');
    expect(host.innerHTML).toContain('data-end="from" min="2000-01-01" value=""');
    expect(host.innerHTML).toContain('data-end="to" min="2000-01-01" value="2026-12-01"');
    expect(from.focus).toHaveBeenCalled();
  });
});

describe('the minute read on the Test mode page', () => {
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

  it('reads at once when the tab is shown again, however long it was idle', async () => {
    await testMode();
    const spied = document as unknown as { addEventListener: Mock<(type: string, listen: () => void) => void> };
    vi.advanceTimersByTime(60 * 60_000);
    desk.test.mockClear();
    const show = (): void => {
      for (const [type, listen] of spied.addEventListener.mock.calls) if (type === 'visibilitychange') listen();
    };
    show();
    show();
    vi.advanceTimersByTime(59_000);
    show();
    expect(desk.test.mock.calls).toEqual([[true]]);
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
