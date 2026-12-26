import { describe, expect, it, vi } from 'vitest';
import type { ScannedDeposit } from '../scan/scan.ts';
import { config } from './testing.ts';
import { pollOnce, readsOf, walletNonce, type Reads, type Want } from './pay-follow.ts';
import { loadSession, saveSession, toStellarUnits, type NetworkId, type Session } from './pay-model.ts';

const want: Want = {
  requested: toStellarUnits('2'),
  minimum: 10_000_000n,
  customerId: 7n,
  network: 'ethereum-sepolia',
};
const deposit = (hookCustomerId: bigint, amount: bigint, fee?: bigint): ScannedDeposit =>
  ({ hookCustomerId, amount, fee, txHash: 'tx', ledgerTime: 50 }) as ScannedDeposit;

const reads = (over: Partial<Reads> = {}): Reads => ({
  latestLedger: () => Promise.resolve(100),
  held: () => Promise.resolve(0n),
  deposits: () => Promise.resolve([]),
  source: () => Promise.resolve({ state: 'success' }),
  ...over,
});

type Answer = (position: number, method: string) => Promise<Response> | { result: unknown };

const stubAddresses = (answer: Answer): string[] => {
  const hosts: string[] = [];
  vi.stubGlobal('fetch', (input: string, init: RequestInit) => {
    const { host } = new URL(input);
    if (!hosts.includes(host)) hosts.push(host);
    const { id, method } = JSON.parse(init.body as string) as { id: number; method: string };
    const reply = answer(hosts.indexOf(host), method);
    return reply instanceof Promise ? reply : Promise.resolve(Response.json({ jsonrpc: '2.0', id, ...reply }));
  });
  return hosts;
};

describe('readsOf', () => {
  it('asks a refused scan call once more, as the desk does', async () => {
    const answers = [
      { result: { oldestLedger: 500, latestLedger: 1000 } },
      { result: { events: [], cursor: `${String(1000n << 32n)}-0`, latestLedger: 1000 } },
    ];
    const fetchFn = vi.fn(() =>
      fetchFn.mock.calls.length === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answers.shift()) }),
    );
    vi.stubGlobal('fetch', fetchFn);
    await expect(readsOf(config, 7n).deposits(600)).resolves.toEqual([]);
  });
});

describe('readsOf on a source chain', () => {
  const sent = {
    network: 'base-sepolia' as const,
    tx: '0xabc',
    from: `0x${'2'.repeat(40)}`,
    nonce: 5,
    units: 1n,
    at: 0,
  };
  const follow = async (network: 'base-sepolia' | 'ethereum-sepolia', dead: number) => {
    const hosts = stubAddresses((position, method) =>
      position < dead
        ? Promise.reject(new TypeError('Failed to fetch'))
        : { result: method === 'eth_getTransactionReceipt' ? { status: '0x1' } : '0x6' },
    );
    const report = await readsOf(config, 7n).source({ ...sent, network }, 0);
    return { report, hosts };
  };

  it('goes on following a payment when the first address fails', async () => {
    const { report, hosts } = await follow('base-sepolia', 1);
    expect(report).toEqual({ state: 'success' });
    expect(hosts[0]).toBe('base-sepolia-rpc.publicnode.com');
    expect(hosts).toHaveLength(2);
  });

  it('goes on following a payment when the first two addresses fail', async () => {
    const { report, hosts } = await follow('ethereum-sepolia', 2);
    expect(report).toEqual({ state: 'success' });
    expect(hosts.slice(0, 2)).toEqual(['ethereum-sepolia-rpc.publicnode.com', 'sepolia.gateway.tenderly.co']);
    expect(hosts).toHaveLength(3);
  });
});

describe('readsOf when a send looks missing', () => {
  const sent = {
    network: 'arbitrum-sepolia' as const,
    tx: '0xabc',
    from: `0x${'2'.repeat(40)}`,
    nonce: 5,
    units: 1n,
    at: 10_000,
  };
  type Node = 'behind' | 'current' | 'has it' | 'down';
  const report = async (...nodes: Node[]) => {
    const hosts = stubAddresses((position, method) => {
      const node = nodes[position] ?? 'down';
      if (node === 'down') return Promise.resolve(new Response('down', { status: 400 }));
      const results: Record<string, unknown> = {
        eth_getTransactionCount: '0x6',
        eth_getTransactionReceipt: node === 'has it' ? { status: '0x1' } : null,
        eth_getBlockByNumber: { timestamp: node === 'current' ? '0x14' : '0x1', transactions: [] },
      };
      return { result: results[method] };
    });
    const { state } = await readsOf(config, 7n).source(sent, 0);
    return { state, asked: hosts.length };
  };

  it('takes the word of one address whose latest block is newer than the payment', async () => {
    expect(await report('current')).toEqual({ state: 'missing', asked: 1 });
  });

  it('asks a second address when the first is behind', async () => {
    expect(await report('behind', 'behind')).toEqual({ state: 'missing', asked: 2 });
    expect(await report('behind', 'has it')).toEqual({ state: 'success', asked: 2 });
  });

  it('keeps waiting when only one lagging address answers', async () => {
    expect((await report('behind', 'down')).state).toBe('pending');
  });
});

