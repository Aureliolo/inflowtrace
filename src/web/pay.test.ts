import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeElement as BaseElement, config, fakeStorage } from './testing.ts';

const hold = vi.hoisted(() => ({
  requests: [] as string[],
  burn: undefined as
    | {
        onStep?: (step: 'approve' | 'burn', hash: string) => void;
        onAllowance?: (enough: boolean) => void;
        onBurnRequest?: () => void;
      }
    | undefined,
  refuseBurn: undefined as ((error: unknown) => void) | undefined,
  signed: undefined as ((signed: { hash: string; expires: number }) => void) | undefined,
  offline: false,
  offlineOn: undefined as string | undefined,
  gate: undefined as Promise<void> | undefined,
  release: undefined as (() => void) | undefined,
  hangConnect: false,
  hangFreighter: false,
  answerStellar: undefined as ((account: string) => void) | undefined,
  contract: undefined as Promise<boolean> | undefined,
  connects: 0,
  phone: false,
  touch: false,
  balance: undefined as bigint | Promise<bigint> | undefined,
  progress: undefined as object | undefined,
  source: 'pending',
  sourceGate: undefined as Promise<void> | undefined,
  bill: undefined as { reference: string; date?: string } | undefined,
  billRead: undefined as Promise<undefined> | undefined,
  answer: undefined as ((account: string) => void) | undefined,
  refuse: undefined as ((error: unknown) => void) | undefined,
  rejectStellar: undefined as ((error: unknown) => void) | undefined,
}));

vi.mock('@stellar/freighter-api', () => ({}));
vi.mock('./wallet.ts', () => ({
  connect: () => {
    hold.connects += 1;
    return hold.hangConnect
      ? new Promise<string>((ok, no) => {
          hold.answer = ok;
          hold.refuse = no;
        })
      : Promise.resolve('0x' + '22'.repeat(20));
  },
  isContract: () => hold.contract ?? Promise.resolve(false),
  useChain: () => Promise.resolve(),
}));
vi.mock('../burn/fee.ts', async (original) => ({
  ...(await original<object>()),
  fetchFastFeeBps: () => Promise.reject(new Error('no fee')),
}));
vi.mock('../burn/send.ts', async (original) => ({
  ...(await original<object>()),
  submitBurn: (_call: unknown, _account: unknown, options: typeof hold.burn) => {
    hold.requests.push('burn');
    hold.burn = options;
    return new Promise((_ok, no) => {
      hold.refuseBurn = no;
    });
  },
}));
vi.mock('./pay-stellar.ts', async (original) => ({
  ...(await original<object>()),
  connectFreighter: () =>
    hold.hangFreighter
      ? new Promise<string>((ok) => {
          hold.answerStellar = ok;
        })
      : Promise.resolve('G' + 'A'.repeat(55)),
  payViaReceiver: (_f: unknown, _t: unknown, _s: unknown, onSigned: typeof hold.signed) => {
    hold.requests.push('stellar');
    hold.signed = onSigned;
    return new Promise((_ok, no) => {
      hold.rejectStellar = no;
    });
  },
}));
vi.mock('./pay-paid.ts', () => ({ alreadyPaid: () => hold.billRead ?? Promise.resolve(hold.bill) }));
vi.mock('./pay-follow.ts', () => ({
  readsOf: () => ({
    latestLedger: () => Promise.resolve(100),
    source: () => (hold.sourceGate ?? Promise.resolve()).then(() => ({ state: hold.source })),
  }),
  walletNonce: () => Promise.resolve(undefined),
  walletBalance: () => Promise.resolve(hold.balance),
  pollOnce: (_reads: unknown, want: { burn?: bigint; network: string }, previous: object | undefined) =>
    (hold.gate ?? Promise.resolve()).then(() =>
      hold.offline && (hold.offlineOn === undefined || hold.offlineOn === want.network)
        ? undefined
        : {
            session: { openedAt: 1, held: 0n, base: 0n, ledger: 100, ...previous },
            progress:
              hold.progress ?? (want.burn === undefined ? { stage: 'waiting' } : { stage: 'sent', sent: want.burn }),
          },
    ),
}));

class Label extends BaseElement {
  override get innerHTML(): string {
    return this.textContent;
  }
  override set innerHTML(html: string) {
    this.textContent = html;
  }
}

class FakeElement extends BaseElement {
  readonly label = this.holds('span', new Label());
  constructor(dataset: Record<string, string>) {
    super();
    this.dataset = dataset;
    this.textContent = 'Check now';
    this.label.textContent = 'Copy';
  }
  closest(selector: string): FakeElement | null {
    const name = /\[data-(\w+)\]/.exec(selector)?.[1];
    return name !== undefined && this.dataset[name] !== undefined ? this : null;
  }
}

const customerId = config.deployments.customerIds?.[0] ?? '';
const store = new Map<string, string>();

interface Tab {
  page: () => string;
  press: (dataset: Record<string, string>, target?: FakeElement) => Promise<FakeElement>;
  wait: (ms: number) => Promise<void>;
  said: { textContent: string };
  storage: () => Promise<void>;
  arrow: (key: 'ArrowLeft' | 'ArrowRight') => Promise<void>;
  dispatch: (name: string) => void;
}

