import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sandboxApprover from '../../data/sandbox-approver.json' with { type: 'json' };
import sandboxPqKey from '../../data/sandbox-pq-approver.json' with { type: 'json' };
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };
import { CHECK_WAIT_MS } from './decision-card-mount.ts';
import { SLOTS } from './decision-card.ts';
import { LAPSED_HTML, SENT_HOLD_SECONDS } from './actions.ts';
import { keepDesk, savedDesk, type DeskView } from './desk-model.ts';
import type * as Model from './sandbox-model.ts';
import type * as Simulate from './simulate.ts';
import { sandboxConfig } from './sandbox-model.ts';
import { mountSandbox } from './sandbox.ts';
import { pqKeyId } from '../refund/pq.ts';
import { RECORDED } from '../refund/stellar.ts';
import snapshotJson from '../../data/desk-snapshot.json?raw';
import { parseDeposits } from '../recovery/load.ts';
import {
  FakeElement as BaseElement,
  SANDBOX_TREASURY,
  elementsById,
  fakeStorage,
  stray,
  withSandboxTreasury,
} from './testing.ts';

const chain = vi.hoisted(() => ({
  read: undefined as (() => unknown) | undefined,
  checks: [] as { kind: string; answer: (result: unknown) => void }[],
  limit: undefined as string | undefined,
  unsaved: false,
  noBalance: false,
  silent: false,
}));

vi.mock('./sandbox-model.ts', async (original) => {
  const model = await original<typeof Model>();
  const openSandboxStrays: typeof model.openSandboxStrays = (...args) =>
    chain.read
      ? (Promise.resolve(chain.read()) as ReturnType<typeof model.openSandboxStrays>)
      : model.openSandboxStrays(...args);
  return { ...model, openSandboxStrays };
});
vi.mock('../scan/balance.ts', () => ({
  readBalance: () => (chain.noBalance ? Promise.reject(new TypeError('fetch failed')) : Promise.resolve(80_000_000n)),
}));
vi.mock('./simulate.ts', async (original) => ({
  ...(await original<typeof Simulate>()),
  trySettlement: (action: { kind: string }) =>
    new Promise((answer) => chain.checks.push({ kind: action.kind, answer })),
}));

let shownAgain: () => void = () => undefined;
const tab = new Map<string, string>();
const net = { onLine: true };
afterEach(() => {
  tab.clear();
  net.onLine = true;
  chain.noBalance = false;
});

class FakeElement extends BaseElement {
  disabled = false;
  listeners = new Map<string, (event: unknown) => void>();
  className = '';
  override get innerHTML(): string {
    return super.innerHTML;
  }
  override set innerHTML(html: string) {
    super.innerHTML = html;
    if (html === '') this.held.clear();
    if (!html.includes('data-slot=')) return;
    for (const name of SLOTS)
      this.holds(name === 'status' ? '[role="status"]' : `[data-slot="${name}"]`, new FakeElement());
  }
  contains(): boolean {
    return false;
  }
  getAttribute(): null {
    return null;
  }
  addEventListener(name: string, listener: (event: unknown) => void): void {
    this.listeners.set(name, listener);
  }
  insertAdjacentHTML(_where: string, html: string): void {
    this.innerHTML = html + this.innerHTML;
  }
  replaceChildren(): void {
    this.innerHTML = '';
  }
  closest(selector: string): FakeElement | null {
    return selector === 'button' ? this : null;
  }
  open = false;
  showModal(): void {
    this.open = true;
  }
  close(): void {
    this.open = false;
  }
  focus(): void {
    this.open = false;
  }
  click(): void {
    this.listeners.get('click')?.({});
  }
  setAttribute(name: string, value: string): void {
    this.dataset[name] = value;
  }
}

function mount(fetchFn: () => Promise<unknown>, ...deposits: ReturnType<typeof stray>[]) {
  const base = withSandboxTreasury(SANDBOX_TREASURY);
  const pair = base.deployments.sandbox;
  if (!pair) throw new Error('no sandbox pair');
  const config = {
    ...base,
    deployments: {
      ...base.deployments,
      sandbox: {
        ...pair,
        customerIds: ['7', '43'],
        ...(chain.limit && { approverLimit: chain.limit, pqApprover: pqKeyId(sandboxPqKey.publicKey) }),
      },
    },
  };
  const sandbox = sandboxConfig(config);
  if (!sandbox) throw new Error('no sandbox');
  const kept = fakeStorage();
  const storage = { ...kept, getItem: (key: string) => (chain.unsaved ? null : kept.getItem(key)) };
  const items = deposits.length > 0 ? deposits : [stray({ destination: SANDBOX_TREASURY })];
  const view = {
    fromLedger: 1,
    latestLedger: 2,
    intro: [],
    deposits: items.map((item) => item.deposit),
  } as unknown as DeskView;
  keepDesk(storage, sandbox, view, 1_797_336_000, 80_000_000n);
  const byId = elementsById(() => new FakeElement());
  for (const name of ['Element', 'HTMLElement', 'HTMLDialogElement', 'HTMLInputElement', 'HTMLButtonElement'])
    vi.stubGlobal(name, FakeElement);
  vi.stubGlobal('document', {
    body: new FakeElement(),
    activeElement: null,
    getElementById: byId,
    querySelectorAll: (selector: string) => (selector === '.tsend' ? [byId('tsend')] : []),
    querySelector: (selector: string) => (selector === '.tsend' ? byId('tsend') : null),
    hidden: false,
    addEventListener: (name: string, listener: () => void) => {
      if (name === 'visibilitychange') shownAgain = listener;
    },
  });
  vi.stubGlobal('navigator', net);
  vi.stubGlobal('sessionStorage', fakeStorage(tab));
  vi.stubGlobal('addEventListener', () => undefined);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('fetch', fetchFn);
  const recovered = vi.fn();
  const sent = vi.fn();
  const app = byId('app') as unknown as HTMLElement;
  const refresh = mountSandbox(app, config, {
    sent,
    recovered,
    circle: { silent: () => chain.silent, renew: () => undefined },
  });
  const host = byId('sandbox-card');
  const card = (): string => [...host.held.values()].map((slot) => slot.innerHTML).join('');
  const press = (action: string): void => {
    const shown = new RegExp(`<button[^>]*data-a="${action}"[^>]*>`).exec(card())?.[0];
    if (shown?.includes('aria-disabled="true"')) return;
    const button = new FakeElement();
    button.dataset = { a: action };
    host.listeners.get('click')?.({ target: { closest: (s: string) => (s === '[data-a]' ? button : null) } });
  };
  const pick = (value: string): void => {
    host.listeners.get('change')?.({ target: { type: 'radio', value, dataset: {} } });
  };
  const openSend = async (): Promise<FakeElement> => {
    byId('tsend').listeners.get('click')?.({});
    await vi.advanceTimersByTimeAsync(10);
    return byId('test-payment-send');
  };
  const submit = (): void => {
    byId('test-payment-form').listeners.get('submit')?.({ preventDefault: () => undefined });
  };
  return {
    recovered,
    openSend,
    submit,
    sent,
    top: byId('sandbox-top'),
    rest: byId('sandbox-rest'),
    desk: byId('sandbox-desk'),
    balance: byId('sandbox-balance'),
    card,
    press,
    pick,
    storage,
    sandbox,
    refresh,
    byId,
  };
}