describe('walletNonce', () => {
  const tx = {
    hash: '0xabc',
    nonce: '0x5',
    from: '0x' + '2'.repeat(40),
    to: '0x' + '3'.repeat(40),
    value: '0x0',
    input: '0x',
    gas: '0x1',
    gasPrice: '0x1',
    type: '0x0',
    blockHash: null,
    blockNumber: null,
    transactionIndex: null,
    v: '0x1b',
    r: '0x1',
    s: '0x1',
  };

  it('reads the nonce of the send from the wallet', async () => {
    expect(await walletNonce({ request: () => Promise.resolve(tx) }, '0xabc')).toBe(5);
  });

  it('gives no nonce when the wallet cannot say', async () => {
    expect(await walletNonce({ request: () => Promise.reject(new Error('no')) }, '0xabc')).toBeUndefined();
  });
});

describe('pollOnce', () => {
  it('is a failed poll, not a zero balance, when the balance read fails', async () => {
    expect(await pollOnce(reads({ held: () => Promise.reject(new Error('503')) }), want, undefined, 9)).toBeUndefined();
  });

  it('does not call a stored balance received when the chain shows none and nothing was seen', async () => {
    const stored = { ledger: 100, openedAt: 1, held: 2_000_000n, base: 0n, baseNetwork: 'ethereum-sepolia' as const };
    expect((await pollOnce(reads(), want, stored, 5))?.progress).toEqual({ stage: 'waiting' });
  });

  it('opens the session at the latest ledger and keeps waiting', async () => {
    const polled = await pollOnce(reads(), want, undefined, 1000);
    expect(polled).toEqual({
      session: { ledger: 100, openedAt: 1000, held: 0n, base: 0n, baseNetwork: 'ethereum-sepolia' },
      progress: { stage: 'waiting' },
    });
  });

  it('reads no further when the ledger cannot be read', async () => {
    expect(
      await pollOnce(reads({ latestLedger: () => Promise.reject(new Error('down')) }), want, undefined, 1),
    ).toBeUndefined();
  });

  it('marks the payment received and remembers when and where', async () => {
    const seen: NetworkId[] = [];
    const polled = await pollOnce(
      reads({ held: (n) => (seen.push(n), Promise.resolve(toStellarUnits('2'))) }),
      want,
      { ledger: 100, openedAt: 1, held: 0n, base: 0n },
      2000,
    );
    expect(seen).toEqual(['ethereum-sepolia']);
    expect(polled?.progress).toMatchObject({ stage: 'received' });
    expect(polled?.session).toMatchObject({ receivedAt: 2000, network: 'ethereum-sepolia', held: toStellarUnits('2') });
  });

  it('keeps the peak balance after the factory sweeps the deposit address', async () => {
    const first = await pollOnce(
      reads({ held: () => Promise.resolve(toStellarUnits('2')) }),
      want,
      { ledger: 100, openedAt: 1, held: 0n, base: 0n },
      2,
    );
    const second = await pollOnce(reads(), want, first?.session, 3);
    expect(second?.session.held).toBe(toStellarUnits('2'));
    expect(second?.progress?.stage).toBe('received');
  });

  it('credits the customer arrival and ignores other customers', async () => {
    const polled = await pollOnce(
      reads({ deposits: () => Promise.resolve([deposit(8n, 500_000_000n), deposit(7n, 19_989_980n, 10_020n)]) }),
      want,
      { ledger: 100, openedAt: 1, held: 0n, base: 0n },
      9,
    );
    expect(polled?.progress).toMatchObject({ stage: 'credited', credited: 19_989_980n, at: 50_000 });
  });

  it('shows a wallet burn as sent, and does not stamp it as received', async () => {
    const polled = await pollOnce(
      reads(),
      { ...want, burn: want.requested },
      { ledger: 100, openedAt: 1, held: 0n, base: 0n },
      5,
    );
    expect(polled?.progress).toEqual({ stage: 'sent', sent: want.requested });
    expect(polled?.session.receivedAt).toBeUndefined();
  });

  it('keeps a restored burn as sent after a reload with a fresh page', async () => {
    const sent = { tx: '0xabc', network: 'ethereum-sepolia' as const, units: want.requested, at: 5 };
    const polled = await pollOnce(
      reads(),
      { ...want, burn: sent.units },
      { ledger: 100, openedAt: 1, held: 0n, base: 0n, sent },
      6,
    );
    expect(polled?.progress?.stage).toBe('sent');
    expect(polled?.session.sent).toEqual(sent);
  });

  it('opens the ledger for a session saved by a send before the first read, and keeps its open time', async () => {
    const sent = { tx: '0xabc', network: 'ethereum-sepolia' as const, units: want.requested, at: 5 };
    const polled = await pollOnce(reads(), { ...want, burn: sent.units }, { openedAt: 3, held: 0n, base: 0n, sent }, 9);
    expect(polled?.session).toMatchObject({ ledger: 87, openedAt: 3 });
    expect(polled?.progress?.stage).toBe('sent');
  });

  it('reads from before the send when no ledger was saved, so a payment that landed since is seen', async () => {
    const sent = { tx: '0xabc', network: 'ethereum-sepolia' as const, units: want.requested, at: 0 };
    const polled = await pollOnce(
      reads({ latestLedger: () => Promise.resolve(1000) }),
      { ...want, burn: sent.units },
      { openedAt: 0, held: 0n, base: 0n, sent },
      100_000,
    );
    expect(polled?.session.ledger).toBe(1000 - 20 - 12);
  });

  it('reads from the ledger saved at send time', async () => {
    let from = 0;
    await pollOnce(
      reads({ deposits: (ledger) => ((from = ledger), Promise.resolve([])) }),
      want,
      {
        ledger: 40,
        openedAt: 0,
        held: 0n,
        base: 0n,
        sent: { tx: '0xabc', network: 'ethereum-sepolia', units: 1n, at: 0 },
      },
      100_000,
    );
    expect(from).toBe(40);
  });

  it('does not count a balance that was already on the deposit address when the link opened', async () => {
    const stale = reads({ held: () => Promise.resolve(toStellarUnits('5')) });
    const opened = await pollOnce(stale, want, undefined, 2_000_000);
    expect(opened?.progress).toEqual({ stage: 'waiting' });
    const paid = await pollOnce(
      reads({ held: () => Promise.resolve(toStellarUnits('7')) }),
      want,
      opened?.session,
      2_000_001,
    );
    expect(paid?.progress).toMatchObject({ stage: 'received', received: toStellarUnits('2') });
  });

  it('does not credit the link for an earlier payment that lands after it opens', async () => {
    const earlier = {
      hookCustomerId: 7n,
      amount: toStellarUnits('4.995'),
      txHash: 'earlier',
      ledgerTime: 120,
    } as ScannedDeposit;
    const opened = await pollOnce(reads({ held: () => Promise.resolve(toStellarUnits('5')) }), want, undefined, 1000);
    const later = await pollOnce(reads({ deposits: () => Promise.resolve([earlier]) }), want, opened?.session, 130_000);
    expect(later?.progress).toEqual({ stage: 'waiting', earlier: toStellarUnits('4.995') });
  });

  it('counts a Stellar arrival whatever the browser clock says', async () => {
    const stellar: Want = { ...want, network: 'stellar' };
    const real = {
      hookCustomerId: 7n,
      amount: toStellarUnits('2'),
      txHash: 'real',
      ledgerTime: 1060,
    } as ScannedDeposit;
    const opened = await pollOnce(reads(), stellar, undefined, 1_090_000);
    const later = await pollOnce(
      reads({ deposits: () => Promise.resolve([real]) }),
      stellar,
      opened?.session,
      1_150_000,
    );
    expect(later?.progress).toMatchObject({ stage: 'credited' });
  });

  it('keeps the last progress when the deposit read fails', async () => {
    const polled = await pollOnce(
      reads({ deposits: () => Promise.reject(new Error('rpc')) }),
      want,
      { ledger: 100, openedAt: 1, held: 0n, base: 0n },
      5,
    );
    expect(polled?.progress).toBeUndefined();
    expect(polled?.session.ledger).toBe(100);
  });
});