async function boot(search = `?id=${customerId}&amount=2`, referrer = ''): Promise<Tab> {
  const listeners = new Map<string, (event: unknown) => void>();
  const documentListeners = new Map<string, (event: unknown) => void>();
  const windowListeners = new Map<string, (event: unknown) => void>();
  const app = {
    innerHTML: '',
    addEventListener: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn),
    contains: () => false,
    querySelectorAll: (selector: string) =>
      selector.startsWith('.sh h2')
        ? [...app.innerHTML.matchAll(/<h2>(.*?)<\/h2>/g)].map(([, text = '']) => ({ textContent: text }))
        : [],
  };
  const said = { textContent: '' };
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('location', { search, hostname: 'inflowtrace.paradisia.ch' });
  vi.stubGlobal('history', { length: 2 });
  vi.stubGlobal('localStorage', fakeStorage(store));
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('pointer') ? hold.touch : hold.phone;
    },
    addEventListener: (_name: string, fn: (event: unknown) => void) => windowListeners.set(query, fn),
  }));
  vi.stubGlobal('document', {
    title: '',
    referrer,
    activeElement: null,
    documentElement: { dataset: {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (name: string, fn: (event: unknown) => void) => {
      const earlier = documentListeners.get(name);
      documentListeners.set(name, (event) => {
        earlier?.(event);
        fn(event);
      });
    },
    getElementById: (id: string) => (id === 'app' ? app : id === 'said' ? said : null),
  });
  vi.stubGlobal('window', {
    ethereum: {},
    addEventListener: (name: string, fn: (event: unknown) => void) => windowListeners.set(name, fn),
    setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id: number) => {
      globalThis.clearTimeout(id);
    },
  });
  vi.resetModules();
  await import('./pay.ts');
  const wait = async (ms: number): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms);
  };
  const press = async (dataset: Record<string, string>, target = new FakeElement(dataset)): Promise<FakeElement> => {
    listeners.get('click')?.({ target, preventDefault: () => undefined });
    documentListeners.get('click')?.({ target });
    await wait(0);
    return target;
  };
  await wait(0);
  const storage = async (): Promise<void> => {
    windowListeners.get('storage')?.({ key: [...store.keys()].find((name) => name.startsWith('inflowtrace-pay:')) });
    await wait(0);
  };
  const dispatch = (name: string): void => windowListeners.get(name)?.({});
  const arrow = async (key: string): Promise<void> => {
    const target = Object.assign(new FakeElement({}), { getAttribute: () => 'tab' });
    listeners.get('keydown')?.({ key, target });
    await wait(0);
  };
  return { page: () => app.innerHTML, press, wait, said, storage, arrow, dispatch };
}

async function connected(network?: string): Promise<Tab> {
  const page = await boot();
  if (network) await page.press({ net: network });
  await page.press({ method: 'wallet' });
  await page.press({ act: 'connect' });
  return page;
}

async function openRequest(network?: string): Promise<Tab> {
  const page = await connected(network);
  await page.press({ act: 'pay' });
  return page;
}

const openEvmRequest = (): Promise<Tab> => openRequest();

beforeEach(() => {
  vi.useFakeTimers();
  store.clear();
  hold.requests = [];
  hold.burn = undefined;
  hold.signed = undefined;
  hold.offline = false;
  hold.offlineOn = undefined;
  hold.gate = undefined;
  hold.release = undefined;
  hold.hangConnect = false;
  hold.hangFreighter = false;
  hold.answerStellar = undefined;
  hold.contract = undefined;
  hold.connects = 0;
  hold.answer = undefined;
  hold.refuse = undefined;
  hold.rejectStellar = undefined;
  hold.progress = undefined;
  hold.balance = undefined;
  hold.source = 'pending';
  hold.sourceGate = undefined;
  hold.bill = undefined;
  hold.billRead = undefined;
});

afterEach(() => {
  vi.useRealTimers();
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
    expect(html).toContain('Cannot check right now.');
    expect(html.indexOf('Cannot check right now')).toBeLessThan(html.indexOf('Confirm the request in your wallet'));
  });

  it('keeps the picker and the address on screen when the check fails, and scopes the failure to its network', async () => {
    const page = await boot();
    hold.offline = true;
    hold.offlineOn = 'ethereum-sepolia';
    await page.wait(10_000);
    expect(page.page()).toContain('Cannot check right now.');
    expect(page.page()).not.toContain('Waiting for payment');
    expect(page.page()).toContain('aria-label="Copy address"');
    await page.press({ net: 'base-sepolia' });
    await page.wait(0);
    expect(page.page()).toContain('Waiting for payment');
    expect(page.page()).not.toContain('Cannot check right now');
    await page.press({ net: 'ethereum-sepolia' });
    expect(page.page()).toContain('Cannot check right now.');
  });

  it('shows the fee cap once the rate cannot be read, never Calculating for good', async () => {
    const page = await boot();
    await page.wait(0);
    expect(page.page()).toContain(
      '<dt>Transfer fee</dt><dd>Up to 0.002 USDC (the maximum, the current rate could not be read)</dd>',
    );
    expect(page.page()).toContain(
      'Up to 0.002 USDC fee from your payment (the maximum, the current rate could not be read), under 5 min',
    );
    expect(page.page()).not.toContain('Calculating');
  });

  it('offers the Back arrow only when the page was reached from another page', async () => {
    expect((await boot()).page()).not.toContain('data-back');
    expect((await boot(undefined, 'https://shop.example/cart')).page()).toContain('data-back');
  });

  it('shows the demo checkout, not an error, for a link with no id and no amount', async () => {
    const page = await boot('');
    expect(page.page()).toContain('Demo business checkout');
    expect(page.page()).not.toContain('This payment link does not work');
  });

  it('says what is wrong with a link that carries an amount', async () => {
    const page = await boot('?id=999999&amount=2');
    expect(page.page()).toContain('No customer has the ID in the link.');
  });

  it('never links to the return address from the invalid page', async () => {
    const page = await boot(
      '?id=999999&amount=2&return=' + encodeURIComponent('https://inflowtrace.paradisia.ch/done'),
    );
    expect(page.page()).toContain('This payment link does not work');
    expect(page.page()).not.toContain('inflowtrace.paradisia.ch');
  });

  it('opens every network on Scan or copy, Stellar included', async () => {
    const page = await boot();
    expect(page.page()).toContain('data-method="scan" aria-selected="true"');
    await page.press({ net: 'stellar' });
    expect(page.page()).toContain('data-method="scan" aria-selected="true"');
    await page.press({ net: 'base-sepolia' });
    expect(page.page()).toContain('data-method="scan" aria-selected="true"');
  });

  it('reads Send USDC, not Approve USDC spending, when the allowance already covers the payment', async () => {
    const page = await openEvmRequest();
    hold.burn?.onAllowance?.(true);
    await page.wait(0);
    expect(page.page()).toContain('Send USDC');
    expect(page.page()).not.toContain('Approve USDC spending');
  });
});

describe('pay page method arrows', () => {
  it('changes nothing while a wallet request is open', async () => {
    const page = await openEvmRequest();
    const before = page.page();
    await page.arrow('ArrowLeft');
    expect(page.page()).toBe(before);
  });

  it('moves focus with the selection', async () => {
    const page = await boot();
    const focused: string[] = [];
    Object.assign(document, {
      querySelector: (selector: string) =>
        selector.startsWith('[role="tab"]') ? { focus: () => focused.push(selector) } : null,
    });
    await page.arrow('ArrowRight');
    expect(focused).toEqual(['[role="tab"][data-method="wallet"]']);
  });
});