const large = () =>
  stray({ destination: SANDBOX_TREASURY, sender: sandboxSender.address, hookCustomerId: 443n, amount: 20_000_000n });

function settleWith(answer: () => Promise<unknown>) {
  return (url?: string, init?: { body: string }): Promise<unknown> =>
    init && url?.includes('settle') ? answer() : never();
}

const exact = () =>
  stray({
    destination: SANDBOX_TREASURY,
    sender: sandboxSender.address,
    hookCustomerId: 443n,
    amount: 13_500_000n,
  });

async function live(fetchFn: () => Promise<unknown>, ...deposits: ReturnType<typeof stray>[]) {
  const open: { read?: unknown } = {};
  chain.read = () => open.read;
  const page = mount(fetchFn, ...deposits);
  const saved = await savedDesk(page.storage, page.sandbox);
  open.read = { view: saved?.view, strays: [], config: page.sandbox };
  await vi.advanceTimersByTimeAsync(10);
  return page;
}

async function approve(page: ReturnType<typeof mount>): Promise<void> {
  await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
  chain.checks.at(-1)?.answer({ ok: true });
  await vi.advanceTimersByTimeAsync(10);
  page.press('approve');
}

const checked = (html: string): string | undefined => /value="([^"]+)" data-f="[^"]+" checked/.exec(html)?.[1];
const never = (): Promise<unknown> => new Promise(() => undefined);
const failed = { ok: false, message: 'Error(Contract, #5)' };

afterEach(() => {
  vi.useRealTimers();
});

describe('the decision card on Test mode', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    chain.read = undefined;
    chain.limit = undefined;
    chain.checks.length = 0;
  });

  it('says Circle has not answered above the deposit and drops the line when it answers', async () => {
    chain.silent = true;
    const page = await live(never, exact());
    expect(page.top.innerHTML).toContain('Circle has not answered, so the sending transactions are missing.');
    expect(page.top.innerHTML).toContain('data-retry');
    expect(checked(page.card())).toBe('credit:43');
    chain.silent = false;
    await page.refresh?.();
    await vi.advanceTimersByTimeAsync(10);
    expect(page.top.innerHTML).not.toContain('Circle has not answered');
  });

  it('opens the 1.35 USDC deposit for ID 443 with Alice Ltd picked and checks it', async () => {
    const page = await live(never, exact());
    expect(checked(page.card())).toBe('credit:43');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    expect(chain.checks.map((c) => c.kind)).toEqual(['credit']);
    chain.checks[0]?.answer({ ok: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain('will be credited to Alice Ltd');
    expect(page.card()).toContain('data-a="approve"');
  });

  it('takes a 2.00 USDC deposit to the second key, which settles it on the same button', async () => {
    chain.limit = '15000000';
    const answers = [
      { ok: false, message: RECORDED, signed: { hash: 'b'.repeat(64), url: 'https://example.org' } },
      { ok: true, hash: 'c'.repeat(64) },
    ];
    const sent: { postQuantum?: boolean }[] = [];
    const fetchFn = (url?: string, init?: { body: string }): Promise<unknown> => {
      if (!init || !url?.includes('settle')) return never();
      sent.push(JSON.parse(init.body) as { postQuantum?: boolean });
      return Promise.resolve({ json: () => Promise.resolve(answers.shift()) });
    };
    const page = await live(fetchFn, large());
    chain.read = never;
    page.pick('refund');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain('1 of 2 approvals');
    expect(page.card()).toContain('checked disabled');
    expect(page.card()).not.toContain('did not go through');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    chain.checks.at(-1)?.answer({ ok: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain('Approve as second approver');
    expect(page.card()).toContain(`/tx/${'b'.repeat(64)}"`);
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    expect(sent.map((s) => s.postQuantum === true)).toEqual([false, true]);
    expect(page.card()).toContain('Test mode and Test mode with a post-quantum key');
  });

  it.each([
    ['a success', { ok: true, hash: 'c'.repeat(64) }, 'Approved. The payment is credited.'],
    [
      'a first approval',
      { ok: false, message: RECORDED },
      'First approval recorded. Press again as the second approver.',
    ],
    [
      'a refusal',
      { ok: false, message: 'The settlement was refused.' },
      'Nothing was sent: The settlement was refused.',
    ],
    [
      'an error',
      { ok: false, message: 'Lost.', unanswered: true, signed: { hash: 'd', url: 'https://example.org' } },
      'The transaction was sent and its result is unknown, so do not send it again.',
    ],
  ])('says the outcome of %s once', async (_name, answer, line) => {
    const page = await live(
      settleWith(() => Promise.resolve({ json: () => Promise.resolve(answer) })),
      exact(),
    );
    const said = page.byId('sandbox-said');
    const written: string[] = [];
    Object.defineProperty(said, 'innerHTML', { set: (html: string) => written.push(html) });
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    await page.refresh?.();
    expect(written.filter((html) => html !== '')).toEqual([line]);
  });

  it('says a first approval is being recorded, with no money on its way', async () => {
    chain.limit = '15000000';
    const page = await live(never, large());
    page.pick('refund');
    await approve(page);
    expect(page.card()).toContain('Recording the first approval');
    expect(page.card()).not.toContain('Sending refund');
    expect(page.card()).not.toContain('aria-label="Progress"');
  });

  it('shows a first approval the chain records after its answer was lost', async () => {
    chain.limit = '15000000';
    const page = await live(
      settleWith(() => Promise.reject(new Error('lost'))),
      large(),
    );
    page.pick('refund');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain('No answer yet');
    const saved = await savedDesk(page.storage, page.sandbox);
    const items = saved?.view.items.map((item) => ({
      ...item,
      deposit: {
        ...item.deposit,
        decisions: [
          {
            approver: { kind: 'stellar', id: sandboxApprover.publicKey },
            choice: { kind: 'refund', burner: '0x1' },
            ledger: 1,
          },
        ],
      },
    }));
    chain.read = () => ({ view: { ...saved?.view, items }, strays: [], config: page.sandbox });
    await page.refresh?.();
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain('1 of 2 approvals');
    expect(page.card()).not.toContain('No answer yet');
  });

  it.each([
    ['an unmatched ID', '999', '15000000', false],
    ['an issued ID', '43', '15000000', true],
    ['a pair without a limit', '999', undefined, true],
    ['a limit above 2.00 USDC', '999', '30000000', true],
  ])('offers the 2.00 USDC switch only where two approvers are needed: %s', async (_name, id, limit, hidden) => {
    chain.limit = limit;
    const page = await live(never, exact());
    page.byId('test-payment-customer').value = id;
    page.byId('test-payment-customer').listeners.get('input')?.({});
    expect(page.byId('test-payment-two').hidden).toBe(hidden);
  });

  it('opens a deposit with no owner on the refund', async () => {
    const item = stray({ destination: SANDBOX_TREASURY, hookCustomerId: 999n, amount: 15_000_000n });
    const page = await live(never, item);
    expect(page.card()).toContain('No likely owner. Refund it.');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    chain.checks[0]?.answer({ ok: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain('Approve refund');
  });

  it.each([
    ['credit', '0.00 open unmatched, 8.00 held for customers'],
    ['refund', '0.00 open unmatched, 6.65 held for customers'],
  ])('counts a %s in the total before the next read shows it', async (kind, total) => {
    const fetchFn = settleWith(() =>
      Promise.resolve({ json: () => Promise.resolve({ ok: true, hash: 'c'.repeat(64) }) }),
    );
    const page = await live(fetchFn, exact());
    expect(page.balance.innerHTML).toContain('1.35 open unmatched, 6.65 held for customers');
    if (kind === 'refund') {
      chain.read = never;
      page.pick('refund');
    }
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    expect(page.balance.innerHTML).toContain(total);
  });

  const settledOk = () => Promise.resolve({ json: () => Promise.resolve({ ok: true, hash: 'c'.repeat(64) }) });
  const gate = (): { read: Promise<unknown>; end: (value: unknown) => void } => {
    let end: (value: unknown) => void = () => undefined;
    const read = new Promise((resolve) => {
      end = resolve;
    });
    return {
      read,
      end: (value) => {
        end(value);
      },
    };
  };

  it.each([
    ['still shows the deposit open', false, '0.00 open unmatched, 6.65 held for customers'],
    ['shows it settled', true, '0.00 open unmatched, 8.00 held for customers'],
  ])('corrects the total once when a read that %s ends during a refund', async (_name, settled, total) => {
    let finish: (value: unknown) => void = () => undefined;
    const page = await live(
      settleWith(() => new Promise((resolve) => (finish = resolve))),
      exact(),
    );
    const before = chain.read?.() as { view: DeskView };
    const open = gate();
    chain.read = () => open.read;
    void page.refresh?.();
    chain.read = never;
    page.pick('refund');
    await approve(page);
    const items = before.view.items.map((item) => (settled ? { ...item, status: 'refunded' } : item));
    open.end({ ...before, view: { ...before.view, items } });
    await vi.advanceTimersByTimeAsync(10);
    finish(await settledOk());
    await vi.advanceTimersByTimeAsync(10);
    expect(page.balance.innerHTML).toContain(total);
  });

  const reading = (answer: () => unknown): { count: number } => {
    const reads = { count: 0 };
    chain.read = () => {
      reads.count += 1;
      return answer();
    };
    return reads;
  };

  it('reads once more while an approved refund still shows the deposit open', async () => {
    const page = await live(settleWith(settledOk), exact());
    const before = chain.read?.();
    const reads = reading(() => before);
    page.pick('refund');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    expect(reads.count).toBe(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reads.count).toBe(2);
  });

  it('reads once more after an approval even when a node that is behind answers first', async () => {
    const page = await live(settleWith(settledOk), exact());
    const before = chain.read?.() as { view: DeskView };
    const reads: { count: number } = reading(() =>
      reads.count === 1 ? { ...before, view: { ...before.view, latestLedger: 1 } } : before,
    );
    page.pick('refund');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reads.count).toBe(3);
  });

  it('reads once more after a read from a node that is behind', async () => {
    const page = await live(never, exact());
    const before = chain.read?.() as { view: DeskView };
    const reads = reading(() => ({ ...before, view: { ...before.view, latestLedger: 1 } }));
    await page.refresh?.();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reads.count).toBe(2);
  });

  it('keeps the total of a later read when an older one arrives', async () => {
    const page = await live(never, exact());
    const before = chain.read?.() as { view: DeskView };
    chain.read = () => ({ ...before, view: { ...before.view, latestLedger: 1, items: [] } });
    const shown = page.balance.innerHTML;
    await page.refresh?.();
    await vi.advanceTimersByTimeAsync(10);
    expect(page.balance.innerHTML).toBe(shown);
  });

  it('shows the steps of a sent payment again after a reload, until 30 minutes have passed', async () => {
    vi.setSystemTime(1_797_336_000_000);
    const txHash = `0x${'ab'.repeat(32)}`;
    const fetchFn = (url?: string, init?: { body: string }): Promise<unknown> => {
      if (!url?.includes('test-payment')) return never();
      const body = init ? { txHash, customerId: '43', outcome: 'paid', amount: '1' } : { customerId: '43' };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    };
    const first = await live(fetchFn, exact());
    await first.openSend();
    first.submit();
    expect(first.byId('test-payment-cancel').textContent).toBe('Close');
    await vi.advanceTimersByTimeAsync(10);
    expect(first.byId('test-payment-cancel').textContent).toBe('Cancel');
    expect(first.sent).toHaveBeenCalledTimes(1);
    expect((await live(never, exact())).top.innerHTML).toContain(txHash);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect((await live(never, exact())).top.innerHTML).not.toContain(txHash);
  });

  it('draws once over several failed reads, then recovers', async () => {
    const page = await live(never, exact());
    const before = chain.read;
    chain.read = () => Promise.reject(new TypeError('fetch failed'));
    await page.refresh?.();
    expect(page.top.innerHTML).toContain('The live read failed');
    page.top.innerHTML = 'untouched';
    await page.refresh?.();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(page.top.innerHTML).toBe('untouched');
    chain.read = before;
    chain.noBalance = true;
    page.byId('sandbox-rest').innerHTML = 'untouched';
    await page.refresh?.();
    expect(page.byId('sandbox-rest').innerHTML).not.toBe('untouched');
    expect(page.top.innerHTML).toBe('untouched');
    chain.noBalance = false;
    await page.refresh?.();
    expect(page.recovered).toHaveBeenCalledTimes(1);
  });

  const availability = (refused?: object) => (url?: string) =>
    url?.includes('test-payment')
      ? Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ customerId: '443', ...(refused && { refused }) }),
        })
      : never();

  const full = { status: 409, error: 'Test mode already holds five open unmatched deposits.', retryAfter: 60 };
  const unknown = (page: ReturnType<typeof mount>): void => {
    page.byId('test-payment-customer').value = '999';
    page.byId('test-payment-customer').listeners.get('input')?.({});
  };

  it('turns Send into a way to the open deposit while Test mode holds five of them', async () => {
    const page = await live(availability(full), exact());
    const send = await page.openSend();
    unknown(page);
    expect(send.innerHTML).toBe('Go to open deposit');
    expect(send.disabled).toBe(false);
    page.submit();
    expect(page.sent).toHaveBeenCalledTimes(1);
    expect(page.byId('test-payment-dialog').open).toBe(false);
  });

  it('offers no way to the open deposit on another refusal', async () => {
    const used = { status: 429, error: 'The daily limit of test payments is used up.', retryAfter: 600 };
    const page = await live(availability(used), exact());
    const send = await page.openSend();
    unknown(page);
    expect(send.innerHTML).toBe('Send payment');
    expect(send.disabled).toBe(true);
    expect(page.byId('test-payment-wait').textContent).toContain('You can send in');
  });

  it('offers no way to the open deposit while a settlement is in progress', async () => {
    const page = await live(availability(full), exact());
    chain.read = never;
    page.pick('refund');
    await approve(page);
    const send = await page.openSend();
    unknown(page);
    expect(send.innerHTML).toBe('Send payment');
  });

  it('keeps Send off for a second after a countdown ends', async () => {
    let refused: object | undefined = { status: 429, error: 'Wait.', retryAfter: 3 };
    const page = await live((url?: string) => availability(refused)(url), exact());
    const send = await page.openSend();
    refused = undefined;
    await vi.advanceTimersByTimeAsync(3000);
    expect(send.innerHTML).toBe('Send payment');
    expect(send.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(send.disabled).toBe(false);
  });

  it('keeps Send when a payment can be sent', async () => {
    const page = await live(availability(), exact());
    const send = await page.openSend();
    expect(send.innerHTML).toBe('Send payment');
    expect(send.disabled).toBe(false);
  });

  it('says Checking on Send while the check runs', async () => {
    const page = await live(never, exact());
    const send = await page.openSend();
    expect(send.innerHTML).toContain('Checking');
    expect(send.innerHTML).toContain('spin');
    expect(send.disabled).toBe(true);
  });

  it('marks a wrong customer ID on the field and says what to type', async () => {
    const page = await live(availability(), exact());
    await page.openSend();
    const input = page.byId('test-payment-customer');
    const type = (text: string): void => {
      input.value = text;
      input.listeners.get('input')?.({});
    };
    type('abc');
    expect(input.dataset['aria-invalid']).toBe('true');
    expect(page.byId('test-payment-hint').className).toBe('hint bad');
    expect(page.byId('test-payment-hint').textContent).toBe('Use a whole number, such as 443.');
    type('43');
    expect(input.dataset['aria-invalid']).toBe('false');
    expect(page.byId('test-payment-hint').className).toBe('hint');
  });

  it('writes the dialog hint only when it changes', async () => {
    const page = await live(availability(), exact());
    await page.openSend();
    const hint = page.byId('test-payment-hint');
    let text = hint.textContent;
    let writes = 0;
    Object.defineProperty(hint, 'textContent', {
      get: () => text,
      set: (next: string) => {
        text = next;
        writes += 1;
      },
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(writes).toBe(0);
  });

  it('shows the steps and no second button once Approve is pressed', async () => {
    const page = await live(never, exact());
    await approve(page);
    expect(page.card()).toContain('aria-label="Progress"');
    expect(page.card()).not.toContain('data-a="approve"');
  });

  it('ignores a late check answer for a choice no longer picked', async () => {
    const page = await live(never, exact());
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    page.pick('refund');
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
    chain.checks[1]?.answer({ ok: true });
    await vi.advanceTimersByTimeAsync(10);
    const before = page.card();
    chain.checks[0]?.answer(failed);
    await vi.advanceTimersByTimeAsync(10);
    expect(chain.checks.map((c) => c.kind)).toEqual(['credit', 'refund']);
    expect(page.card()).toBe(before);
  });

  it('lists the other waiting deposits as rows that open', async () => {
    const other = stray({ txHash: '1'.repeat(64), destination: SANDBOX_TREASURY });
    const page = await live(never, other, exact());
    expect(page.rest.innerHTML).toContain(`data-open="${'1'.repeat(64)}"`);
    const row = new FakeElement();
    row.dataset = { open: '1'.repeat(64) };
    page.desk.listeners.get('click')?.({ target: row });
    expect(page.rest.innerHTML).toContain(`data-open="${stray().deposit.txHash}"`);
  });
});

describe('Test mode on saved data', () => {
  afterEach(() => {
    chain.read = undefined;
    chain.unsaved = false;
  });

  it('keeps the room of the saved note once the read is live', async () => {
    vi.useFakeTimers();
    const page = await live(never, large());
    await vi.advanceTimersByTimeAsync(10);
    expect(page.balance.innerHTML).toContain('<div class="kpi-c off">');
    expect(page.balance.innerHTML).not.toContain('role="status"');
  });

  it('marks the balance and offers no decision while the live read runs', async () => {
    const page = mount(never);
    await vi.waitFor(() => {
      expect(page.balance.innerHTML).toContain('<div class="kpi-c">');
    });
    expect(page.balance.innerHTML).toContain('Updating.');
    expect(page.balance.innerHTML).toContain('As of');
    expect(page.top.innerHTML).not.toContain('Saved data');
    expect(page.card()).toContain('Showing saved data. Approving needs a live connection.');
  });

  it('gives the approve button back once an unanswered transaction can no longer land', async () => {
    vi.useFakeTimers();
    const page = await live(() => Promise.reject(new TypeError('fetch failed')));
    page.pick('refund');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain('do not approve it again');
    expect(page.card()).toContain('aria-disabled="true"');
    await vi.advanceTimersByTimeAsync((SENT_HOLD_SECONDS + 2) * 1000);
    expect(page.card()).not.toContain('do not approve it again');
    expect(page.rest.innerHTML).toContain(LAPSED_HTML);
  });

  it('takes the approve button away when a later read fails', async () => {
    vi.useFakeTimers();
    const page = await live(never, exact());
    expect(page.card()).not.toContain('Approving needs a live connection.');
    chain.read = () => Promise.reject(new TypeError('fetch failed'));
    await page.refresh?.();
    expect(page.card()).toContain('Showing saved data. Approving needs a live connection.');
  });

  it('offers a decision again a while after the Test mode key could not sign', async () => {
    vi.useFakeTimers();
    const answer = { ok: false, message: 'Account not found: GABC' };
    let reply = never;
    const page = await live(() => reply(), exact());
    reply = () => {
      reply = never;
      return Promise.resolve(new Response(JSON.stringify(answer)));
    };
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain('Test mode cannot settle anything right now.');
    await vi.advanceTimersByTimeAsync((SENT_HOLD_SECONDS + 2) * 1000);
    expect(page.card()).not.toContain('Test mode cannot settle anything right now.');
  });

  it.each([
    [true, 'Test mode data did not load'],
    [false, 'Test mode needs a connection'],
  ])('says so when nothing is saved and recovers by itself, online %s', async (online, title) => {
    vi.useFakeTimers();
    net.onLine = online;
    const open: { read?: unknown } = {};
    chain.read = () => Promise.reject(new TypeError('fetch failed'));
    chain.unsaved = true;
    const page = mount(never);
    await vi.advanceTimersByTimeAsync(10);
    expect(page.top.innerHTML).toContain(title);
    expect(page.top.innerHTML).toContain('data-retry');
    open.read = { view: { items: [], deposits: [], treasury: SANDBOX_TREASURY }, strays: [], config: page.sandbox };
    chain.read = () => open.read;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(page.top.innerHTML).not.toContain(title);
    expect(page.recovered).toHaveBeenCalledTimes(1);
  });

  const recorded =
    /Recorded run: <a href="#unmatched\/([0-9a-f]{64})">1\.10 USDC for unknown ID 443, credited to customer 43 on 21 Dec<\/a> \(main treasury\)\./;

  it('links a recorded run, settled in the embedded data, when the data did not load', async () => {
    vi.useFakeTimers();
    chain.read = () => Promise.reject(new TypeError('fetch failed'));
    chain.unsaved = true;
    const page = mount(never);
    await vi.advanceTimersByTimeAsync(10);
    const hash = recorded.exec(page.top.innerHTML)?.[1];
    const run = parseDeposits(snapshotJson).find((deposit) => deposit.txHash === hash);
    expect(run?.chain?.settled?.kind).toBe('credit');
  });

  it('links a recorded run when nothing waits', async () => {
    vi.useFakeTimers();
    const open: { read?: unknown } = {};
    chain.read = () => open.read;
    const page = mount(never);
    open.read = { view: { items: [], deposits: [], treasury: SANDBOX_TREASURY }, strays: [], config: page.sandbox };
    await vi.advanceTimersByTimeAsync(10);
    expect(page.rest.innerHTML).toMatch(recorded);
  });

  it('keeps the failure notice and the balance mark when a choice is picked', async () => {
    const page = mount(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
    await vi.waitFor(() => {
      expect(page.top.innerHTML).toContain('The live read failed');
    }, 5000);
    page.pick('refund');
    expect(page.top.innerHTML).toContain('The live read failed');
    expect(page.balance.innerHTML).toContain('As of');
  });
});

describe('a card the visitor is looking at', () => {
  const NOW = 1_797_336_000;
  const burn = `0x${'ab'.repeat(32)}`;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW * 1000);
  });
  afterEach(() => {
    chain.read = undefined;
    chain.limit = undefined;
    chain.checks.length = 0;
  });

  const deposit = (digit: string, ledgerTime: number) =>
    stray({ destination: SANDBOX_TREASURY, txHash: digit.repeat(64), hookCustomerId: 999n, ledgerTime });
  const older = deposit('1', NOW - 3600);
  const mine = deposit('2', NOW + 60);
  const theirs = deposit('3', NOW + 60);

  const service = (url?: string, init?: { body: string }): Promise<unknown> => {
    if (!url?.includes('test-payment')) return new Promise(() => undefined);
    const body = init?.body
      ? { txHash: burn, customerId: '999', outcome: 'stray', amount: '1' }
      : { customerId: '999', left: 1 };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  };

  async function reading(...first: (typeof older)[]) {
    const page = await live(service, ...first);
    const before = chain.read?.() as { view: DeskView };
    const arrive = async (...items: (typeof older)[]): Promise<void> => {
      const view = { ...before.view, items, deposits: items.map((item) => item.deposit) };
      chain.read = () => ({ ...before, view });
      await page.refresh?.();
      await vi.advanceTimersByTimeAsync(10);
    };
    return { page, arrive };
  }

  async function send(page: ReturnType<typeof mount>): Promise<void> {
    await page.openSend();
    page.submit();
    await vi.advanceTimersByTimeAsync(10);
  }

  const click = (page: ReturnType<typeof mount>, dataset: Record<string, string>): void => {
    const button = new FakeElement();
    button.dataset = dataset;
    page.desk.listeners.get('click')?.({ target: button });
  };
  const cardShown = (page: ReturnType<typeof mount>): boolean => !page.byId('sandbox-card').hidden;

  const travelling = (hash: string, amount: string) => ({
    hash,
    chain: 'ethereum-sepolia',
    id: '999',
    amount,
    sentAt: NOW,
  });
  const remembered = (marks: string[], ...pending: ReturnType<typeof travelling>[]): void => {
    tab.set('inflowtrace.test-payments', JSON.stringify([...marks, ...pending]));
    tab.set('inflowtrace.test-marks', JSON.stringify(marks));
  };

  it('keeps the mark of an arrival over a later read and a reload', async () => {
    remembered([], travelling(burn, '1'));
    const first = await reading(older);
    await first.arrive(older, mine);
    await first.arrive(older, mine);
    const again = await live(service, older, mine);
    expect(again.rest.innerHTML + again.top.innerHTML).toContain('Your test payment');
  });

  it('empties the spoken arrival once the deposit is settled, so an equal one is said again', async () => {
    remembered([], travelling(burn, '1'));
    const { page, arrive } = await reading(older);
    await arrive(mine);
    expect(page.byId('sandbox-said').innerHTML).toContain('Unmatched:');
    await arrive(settledNow(mine));
    expect(page.byId('sandbox-said').innerHTML).toBe('');
  });

  it('goes to another deposit after the visitor credits their own payment', async () => {
    remembered([mine.deposit.txHash]);
    const page = await live(settling({ ok: true, hash: 'c'.repeat(64) }), mine, older);
    chain.read = () => new Promise(() => undefined);
    expect(page.card()).toContain(mine.deposit.txHash);
    page.pick('credit:7');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    click(page, { next: '' });
    expect(page.card()).toContain(older.deposit.txHash);
    expect(page.card()).not.toContain(mine.deposit.txHash);
  });

  it('keeps a finished card and offers the next deposit when a read brings one', async () => {
    const page = await live(settling({ ok: true, hash: 'c'.repeat(64) }), older);
    const over = (): string | undefined => page.byId('sandbox-card').dataset['over'];
    const before = chain.read?.() as { view: DeskView };
    expect(over()).toBe('false');
    page.pick('credit:7');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    expect(over()).toBe('true');
    const items = [settledNow(older), theirs];
    chain.read = () => ({ ...before, view: { ...before.view, items, deposits: items.map((item) => item.deposit) } });
    await page.refresh?.();
    await vi.advanceTimersByTimeAsync(10);
    expect(page.card()).toContain(older.deposit.txHash);
    expect(page.card()).toContain('Show next deposit');
    expect(page.rest.innerHTML).toContain(`data-open="${theirs.deposit.txHash}"`);
  });

  it('drops the unknown result and the lapsed line once a read shows the deposit settled', async () => {
    const page = await live(
      settleWith(() => Promise.reject(new Error('lost'))),
      older,
    );
    const before = chain.read?.() as { view: DeskView };
    page.pick('refund');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    const done = settledNow(older);
    chain.read = () => ({ ...before, view: { ...before.view, items: [done], deposits: [done.deposit] } });
    await page.refresh?.();
    await vi.advanceTimersByTimeAsync(200_000);
    await page.refresh?.();
    await vi.advanceTimersByTimeAsync(10);
    const shown = page.card() + page.rest.innerHTML;
    expect(shown).toContain('Settled');
    expect(shown).not.toContain('No answer yet');
    expect(shown).not.toContain('result is unknown');
    expect(shown).not.toContain('can no longer go through');
  });

  it('keeps a card picked on the saved copy when the first live read lands', async () => {
    const reads: ((value: unknown) => void)[] = [];
    chain.read = () => new Promise((resolve) => reads.push(resolve));
    const page = mount(service, older);
    const saved = await savedDesk(page.storage, page.sandbox);
    await vi.advanceTimersByTimeAsync(10);
    page.pick('refund');
    const newer = deposit('4', NOW - 60);
    const items = [newer, older];
    const view = { ...saved?.view, items, deposits: items.map((item) => item.deposit) };
    for (const resolve of reads) resolve({ view, strays: [], config: page.sandbox });
    await vi.advanceTimersByTimeAsync(10);
    expect(page.rest.innerHTML).toContain(`data-open="${newer.deposit.txHash}"`);
    expect(page.card()).toContain(older.deposit.txHash);
  });

  it('keeps their untouched card when their next payment lands', async () => {
    remembered([older.deposit.txHash], travelling(burn, '1'));
    const { page, arrive } = await reading(older);
    click(page, {});
    await arrive(older, mine);
    expect(page.card()).toContain(older.deposit.txHash);
    expect(page.rest.innerHTML).toContain(`data-open="${mine.deposit.txHash}"`);
  });

  it('folds older deposits into rows while the payment travels, then opens the arrival as theirs', async () => {
    const { page, arrive } = await reading(older);
    expect(cardShown(page)).toBe(true);
    const focus = vi.fn();
    page.top.holds(`[data-pending="${burn}"]`, new FakeElement()).focus = focus;
    await send(page);
    expect(focus).toHaveBeenCalled();
    expect(cardShown(page)).toBe(false);
    expect(page.rest.innerHTML).toContain('1 other deposit is waiting');
    expect(page.rest.innerHTML).toContain(`data-open="${older.deposit.txHash}"`);
    await arrive(older, mine);
    expect(cardShown(page)).toBe(true);
    expect(page.top.innerHTML).toContain('Your test payment');
    expect(page.rest.innerHTML).toContain(`data-open="${older.deposit.txHash}"`);
    expect(page.rest.innerHTML).not.toContain('other deposit is waiting');
  });

  it('keeps a card the visitor opened and lists their arrival as a row', async () => {
    const { page, arrive } = await reading(older);
    click(page, { open: older.deposit.txHash });
    await send(page);
    expect(cardShown(page)).toBe(true);
    await arrive(older, mine);
    expect(page.top.innerHTML).not.toContain('Your test payment');
    expect(page.rest.innerHTML).toContain(`data-open="${mine.deposit.txHash}"`);
    expect(page.rest.innerHTML).toContain('<b>Your test payment</b>');
    click(page, { open: mine.deposit.txHash });
    expect(page.top.innerHTML).toContain('Your test payment');
  });

  it('lists an arrival that is not theirs as a row', async () => {
    const { page, arrive } = await reading(older);
    await arrive(older, theirs);
    expect(page.rest.innerHTML).toContain(`data-open="${theirs.deposit.txHash}"`);
    expect(page.rest.innerHTML).not.toContain(`data-open="${older.deposit.txHash}"`);
    expect(page.rest.innerHTML).not.toContain('Your test payment');
  });

  it('says how many payments are left today', async () => {
    const { page } = await reading(older);
    await page.openSend();
    expect(page.byId('test-payment-left').textContent).toBe(
      'Each internet connection can send 2 test payments a day. 1 left today.',
    );
  });

  it('waits 30 seconds for the check, says so and offers another try after 10', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => {
        controller.abort();
      }, ms);
      return controller.signal;
    });
    let asked = 0;
    const page = await live((url?: string, init?: { signal?: AbortSignal }) => {
      if (!url?.includes('test-payment')) return new Promise(() => undefined);
      asked += 1;
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
        setTimeout(() => {
          resolve({ ok: true, json: () => Promise.resolve({ customerId: '999', left: 2 }) });
        }, 17_000);
      });
    }, older);
    await page.openSend();
    const note = page.byId('test-payment-refused');
    expect(note.innerHTML).toContain('Checking whether');
    await vi.advanceTimersByTimeAsync(4000);
    expect(note.innerHTML).toContain('Still checking. This can take half a minute.');
    expect(note.innerHTML).not.toContain('Try again');
    await vi.advanceTimersByTimeAsync(13_000);
    expect(note.innerHTML).toBe('');
    expect(asked).toBe(1);
  });

  it('keeps the focus in the dialog when Try again is pressed', async () => {
    const page = await live(() => new Promise(() => undefined), older);
    await page.openSend();
    await vi.advanceTimersByTimeAsync(10_000);
    const note = page.byId('test-payment-refused');
    const focus = vi.fn();
    page.byId('test-payment-customer').focus = focus;
    note.contains = () => true;
    note.listeners.get('click')?.({ target: new FakeElement() });
    expect(focus).toHaveBeenCalled();
    expect(note.innerHTML).toContain('Checking whether');
  });

  it.each([
    ['the daily limit', 2, { status: 429, error: 'The daily limit of test payments is used up.' }, ''],
    ['nothing', 0, undefined, 'Each internet connection can send 2 test payments a day. 0 left today.'],
  ])('shows the count only when no refusal is shown: %s', async (_name, left, refused, words) => {
    const page = await live((url?: string) => {
      if (!url?.includes('test-payment')) return new Promise(() => undefined);
      const body = { customerId: '999', left, ...(refused && { refused }) };
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
    }, older);
    await page.openSend();
    expect(page.byId('test-payment-left').textContent).toBe(words);
  });

  it('reads the webhook list again when its summary is clicked', async () => {
    let reads = 0;
    const page = await live((url?: string) => {
      if (url?.includes('webhook')) reads += 1;
      return new Promise(() => undefined);
    }, older);
    const before = reads;
    const on = (match: string): void => {
      const target = new FakeElement();
      target.closest = (selector) => (selector === match ? target : null);
      page.desk.listeners.get('click')?.({ target });
    };
    on('button');
    expect(reads).toBe(before);
    on('#deliveries > summary');
    expect(reads).toBe(before + 1);
  });

  const settledNow = ({ deposit: { txHash, ledgerTime } }: typeof older) =>
    stray(
      { destination: SANDBOX_TREASURY, txHash, hookCustomerId: 999n, ledgerTime },
      { kind: 'refund', txHash: 'e'.repeat(64), at: NOW },
    );
  const other = deposit('4', NOW - 7200);

  it('keeps a card settled elsewhere in place until the next one is asked for', async () => {
    const { page, arrive } = await reading(older, other);
    await arrive(settledNow(older), other);
    expect(page.card()).toContain('Already settled');
    expect(page.card()).not.toContain('data-a="approve"');
    expect(page.card()).toContain('data-next');
    expect(page.rest.innerHTML).toContain(`data-open="${other.deposit.txHash}"`);
    click(page, { next: '' });
    expect(page.card()).not.toContain('Already settled');
    expect(page.rest.innerHTML).not.toContain(`data-open="${other.deposit.txHash}"`);
    expect(page.card()).not.toContain('data-next');
  });

  it('offers no next deposit when no other one waits', async () => {
    const { page, arrive } = await reading(older);
    await arrive(settledNow(older));
    expect(page.card()).toContain('Already settled');
    expect(page.card() + page.rest.innerHTML).not.toContain('data-next');
  });

  const settling = (answer: unknown) => (url?: string, init?: { body: string }) => {
    if (url?.includes('refund-leg')) return Promise.resolve(new Response('{}', { status: 500 }));
    if (url?.includes('settle')) return Promise.resolve({ json: () => Promise.resolve(answer) });
    return service(url, init);
  };

  it.each([
    ['another pick', undefined],
    ['a first approval', { ok: false, message: RECORDED }],
    ['a failure', { ok: false, message: 'The settlement was refused.' }],
  ])('does not fold away a card after %s when a payment is sent', async (_name, answer) => {
    chain.limit = '1';
    const page = await live(settling(answer), older);
    page.pick('refund');
    if (answer) await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    await send(page);
    expect(cardShown(page)).toBe(true);
  });

  async function counting(route: string, ...items: (typeof older)[]) {
    let calls = 0;
    const base = settling({ ok: true, hash: 'c'.repeat(64) });
    const page = await live(
      (url?: string, init?: { body: string }) => {
        if (url?.includes(route)) calls += 1;
        return base(url, init);
      },
      ...items,
    );
    chain.read = () => new Promise(() => undefined);
    return { page, asked: () => calls };
  }

  async function refundApproved(...more: (typeof older)[]) {
    const { page, asked } = await counting('refund-leg', older, ...more);
    page.pick('refund');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    return { page, asked };
  }

  it('says Refund sent with no running clock when the arrival cannot be seen', async () => {
    const { page } = await refundApproved();
    expect(page.card()).toContain('Refund sent</span>');
    expect(page.card()).toContain('Arrival not confirmed yet');
    expect(page.card()).not.toContain('Sending refund');
    expect(page.card()).not.toContain('data-clock');
  });

  it('asks about a refund again when the tab is shown again', async () => {
    const { page, asked } = await refundApproved();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const before = asked();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked()).toBe(before);
    shownAgain();
    await vi.advanceTimersByTimeAsync(10);
    expect(asked()).toBe(before + 1);
    expect(cardShown(page)).toBe(true);
  });

  it('leaves a finished card up until the next one is asked for', async () => {
    const page = await live(settling({ ok: true, hash: 'c'.repeat(64) }), older, other);
    chain.read = () => new Promise(() => undefined);
    page.pick('credit:7');
    await approve(page);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(page.card()).toContain('data-next');
    expect(page.rest.innerHTML).toContain(`data-open="${other.deposit.txHash}"`);
  });

  it('takes no Approve press for half a second after the next deposit is shown', async () => {
    const { page, asked } = await counting('settle', older, other);
    page.pick('credit:7');
    await approve(page);
    await vi.advanceTimersByTimeAsync(10);
    click(page, { next: '' });
    page.pick('refund');
    await approve(page);
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    page.press('approve');
    await vi.advanceTimersByTimeAsync(10);
    expect(asked()).toBe(2);
  });

  it('focuses the block in transit once and leaves the page alone while its clock runs', async () => {
    const { page, arrive } = await reading(older);
    const focus = vi.fn();
    page.top.holds(`[data-pending="${burn}"]`, new FakeElement()).focus = focus;
    await send(page);
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    Object.assign(document, { activeElement: { dataset: { pending: burn } } });
    await vi.advanceTimersByTimeAsync(5000);
    await arrive(older);
    expect(focus).toHaveBeenCalledTimes(1);
    const taken = vi.fn(() => null);
    page.byId('sandbox-card').querySelector = taken;
    await arrive(older, mine);
    expect(taken).toHaveBeenCalledWith('[data-f="amount"]');
  });

  it('still marks the arrival as theirs after a reload', async () => {
    const first = await reading(older);
    await send(first.page);
    await first.arrive(older, mine);
    const again = await live(service, older, mine);
    expect(again.rest.innerHTML + again.top.innerHTML).toContain('Your test payment');
  });

  const refunded = (n: number) =>
    stray(
      { destination: SANDBOX_TREASURY, txHash: n.toString(16).padStart(64, '0') },
      { kind: 'refund', txHash: n.toString(16).padStart(64, 'f'), at: NOW - 60 - n },
    );
  const rows = (html: string): number => html.split('data-hist=').length - 1;

  it('opens older rows ten at a time', async () => {
    const all = Array.from({ length: 15 }, (_, n) => refunded(n + 1));
    const page = await live(never, ...all);
    expect(rows(page.rest.innerHTML)).toBe(3);
    click(page, { more: '' });
    expect(rows(page.rest.innerHTML)).toBe(13);
    click(page, { more: '' });
    expect(rows(page.rest.innerHTML)).toBe(15);
    expect(page.rest.innerHTML).not.toContain('Show more');
  });

  it.each([
    ['not seen yet', 404, {}, 'Refund sent'],
    ['seen', 200, { chain: 'ethereum-sepolia' }, 'Refunded'],
    ['unreadable', 500, {}, 'Refund sent'],
  ])('after a reload calls a refund whose arrival is %s by its state', async (_name, status, body, words) => {
    const page = await live(
      (url?: string) =>
        url?.includes('refund-leg') ? Promise.resolve(new Response(JSON.stringify(body), { status })) : never(),
      refunded(1),
    );
    expect(page.rest.innerHTML).toContain(`${words}</span>`);
  });
});