it('does not set a Stellar scan payment aside because of a balance on the Ethereum address', async () => {
  const stellar: Want = { ...want, network: 'stellar' };
  const real = { hookCustomerId: 7n, amount: toStellarUnits('2'), txHash: 'real', ledgerTime: 1060 } as ScannedDeposit;
  const opened = await pollOnce(
    reads({ held: (n: NetworkId) => Promise.resolve(n === 'stellar' ? 0n : toStellarUnits('5')) }),
    want,
    undefined,
    1_000_000,
  );
  const later = await pollOnce(reads({ deposits: () => Promise.resolve([real]) }), stellar, opened?.session, 1_090_000);
  expect(later?.progress).toMatchObject({ stage: 'credited', credited: toStellarUnits('2') });
});

describe('a switch of network and back', () => {
  const balances = (base: bigint) =>
    reads({ held: (n: NetworkId) => Promise.resolve(n === 'base-sepolia' ? base : 0n) });
  const onBase: Want = { ...want, customerId: 43n, network: 'base-sepolia' };
  const onEthereum: Want = { ...onBase, network: 'ethereum-sepolia' };
  const reload = (session: Session): Session | undefined => {
    let raw = '';
    saveSession({ setItem: (_key, value) => (raw = value) }, 'k', session);
    return loadSession({ getItem: () => raw }, 'k', 10);
  };

  it.each([
    ['in one page', (session: Session) => session],
    ['with a reload in between', reload],
  ])('counts a payment sent by QR before the switch, %s', async (_name, carry) => {
    const picked = await pollOnce(balances(0n), onBase, undefined, 1);
    const away = await pollOnce(balances(toStellarUnits('2')), onEthereum, picked?.session, 2);
    const stored = away && carry(away.session);
    const back = await pollOnce(balances(toStellarUnits('2')), onBase, stored, 3);
    expect(back?.progress).toEqual({ stage: 'received', received: toStellarUnits('2') });
  });

  it('still does not count what was there before the network was first picked', async () => {
    const old = { ledger: 100, openedAt: 1, held: 0n, base: 0n, baseNetwork: 'ethereum-sepolia' as const };
    const stale = balances(toStellarUnits('5'));
    const first = await pollOnce(stale, onBase, reload(old), 2);
    const away = await pollOnce(stale, onEthereum, first?.session, 3);
    const back = await pollOnce(stale, onBase, away && reload(away.session), 4);
    expect(back?.progress).toEqual({ stage: 'waiting' });
  });
});