describe('pay page picked network', () => {
  it('reopens on the network the payer picked', async () => {
    vi.setSystemTime(1000);
    const page = await boot();
    await page.press({ net: 'base-sepolia' });
    expect((await boot()).page()).toContain('data-net="base-sepolia" aria-pressed="true"');
  });

  it('ignores a poll answered for a network that is no longer picked', async () => {
    const page = await boot();
    let release: () => void = () => undefined;
    hold.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.wait(10_000);
    hold.gate = undefined;
    await page.press({ net: 'base-sepolia' });
    hold.progress = { stage: 'received', received: 20_000_000n };
    release();
    await page.wait(0);
    expect(page.page()).toContain('Waiting for payment');
  });
});

describe('pay page Stellar request', () => {
  const openStellar = (): Promise<Tab> => openRequest('stellar');

  it('sends one request when Pay is pressed twice on Stellar', async () => {
    const page = await openStellar();
    await page.press({ act: 'pay' });
    expect(hold.requests).toEqual(['stellar']);
  });

  it('clears the stored payment and shows the error when the network refuses a signed payment', async () => {
    const page = await openStellar();
    hold.signed?.({ hash: 'cd'.repeat(32), expires: 9_999_999_999 });
    hold.rejectStellar?.(new Error('Stellar rejected the transaction cdcd (txBadSeq)'));
    await page.wait(0);
    expect(page.page()).not.toContain('Do not pay again');
    expect(page.page()).toContain('data-act="pay"');
    expect(page.page()).not.toMatch(/data-act="pay"[^>]* aria-disabled/);
    expect(page.page()).toContain('class="res bad"');
    const again = await boot();
    expect(again.page()).not.toContain('Do not pay again');
  });
});

describe('pay page status check', () => {
  it('keeps checking when the payment is refused while its source is being read', async () => {
    const page = await openRequest('stellar');
    let release: () => void = () => undefined;
    hold.sourceGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    hold.signed?.({ hash: 'cd'.repeat(32), expires: 9_999_999_999 });
    await page.wait(10_000);
    hold.rejectStellar?.(new Error('Stellar rejected the transaction cdcd (txBadSeq)'));
    await page.wait(0);
    release();
    await page.wait(0);
    hold.offline = true;
    await page.wait(10_000);
    expect(page.page()).toContain('Cannot check right now.');
  });
});

describe('pay page copy button', () => {
  const clipboard = (writeText: () => Promise<void>): void => {
    vi.stubGlobal('navigator', { clipboard: { writeText } });
  };

  it('says Not copied when the browser refuses the clipboard', async () => {
    clipboard(() => Promise.reject(new Error('denied')));
    const page = await boot();
    const button = await page.press({ copy: '2' });
    expect(button.label.textContent).toBe('Not copied');
    await page.wait(1500);
    expect(button.label.textContent).toBe('Copy');
  });

  it('goes back to Copy after being pressed twice', async () => {
    clipboard(() => Promise.resolve());
    const page = await boot();
    const button = await page.press({ copy: '2' });
    await page.press({ copy: '2' }, button);
    await page.wait(1500);
    expect(button.label.textContent).toBe('Copy');
  });
});

describe('pay page refusal during a poll', () => {
  it('does not show the refused payment as sent', async () => {
    const page = await openRequest('stellar');
    hold.signed?.({ hash: 'ab'.repeat(32), expires: Date.now() / 1000 + 600 });
    await page.wait(0);
    let release: () => void = () => undefined;
    hold.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.wait(10_000);
    hold.rejectStellar?.(new Error('declined'));
    await page.wait(0);
    release();
    await page.wait(0);
    expect(page.page()).not.toContain('On its way to');
    hold.gate = undefined;
  });
});

describe('pay page Stellar refusal in two tabs', () => {
  it('drops the refused payment in every tab and shows the error in all of them', async () => {
    const first = await openRequest('stellar');
    const second = await boot();
    hold.signed?.({ hash: 'cd'.repeat(32), expires: 9_999_999_999 });
    await first.wait(0);
    await second.wait(10_000);
    expect(second.page()).toContain('Do not pay again');
    hold.rejectStellar?.(new Error('Stellar rejected the transaction cdcd (txBadSeq)'));
    await first.wait(0);
    await second.wait(10_000);
    await first.wait(10_000);
    for (const tab of [first, second]) {
      expect(tab.page()).not.toContain('Do not pay again');
      expect(tab.page()).toContain('class="res bad"');
    }
    const [saved] = [...store.entries()].filter(
      ([name]) => name.startsWith('inflowtrace-pay:') && !name.endsWith(':refused'),
    );
    expect(JSON.parse(saved?.[1] ?? '{}')).not.toHaveProperty('sent');
  });
});

describe('pay page refused marker', () => {
  const marker = `inflowtrace-pay:${config.deployments.treasury.id}:${customerId}:2:refused`;

  it('drops a marker older than a day when the page loads and keeps a recent one', async () => {
    store.set(marker, JSON.stringify({ tx: 'cd'.repeat(32), at: Date.now() - 25 * 3_600_000, error: 'old' }));
    await boot();
    expect(store.has(marker)).toBe(false);
    store.set(marker, JSON.stringify({ tx: 'cd'.repeat(32), at: Date.now() - 3_600_000, error: 'recent' }));
    await boot();
    expect(store.has(marker)).toBe(true);
  });

  it.each([['not json'], ['null'], ['[]'], [JSON.stringify({ tx: 'cd'.repeat(32), error: 'no time' })]])(
    'drops an unreadable or timeless marker %s and still renders',
    async (raw) => {
      store.set(marker, raw);
      const page = await boot();
      expect(store.has(marker)).toBe(false);
      expect(page.page()).toContain('data-net=');
    },
  );

  it('writes the time into the marker when a signed payment is refused', async () => {
    const page = await openRequest('stellar');
    hold.signed?.({ hash: 'cd'.repeat(32), expires: 9_999_999_999 });
    hold.rejectStellar?.(new Error('Stellar rejected the transaction cdcd (txBadSeq)'));
    await page.wait(0);
    expect(JSON.parse(store.get(marker) ?? '{}')).toMatchObject({ tx: 'cd'.repeat(32), at: Date.now() });
  });
});