describe('the Send test payment dialog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  const answering = (body: object) => (): Promise<unknown> =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });

  const routed = (route: { answer: () => Promise<unknown> }) => (url?: string) =>
    url?.includes('test-payment') ? route.answer() : never();

  it('opens from the button of the empty state', async () => {
    const page = await live(never, exact());
    const button = new FakeElement();
    button.dataset = { trySend: '' };
    page.desk.listeners.get('click')?.({ target: button });
    expect(page.byId('test-payment-dialog').open).toBe(true);
  });

  it('leaves the ID empty until the check names one, so nothing is swapped', async () => {
    const route = { answer: never };
    const page = await live(routed(route), exact());
    await page.openSend();
    expect(page.byId('test-payment-customer').value).toBe('');
    expect(page.byId('test-payment-amount').textContent).toBe('');
    expect(page.byId('test-payment-hint').textContent).toBe('');
    route.answer = answering({ customerId: '999' });
    await page.openSend();
    expect(page.byId('test-payment-customer').value).toBe('999');
    expect(page.byId('test-payment-amount').textContent).toContain('1.00 USDC');
    route.answer = answering({ customerId: '443' });
    await page.openSend();
    expect(page.byId('test-payment-customer').value).toBe('999');
  });

  it('never writes over what the visitor typed', async () => {
    const route = { answer: never };
    const page = await live(routed(route), exact());
    await page.openSend();
    const input = page.byId('test-payment-customer');
    input.value = '';
    input.listeners.get('input')?.({});
    route.answer = answering({ customerId: '999' });
    await page.openSend();
    expect(input.value).toBe('');
  });

  it('says a known wait as soon as it opens again', async () => {
    const used = { status: 429, error: 'One was just sent.', retryAfter: 600 };
    const route = { answer: answering({ customerId: '443', refused: used }) };
    const page = await live(routed(route), exact());
    await page.openSend();
    route.answer = never;
    const send = await page.openSend();
    expect(page.byId('test-payment-refused').innerHTML).toContain('One was just sent.');
    expect(page.byId('test-payment-refused').innerHTML).toContain('Settle the open deposit in Test mode');
    expect(page.byId('test-payment-wait').textContent).toContain('You can send in');
    expect(send.disabled).toBe(true);
  });
});