describe('a deposit for another invoice of the customer', () => {
  const open = [
    { reference: 'INV-4301', amount: 11_000_220n },
    { reference: 'INV-4302', amount: 13_500_000n },
  ];
  const own: Want = { ...want, requested: 11_000_220n, customerId: 43n, network: 'stellar', open };
  const at = (amount: bigint, ledgerTime: number): ScannedDeposit => ({ ...deposit(43n, amount), ledgerTime });
  const poll = async (amounts: bigint[], over: Partial<Want> = {}, held = 0n) =>
    (
      await pollOnce(
        reads({
          held: () => Promise.resolve(held),
          deposits: () => Promise.resolve(amounts.map((amount, i) => at(amount, 50 + i))),
        }),
        { ...own, ...over },
        { ledger: 1, openedAt: 1, held: 0n, base: 0n },
        100_000,
      )
    )?.progress;

  it.each([[[13_500_000n, 11_000_220n]], [[11_000_220n, 13_500_000n]]])(
    'is not counted, whichever arrives first: %s',
    async (amounts) => {
      expect(await poll(amounts)).toMatchObject({ stage: 'credited', credited: 11_000_220n, received: 11_000_220n });
    },
  );

  it('is named while the page keeps asking', async () => {
    expect(await poll([13_500_000n])).toEqual({ stage: 'waiting', elsewhere: open[1] });
  });

  it('is not taken for this link while it sits in the deposit address', async () => {
    const onEvm = { network: 'ethereum-sepolia' as const };
    expect(await poll([], onEvm, 13_500_000n)).toEqual({ stage: 'waiting' });
    expect(await poll([13_500_000n], onEvm, 11_000_220n)).toMatchObject({ stage: 'received', received: 11_000_220n });
  });

  it('counts when it is exactly what the link asks, or the rest of it', async () => {
    expect(await poll([13_500_000n], { requested: 13_500_000n })).toMatchObject({ stage: 'credited' });
    expect(await poll([10_000_000n, 13_500_000n], { requested: 23_500_000n })).toMatchObject({ stage: 'credited' });
  });
});