describe('pay page refusal text', () => {
  const refusal = async (code: string): Promise<Error> =>
    new (await import('../relayer/stellar.ts')).RejectedError(
      `Stellar rejected the transaction ${'cd'.repeat(32)} (${code})`,
      code,
    );

  it('shows a plain sentence for a relayer refusal, with no hash and no code', async () => {
    const page = await openRequest('stellar');
    hold.signed?.({ hash: 'cd'.repeat(32), expires: 9_999_999_999 });
    hold.rejectStellar?.(await refusal('txBadSeq'));
    await page.wait(0);
    expect(page.page()).toContain('The payment did not go through. Press Pay to try again.');
    expect(page.page()).not.toContain('txBadSeq');
    expect(page.page()).not.toContain('cdcdcdcd');
  });

  it('tells the customer to add XLM when the fee cannot be paid', async () => {
    const page = await openRequest('stellar');
    hold.signed?.({ hash: 'cd'.repeat(32), expires: 9_999_999_999 });
    hold.rejectStellar?.(await refusal('txInsufficientBalance'));
    await page.wait(0);
    expect(page.page()).toContain(
      'Your wallet needs a little XLM, Stellar&#39;s own coin, for the network fee. Add some, then press Pay.',
    );
  });
});

describe('pay page wallet connect', () => {
  it('shows a busy button at once, and returns to normal when a connect never answers', async () => {
    hold.hangConnect = true;
    const page = await boot();
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    expect(page.page()).toContain('Confirm the request in your wallet');
    expect(page.page()).toContain('data-act="connect" aria-disabled="true"');
    await page.wait(60_000);
    expect(page.page()).toContain('Your wallet did not answer. Press Connect wallet to try again.');
    expect(page.page()).not.toContain('data-act="connect" aria-disabled');
    expect(page.page()).not.toMatch(/data-method="scan"[^>]* disabled/);
    expect(page.page()).not.toMatch(/data-net="[^"]*"[^>]* disabled/);
  });
});

describe('pay page connect that is no longer current', () => {
  const account = '0x' + '22'.repeat(20);
  const hung = async (): Promise<Tab> => {
    hold.hangConnect = true;
    const page = await boot();
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    return page;
  };
  const moveToStellar = async (page: Tab): Promise<void> => {
    await page.press({ net: 'stellar' });
    await page.press({ method: 'wallet' });
  };

  it('leaves an open Stellar payment alone when it is never answered or then refused', async () => {
    const page = await hung();
    await page.wait(20_000);
    await moveToStellar(page);
    await page.press({ act: 'connect' });
    await page.press({ act: 'pay' });
    await page.wait(41_000);
    hold.refuse?.(new Error('User rejected the request'));
    await page.wait(0);
    expect(page.page()).toContain('data-act="pay" aria-disabled="true"');
    expect(page.page()).not.toContain('class="res bad"');
    await page.wait(19_000);
    expect(page.page()).toContain('Still waiting on your wallet.');
  });

  it('does not mark Stellar connected when it answers after the switch', async () => {
    const page = await hung();
    await moveToStellar(page);
    hold.answer?.(account);
    await page.wait(0);
    expect(page.page()).toContain('data-act="connect"');
    expect(page.page()).not.toContain('data-act="pay"');
  });

  it('still connects when the current one answers after a minute', async () => {
    const page = await hung();
    await page.wait(61_000);
    hold.answer?.(account);
    await page.wait(0);
    expect(page.page()).toContain('data-act="pay"');
    expect(page.page()).not.toContain('Your wallet did not answer');
  });

  it('accepts the first approval after Connect is pressed again and the wallet refuses the second request', async () => {
    const page = await hung();
    const approveFirst = hold.answer;
    await page.wait(60_000);
    await page.press({ act: 'connect' });
    hold.refuse?.(new Error('A request is already open'));
    await page.wait(0);
    approveFirst?.(account);
    await page.wait(0);
    expect(page.page()).toContain('data-act="pay"');
    expect(page.page()).not.toContain('class="res bad"');
  });

  it('accepts the first Stellar approval while a second request is still open', async () => {
    hold.hangFreighter = true;
    const page = await boot();
    await moveToStellar(page);
    await page.press({ act: 'connect' });
    const approveFirst = hold.answerStellar;
    await page.wait(60_000);
    await page.press({ act: 'connect' });
    approveFirst?.('G' + 'A'.repeat(55));
    await page.wait(0);
    expect(page.page()).toContain('data-act="pay"');
    await page.wait(60_000);
    expect(page.page()).not.toContain('class="res bad"');
  });

  it('keeps the newer account when an older request is approved after it', async () => {
    hold.contract = Promise.resolve(true);
    const page = await hung();
    const approveFirst = hold.answer;
    await page.wait(60_000);
    await page.press({ act: 'connect' });
    hold.answer?.('0x' + '33'.repeat(20));
    await page.wait(0);
    approveFirst?.(account);
    await page.wait(0);
    expect(page.page()).toContain(
      '0x' +
        '33'.repeat(20) +
        ' is a contract wallet. A refund would go back to it and may be stuck. Pay from an ordinary wallet if you can.',
    );
  });

  it('does not mark Ethereum connected when Stellar answers after the switch', async () => {
    hold.hangFreighter = true;
    const page = await boot();
    await moveToStellar(page);
    await page.press({ act: 'connect' });
    await page.press({ net: 'ethereum-sepolia' });
    await page.press({ method: 'wallet' });
    hold.answerStellar?.('G' + 'A'.repeat(55));
    await page.wait(0);
    expect(page.page()).toContain('data-act="connect"');
  });

  it('does not mark Stellar connected when the network is switched during the contract check', async () => {
    let checked: (contract: boolean) => void = () => undefined;
    hold.contract = new Promise((ok) => {
      checked = ok;
    });
    const page = await boot();
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    await moveToStellar(page);
    checked(false);
    await page.wait(0);
    expect(page.page()).toContain('data-act="connect"');
  });

  it('does not mark Stellar connected when another tab moves this one there during a connect', async () => {
    const first = await hung();
    const second = await openRequest('stellar');
    hold.signed?.({ hash: 'cd'.repeat(32), expires: 9_999_999_999 });
    await second.wait(0);
    await first.storage();
    hold.answer?.(account);
    await first.wait(0);
    hold.rejectStellar?.(new Error('Stellar rejected the transaction cdcd (txBadSeq)'));
    await second.wait(0);
    await first.storage();
    expect(first.page()).toContain('data-net="stellar" aria-pressed="true"');
    expect(first.page()).toContain('data-act="connect"');
    expect(first.page()).not.toContain('data-act="pay"');
  });
});

describe('pay page announcements', () => {
  it('says a new headline once, not again on each redraw', async () => {
    const page = await openEvmRequest();
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await page.wait(0);
    const heading = /<h2>(.*?)<\/h2>/.exec(page.page())?.[1] ?? '';
    expect(page.said.textContent).toBe(`${heading}.`);
    page.said.textContent = '';
    hold.offline = true;
    await page.wait(10_000);
    expect(page.said.textContent).toBe('');
  });

  it('says Copied after a copy button named by its label', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.resolve() } });
    const page = await boot();
    await page.press({ copy: '2' });
    expect(page.said.textContent).toBe('Copied');
  });

  it('leaves a later message in place when the copy label goes back', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.resolve() } });
    const page = await boot();
    await page.press({ copy: '2' });
    page.said.textContent = 'Payment received.';
    await page.wait(1500);
    expect(page.said.textContent).toBe('Payment received.');
  });
});

describe('pay page wallet button focus', () => {
  it('keeps focus on the button through the busy redraw and starts no second connect', async () => {
    hold.hangConnect = true;
    const page = await boot();
    await page.press({ method: 'wallet' });
    const focus = vi.fn();
    vi.stubGlobal('document', {
      referrer: '',
      activeElement: new FakeElement({ act: 'connect' }),
      querySelector: (selector: string) => (selector === '.pay' ? { focus } : null),
    });
    await page.press({ act: 'connect' });
    expect(focus).toHaveBeenCalled();
    expect(page.page()).not.toMatch(/data-act="connect"[^>]* disabled/);
    await page.press({ act: 'connect' });
    expect(hold.connects).toBe(1);
  });

  it('keeps the focus on Change through a redraw, never moving it to Pay', async () => {
    const page = await connected();
    const focus = vi.fn();
    vi.stubGlobal('document', {
      activeElement: new FakeElement({ act: 'change' }),
      getElementById: () => null,
      querySelector: (selector: string) => (selector === '[data-act="change"]' ? { focus } : null),
    });
    hold.offline = true;
    await page.wait(10_000);
    expect(focus).toHaveBeenCalled();
  });
});