describe('money for this link beside another invoice', () => {
  const open = [{ reference: 'INV-4302', amount: 13_500_000n }];
  const own: Want = { ...want, requested: 11_000_220n, customerId: 43n, open };
  const at = (amount: bigint, ledgerTime: number): ScannedDeposit => ({ ...deposit(43n, amount), ledgerTime });
  const seen = { ledger: 1, openedAt: 1, held: 11_000_220n, base: 0n, receivedAt: 50_000 };
  const poll = (held: bigint, deposits: ScannedDeposit[], over: Partial<Want> = {}, session: Session = seen) =>
    pollOnce(
      reads({ held: () => Promise.resolve(held), deposits: () => Promise.resolve(deposits) }),
      { ...own, ...over },
      session,
      100_000,
    );

  it('stays received after the sweep when the other invoice was paid from elsewhere', async () => {
    const polled = await poll(0n, [at(13_500_000n, 60)]);
    expect(polled?.progress).toMatchObject({ stage: 'received', received: 11_000_220n });
  });

  it('stays received when the other payment reaches the swept deposit address', async () => {
    const first = await poll(13_500_000n, []);
    expect(first?.progress).toMatchObject({ stage: 'received', received: 11_000_220n });
    expect(first?.session.held).toBe(11_000_220n);
    const swept = await poll(0n, [at(13_500_000n, 60)], {}, { ...seen, ...first?.session, ledger: 1 });
    expect(swept?.progress).toMatchObject({ stage: 'received', received: 11_000_220n });
  });

  const rest: Partial<Want> = { requested: 23_500_000n };
  const part = { ...seen, held: 10_000_000n };

  it('counts a wallet burn that equals the other invoice', async () => {
    const polled = await poll(0n, [at(13_500_000n, 60)], { ...rest, burn: 13_500_000n }, part);
    expect(polled?.progress).toMatchObject({ received: 13_500_000n });
    expect(polled?.progress).not.toHaveProperty('elsewhere');
  });

  it('counts the rest while the first part is still in the deposit address', async () => {
    const polled = await poll(10_000_000n, [at(13_500_000n, 60)], rest, part);
    expect(polled?.progress).toMatchObject({ received: 13_500_000n, sent: true });
    expect(polled?.progress).not.toHaveProperty('elsewhere');
  });

  it('counts the rest that lands before the first part', async () => {
    const polled = await poll(0n, [at(13_500_000n, 60), at(10_000_000n, 61)], rest, part);
    expect(polled?.progress).toMatchObject({ stage: 'credited', credited: 23_500_000n });
  });
});

describe('half of the amount in the deposit address', () => {
  it('asks for the other half', async () => {
    const session = { ledger: 1, openedAt: 0, held: 0n, base: 0n };
    const polled = await pollOnce(reads({ held: () => Promise.resolve(10_000_000n) }), want, session, 70_000);
    expect(polled?.progress).toEqual({ stage: 'underpaid', received: 10_000_000n, remaining: 10_000_000n });
  });
});

describe('a link started again', () => {
  const at = (amount: bigint, ledgerTime: number): ScannedDeposit => ({ ...deposit(7n, amount), ledgerTime });
  const again = { ledger: 1, openedAt: 60_000, held: 0n, base: 0n, after: 50_000 };
  const poll = (deposits: ScannedDeposit[], session = again) =>
    pollOnce(reads({ deposits: () => Promise.resolve(deposits) }), want, session, 70_000);

  it('does not count the deposit that was already credited', async () => {
    const polled = await poll([at(20_000_000n, 50)]);
    expect(polled?.session.after).toBe(50_000);
    expect(polled?.progress).toEqual({ stage: 'waiting' });
  });

  it('counts a second payment that landed before the press', async () => {
    const polled = await poll([at(20_000_000n, 50), at(20_000_000n, 55)]);
    expect(polled?.progress).toMatchObject({ stage: 'credited', credited: 20_000_000n });
  });

  it('spends the opening balance on the sweep that carried it, not on the second payment', async () => {
    const polled = await poll([at(50_000_000n, 40), at(20_000_000n, 50), at(20_000_000n, 55)], {
      ...again,
      held: 50_000_000n,
      base: 50_000_000n,
    });
    expect(polled?.progress).toMatchObject({ stage: 'credited', credited: 20_000_000n });
  });
});