describe('pay page reloaded while the wallet prompt is open', () => {
  const NOTICE = 'USDC on Ethereum Sepolia was already requested in your wallet.';
  const saved = (): Record<string, unknown> => {
    const [entry] = [...store.entries()].filter(([name]) => name.startsWith('inflowtrace-pay:'));
    return JSON.parse(entry?.[1] ?? '{}') as Record<string, unknown>;
  };
  const prompted = async (): Promise<Tab> => {
    const page = await openEvmRequest();
    hold.burn?.onBurnRequest?.();
    return page;
  };

  it('says so and holds every way to pay back until a second press', async () => {
    await prompted();
    const reloaded = await boot();
    expect(reloaded.page()).toContain(`2.00 ${NOTICE}`);
    expect(reloaded.page()).toContain('data-act="anyway">Pay anyway');
    expect(reloaded.page()).not.toContain('data-net=');
    await reloaded.wait(10_000);
    expect(reloaded.page()).toContain(NOTICE);
    await reloaded.press({ act: 'anyway' });
    expect(reloaded.page()).toContain('data-net=');
    expect(reloaded.page()).not.toContain(NOTICE);
    expect(saved()).not.toHaveProperty('prompted');
    expect((await boot()).page()).not.toContain(NOTICE);
  });

  it('says nothing after an approval request alone', async () => {
    await openEvmRequest();
    expect((await boot()).page()).not.toContain(NOTICE);
  });

  it('forgets the request when the wallet refuses it', async () => {
    const page = await prompted();
    expect(saved()).toHaveProperty('prompted');
    hold.refuseBurn?.(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
    await page.wait(0);
    expect(saved()).not.toHaveProperty('prompted');
  });

  it('keeps the request when the wallet fails without refusing it', async () => {
    const page = await prompted();
    hold.refuseBurn?.(new Error('Request timed out'));
    await page.wait(0);
    expect((await boot()).page()).toContain(NOTICE);
  });

  it('asks the wallet and shows a refusal when the store cannot be written', async () => {
    const page = await connected();
    vi.stubGlobal('localStorage', {
      ...fakeStorage(store),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    await page.press({ act: 'pay' });
    expect(hold.requests).toEqual(['burn']);
    expect(() => hold.burn?.onBurnRequest?.()).not.toThrow();
    hold.refuseBurn?.(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
    await page.wait(0);
    expect(page.page()).toContain('The wallet refused the request.');
  });

  it('dismisses one notice with each press when the invoice is paid too', async () => {
    const first = await boot('?id=43&amount=1.100022');
    await first.press({ method: 'wallet' });
    await first.press({ act: 'connect' });
    await first.press({ act: 'pay' });
    hold.burn?.onBurnRequest?.();
    hold.bill = { reference: 'INV-4301', date: '14 Dec 2026' };
    const page = await boot('?id=43&amount=1.100022');
    expect(page.page()).toContain(NOTICE);
    await page.press({ act: 'anyway' });
    expect(page.page()).not.toContain(NOTICE);
    expect(page.page()).toContain('Invoice INV-4301 is already paid.');
    expect(page.page()).toContain('data-act="anyway">Pay anyway');
    expect(page.page()).not.toContain('data-net=');
    await page.press({ act: 'anyway' });
    expect(page.page()).toContain('data-net=');
  });

  it('keeps the hash instead of the request once the wallet returns it', async () => {
    const page = await prompted();
    expect(saved()).toHaveProperty('prompted');
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await page.wait(0);
    expect(saved()).toMatchObject({ sent: { tx: 'ab'.repeat(32) } });
    expect(saved()).not.toHaveProperty('prompted');
  });

  it('keeps the request when a tab opened before it polls', async () => {
    const other = await boot();
    const [[name, raw] = ['', '']] = [...store.entries()].filter(([key]) => key.startsWith('inflowtrace-pay:'));
    const request = { network: 'ethereum-sepolia', units: '20000000', at: Date.now() };
    store.set(name, JSON.stringify({ ...(JSON.parse(raw) as object), prompted: request }));
    await other.wait(10_000);
    expect(saved()).toHaveProperty('prompted');
  });

  it('forgets the request once the payment is credited', async () => {
    await prompted();
    expect(saved()).toHaveProperty('prompted');
    hold.progress = { stage: 'credited', received: 20_000_000n, credited: 20_000_000n, at: 0, txHash: 'stellartx' };
    await boot();
    expect(saved()).not.toHaveProperty('prompted');
  });
});

describe('pay page in two tabs', () => {
  const signedInOtherTab = async (): Promise<Tab> => {
    const first = await openEvmRequest();
    const second = await boot();
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await first.wait(0);
    return second;
  };

  it('keeps the stored payment when another tab polls, and that tab follows it', async () => {
    const second = await signedInOtherTab();
    await second.wait(10_000);
    const [saved] = [...store.entries()].filter(([name]) => name.startsWith('inflowtrace-pay:'));
    expect(JSON.parse(saved?.[1] ?? '{}')).toMatchObject({ sent: { tx: 'ab'.repeat(32) } });
    expect(second.page()).toContain('Do not pay again');
    expect(second.page()).not.toContain('data-net=');
  });

  it('follows a payment another tab signs as soon as the storage event arrives', async () => {
    const second = await signedInOtherTab();
    await second.storage();
    expect(second.page()).toContain('Do not pay again');
  });

  it('opens no second request in a tab that connected before the other tab signed', async () => {
    const second = await boot();
    await second.press({ method: 'wallet' });
    await second.press({ act: 'connect' });
    const first = await openEvmRequest();
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await first.wait(0);
    await second.press({ act: 'pay' });
    expect(hold.requests).toEqual(['burn']);
  });

  it('keeps a payment another tab signs while this tab is mid-poll', async () => {
    const second = await boot();
    await second.wait(9000);
    const first = await openEvmRequest();
    hold.gate = new Promise<void>((resolve) => {
      hold.release = resolve;
    });
    await second.wait(1000);
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await first.wait(0);
    hold.release?.();
    await second.wait(0);
    const [saved] = [...store.entries()].filter(([name]) => name.startsWith('inflowtrace-pay:'));
    expect(JSON.parse(saved?.[1] ?? '{}')).toMatchObject({ sent: { tx: 'ab'.repeat(32) } });
  });

  it('opens no second Stellar request in a tab that connected before the other tab signed', async () => {
    const second = await boot();
    await second.press({ method: 'wallet' });
    await second.press({ net: 'stellar' });
    await second.press({ act: 'connect' });
    const first = await openRequest('stellar');
    hold.signed?.({ hash: 'cd'.repeat(32), expires: 9_999_999_999 });
    await first.wait(0);
    await second.press({ act: 'pay' });
    expect(hold.requests).toEqual(['stellar']);
  });

  it('follows a stored payment when connecting a wallet', async () => {
    const second = await boot();
    await second.press({ method: 'wallet' });
    const first = await openEvmRequest();
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await first.wait(0);
    await second.press({ act: 'connect' });
    expect(second.page()).toContain('Do not pay again');
    expect(second.page()).not.toContain('data-act="pay"');
  });

  it('offers payment again, not a stored record, when the record is dated in the future', async () => {
    const key = `inflowtrace-pay:${config.deployments.treasury.id}:${customerId}:2`;
    store.set(
      key,
      JSON.stringify({
        openedAt: 1,
        held: '0',
        base: '0',
        sent: {
          tx: 'ff'.repeat(32),
          network: 'stellar',
          units: '20000000',
          at: Date.now() + 10 * 365 * 86_400_000,
          confirmed: true,
        },
      }),
    );
    const page = await boot();
    expect(page.page()).toContain('data-net=');
    expect(page.page()).not.toContain('Do not pay again');
  });
});

describe('pay page after a reload', () => {
  const resumes = async (page: Tab, network: string): Promise<void> => {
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
    const page = await openRequest('stellar');
    hold.signed?.({ hash: 'ab'.repeat(32), expires: 9 });
    await page.wait(0);
    await resumes(page, 'stellar');
  });
});

describe('pay page controls', () => {
  afterEach(() => {
    hold.phone = false;
    hold.balance = undefined;
    hold.source = 'pending';
  });

  it('opens on Connect wallet on a phone with a wallet', async () => {
    hold.phone = true;
    expect((await boot()).page()).toContain('data-method="wallet" aria-selected="true"');
  });

  it('sends nothing when the wallet holds less than the payment', async () => {
    hold.balance = 1n;
    const page = await boot();
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    await page.wait(0);
    expect(page.page()).toContain('less than this payment');
    await page.press({ act: 'pay' });
    expect(hold.requests).not.toContain('burn');
  });

  it('turns Pay back on after the wallet is topped up', async () => {
    hold.balance = 1n;
    const page = await boot();
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    hold.balance = 100_000_000n;
    await page.wait(10_000);
    expect(page.page()).not.toContain('less than this payment');
    await page.press({ act: 'pay' });
    expect(hold.requests).toEqual(['burn']);
  });

  const payTheRest = async (): Promise<Tab> => {
    hold.progress = { stage: 'underpaid', received: 10_000_000n, remaining: 10_000_000n };
    const page = await openEvmRequest();
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await page.wait(0);
    return page;
  };

  it('stops asking for the rest as soon as the wallet has sent it', async () => {
    const page = await payTheRest();
    expect(page.page()).toContain('<b>Do not pay again.</b>');
  });

  it('judges a rest payment that failed', async () => {
    const page = await payTheRest();
    hold.source = 'failed';
    await page.wait(10_000);
    expect(page.page()).toContain('This payment failed.');
  });

  it('asks the wallet for another account on Change', async () => {
    const page = await boot();
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    await page.wait(0);
    const request = vi.fn(() => Promise.resolve([]));
    Object.assign(window, { ethereum: { request } });
    const before = hold.connects;
    await page.press({ act: 'change' });
    await page.wait(0);
    expect(request).toHaveBeenCalledWith({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    expect(hold.connects).toBe(before + 1);
  });

  it('says no USDC left the wallet when the sent transaction failed', async () => {
    const page = await openEvmRequest();
    hold.source = 'failed';
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await page.wait(10_000);
    expect(page.page()).toContain('This payment failed. No USDC left your wallet.');
  });

  it('prints on Save receipt', async () => {
    const page = await boot();
    const print = vi.fn();
    Object.assign(window, { print });
    await page.press({ act: 'receipt' });
    expect(print).toHaveBeenCalled();
  });
});

describe('pay page small faults', () => {
  afterEach(() => {
    hold.phone = false;
    hold.touch = false;
  });

  const lateBalance = async (meanwhile: (page: Tab) => Promise<unknown>): Promise<Tab> => {
    let answer: (balance: bigint) => void = () => undefined;
    hold.balance = new Promise<bigint>((resolve) => {
      answer = resolve;
    });
    const page = await connected();
    hold.balance = undefined;
    await meanwhile(page);
    answer(1n);
    await page.wait(0);
    return page;
  };

  it('ignores a balance read from the network that was left', async () => {
    const page = await lateBalance(async (tab) => {
      await tab.press({ net: 'base-sepolia' });
      await tab.press({ method: 'wallet' });
      await tab.press({ act: 'connect' });
    });
    expect(page.page()).not.toContain('less than this payment');
  });

  it('ignores a balance read for an account that was replaced', async () => {
    const page = await lateBalance(async (tab) => {
      hold.hangConnect = true;
      Object.assign(window, { ethereum: { request: () => Promise.resolve([]) } });
      await tab.press({ act: 'change' });
      hold.answer?.('0x' + '33'.repeat(20));
      await tab.wait(0);
    });
    expect(page.page()).toContain('0x3333');
    expect(page.page()).not.toContain('less than this payment');
  });

  it('keeps the open payment when the account prompt of Change is answered after Pay', async () => {
    const page = await connected();
    let answer: () => void = () => undefined;
    const request = (): Promise<void> =>
      new Promise((resolve) => {
        answer = resolve;
      });
    Object.assign(window, { ethereum: { request } });
    await page.press({ act: 'change' });
    await page.press({ act: 'pay' });
    answer();
    await page.wait(0);
    expect(page.page()).toContain('Confirm the request in your wallet');
    expect(hold.connects).toBe(1);
  });

  it('asks for no other account while a payment is open', async () => {
    const page = await openEvmRequest();
    const request = vi.fn(() => Promise.resolve([]));
    Object.assign(window, { ethereum: { request } });
    await page.press({ act: 'change' });
    expect(request).not.toHaveBeenCalled();
    expect(page.page()).toContain('Confirm the request in your wallet');
  });

  it('gives the last check only for the network that was read', async () => {
    const page = await boot();
    hold.offline = true;
    await page.wait(10_000);
    expect(page.page()).toContain('Last checked');
    await page.press({ net: 'base-sepolia' });
    expect(page.page()).toContain('Cannot check right now.');
    expect(page.page()).not.toContain('Last checked');
  });

  it('shows that Check now ran when the answer is unchanged', async () => {
    const page = await boot();
    hold.offline = true;
    await page.wait(10_000);
    hold.gate = new Promise<void>((resolve) => {
      hold.release = resolve;
    });
    const button = await page.press({ act: 'check' });
    expect(button.textContent).toBe('Checking');
    hold.release?.();
    await page.wait(0);
    expect(button.textContent).toBe('Checked');
    await page.wait(1500);
    expect(button.textContent).toBe('Check now');
  });

  it('reads the status again on Check now', async () => {
    const page = await boot();
    hold.offline = true;
    await page.wait(10_000);
    hold.offline = false;
    await page.press({ act: 'check' });
    expect(page.page()).not.toContain('Cannot check right now.');
  });

  it.each([
    [true, false, false],
    [false, true, true],
  ])('offers MetaMask by touch screen, not width (narrow %s, touch %s)', async (narrow, touch, offered) => {
    hold.phone = narrow;
    hold.touch = touch;
    const page = await boot();
    Object.assign(window, { ethereum: undefined });
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    expect(page.page().includes('Open in MetaMask')).toBe(offered);
  });

  const fakePicker = (): { open: boolean; pressed: string; drawn: { open: boolean } } => {
    const picker = { open: false, pressed: 'ethereum-sepolia', drawn: { open: false } };
    Object.assign(document, {
      querySelector: (selector: string) => {
        if (selector === '.netd') return picker.drawn;
        if (!selector.startsWith('.netd')) return null;
        const net = /data-net="([^"]+)"/.exec(selector)?.[1];
        const hidden = selector.startsWith('.netd[open]') && !picker.open;
        const unpressed = selector.includes('[aria-pressed="true"]') && net !== picker.pressed;
        return hidden || unpressed ? null : {};
      },
    });
    return picker;
  };

  const redraw = async (page: Tab): Promise<void> => {
    hold.offline = true;
    await page.wait(10_000);
  };

  it.each([
    ['opened', true],
    ['closed', false],
  ])('leaves a network picker the payer %s as it was through a redraw', async (_name, open) => {
    hold.phone = true;
    const page = await boot();
    const picker = fakePicker();
    picker.open = open;
    await redraw(page);
    expect(picker.drawn.open).toBe(open);
  });

  it('folds the network picker again after a new pick', async () => {
    hold.phone = true;
    const page = await boot();
    const picker = fakePicker();
    picker.open = true;
    await page.press({ net: 'base-sepolia' });
    expect(picker.drawn.open).toBe(false);
  });

  it('folds the network picker when a wide window becomes narrow', async () => {
    const page = await boot();
    const picker = fakePicker();
    picker.open = true;
    hold.phone = true;
    page.dispatch('(max-width: 900px)');
    expect(page.page()).toContain('<details class="netd">');
    expect(picker.drawn.open).toBe(false);
  });

  it('keeps focus on the network button while the picker stays open', async () => {
    hold.phone = true;
    const page = await boot();
    const focused: string[] = [];
    Object.assign(document, {
      activeElement: new FakeElement({ net: 'base-sepolia' }),
      querySelector: (selector: string) =>
        selector === '.logo' || selector.startsWith('.eta')
          ? null
          : { open: false, focus: () => focused.push(selector) },
    });
    await redraw(page);
    expect(focused).toEqual(['[data-net="base-sepolia"],[data-method="base-sepolia"]']);
  });

  it('keeps the new wallet when the Change prompt is answered after a network switch', async () => {
    const page = await connected();
    let answer: () => void = () => undefined;
    const request = (): Promise<void> =>
      new Promise((resolve) => {
        answer = resolve;
      });
    Object.assign(window, { ethereum: { request } });
    await page.press({ act: 'change' });
    await page.press({ net: 'stellar' });
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    hold.hangFreighter = true;
    answer();
    await page.wait(0);
    expect(hold.answerStellar).toBeUndefined();
    expect(page.page()).toContain('data-act="pay"');
  });

  it('says to switch in Varial when Change brings back the same account', async () => {
    const page = await connected('stellar');
    expect(page.page()).not.toContain('still shows the same account');
    await page.press({ act: 'change' });
    await page.wait(0);
    expect(page.page()).toContain('Varial still shows the same account. Switch accounts in Varial, then press Change.');
  });

  it('opens the order details and every other fold for printing', async () => {
    const page = await boot();
    const fold = { open: false };
    Object.assign(document, { querySelectorAll: () => [fold] });
    page.dispatch('beforeprint');
    expect(fold.open).toBe(true);
  });

  it('says a payment the wallet dropped failed, not that it cannot be found', async () => {
    const page = await openEvmRequest();
    hold.source = 'dropped';
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await page.wait(10_000);
    expect(page.page()).toContain('This payment failed.');
    expect(page.page()).not.toContain('We could not find your payment.');
  });

  it('compares the balance with the rest still owed, not the whole request', async () => {
    hold.progress = { stage: 'underpaid', received: 10_000_000n, remaining: 10_000_000n };
    hold.balance = 15_000_000n;
    const page = await connected();
    await page.press({ act: 'pay' });
    expect(hold.requests).toEqual(['burn']);
  });

  it('fills the progress bar by the time passed', async () => {
    const page = await openEvmRequest();
    const bar = { style: { width: '' } };
    Object.assign(document, { querySelector: (selector: string) => (selector === '.eta i' ? bar : null) });
    hold.burn?.onStep?.('burn', 'ab'.repeat(32));
    await page.wait(0);
    expect(bar.style.width).toBe('0%');
    const { expectedMs } = await import('./pay-model.ts');
    await page.wait(expectedMs('ethereum-sepolia', true) / 2);
    expect(bar.style.width).toBe('50%');
  });
});

describe('pay page invoice link', () => {
  it('says on opening that the invoice is paid', async () => {
    hold.bill = { reference: 'INV-4301', date: '14 Dec 2026' };
    const page = await boot('?id=43&amount=1.100022');
    expect(page.page()).toContain('Invoice INV-4301 is already paid.');
  });

  it('keeps focus on the network after Pay anyway', async () => {
    hold.bill = { reference: 'INV-4301', date: '14 Dec 2026' };
    const page = await boot('?id=43&amount=1.100022');
    const focused: string[] = [];
    const button = new FakeElement({ act: 'anyway' });
    Object.assign(document, {
      activeElement: button,
      querySelector: (selector: string) => (selector.startsWith('[') ? { focus: () => focused.push(selector) } : null),
    });
    await page.press({ act: 'anyway' }, button);
    expect(focused).toEqual(['[data-net="ethereum-sepolia"],[data-method="ethereum-sepolia"]']);
  });

  it('takes the amount from the named invoice when the link has none', async () => {
    const page = await boot('?id=43&invoice=INV-4301');
    await page.wait(2000);
    expect(page.page()).toContain('data-copy="1.100022"');
    expect((await boot('?id=43&invoice=INV-9')).page()).toContain('This customer has no invoice INV-9.');
  });

  it('holds the deposit address back until the paid check answers, for 2 seconds at most', async () => {
    hold.billRead = new Promise(() => undefined);
    const page = await boot('?id=43&amount=1.100022');
    expect(page.page()).not.toContain('Deposit address');
    await page.wait(2000);
    expect(page.page()).toContain('Deposit address');
  });

  it('keeps the payment of a link naming an invoice off the link that names none', async () => {
    const first = await boot('?id=43&amount=1.100022&invoice=INV-4301');
    await first.press({ method: 'wallet' });
    await first.press({ act: 'connect' });
    await first.press({ act: 'pay' });
    hold.burn?.onStep?.('burn', `0x${'ab'.repeat(32)}`);
    await first.wait(0);
    expect((await boot('?id=43&amount=1.100022&invoice=INV-4301')).page()).toContain('Do not pay again');
    expect((await boot('?id=43&amount=1.100022')).page()).not.toContain('Do not pay again');
  });
});

describe('pay again', () => {
  it('reloads for new deposits only, keeping the ledger to scan from', async () => {
    hold.progress = { stage: 'credited', received: 20_000_000n, credited: 20_000_000n, at: 5, txHash: 't' };
    const page = await boot();
    const reload = vi.fn();
    Object.assign(location, { reload });
    await page.press({ act: 'again' });
    expect(reload).toHaveBeenCalledOnce();
    const [stored = ''] = [...store.values()];
    expect(JSON.parse(stored)).toMatchObject({ after: 5, ledger: 100, held: '0', base: '0' });
  });

  async function againAfterWalletBurn(tx: string, creditedAt: () => number): Promise<unknown> {
    const page = await boot();
    await page.press({ method: 'wallet' });
    await page.press({ act: 'connect' });
    await page.press({ act: 'pay' });
    hold.burn?.onStep?.('burn', tx);
    const at = creditedAt();
    hold.progress = { stage: 'credited', received: 20_000_000n, credited: 20_000_000n, at, txHash: 't' };
    await page.wait(60_000);
    Object.assign(location, { reload: vi.fn() });
    await page.press({ act: 'again' });
    const [stored = ''] = [...store.values()];
    return JSON.parse(stored) as unknown;
  }

  it('keeps a wallet burn that the credit did not come from', async () => {
    const tx = `0x${'ab'.repeat(32)}`;
    expect(await againAfterWalletBurn(tx, () => 5)).toMatchObject({ after: 5, sent: { tx } });
  });

  it('drops its own wallet burn when the browser clock runs ahead of the ledger', async () => {
    const stored = await againAfterWalletBurn(`0x${'ab'.repeat(32)}`, () => Date.now() - 60_000);
    expect(stored).not.toHaveProperty('sent');
  });
});
