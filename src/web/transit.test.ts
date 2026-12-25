import { describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';
import type { TimedReader } from '../watch/reader.ts';
import { createPublicClient, type Transport } from 'viem';
import { arbitrumSepolia, avalancheFuji, sepolia } from 'viem/chains';
import { CHAINS } from '../burn/chains.ts';
import { DELAYED_AFTER, isDelayed, readTransit, sourceTransport } from './transit.ts';

const tx = (n: number): Hex => `0x${String(n).repeat(64)}`;
const reader = (burns: { block: bigint; n: number; customerId?: bigint }[], head = 5000n): TimedReader => ({
  head: () => Promise.resolve(head),
  burns: (from, to) =>
    Promise.resolve(
      burns
        .filter((b) => b.block >= from && b.block <= to)
        .map((b) => ({
          tx: tx(b.n),
          block: b.block,
          amount: 1_000_000n,
          ...(b.customerId !== undefined && { customerId: b.customerId }),
        })),
    ),
  time: (block) => Promise.resolve(1_700_000_000 + Number(block)),
});
const failing: TimedReader = {
  head: () => Promise.reject(new Error('rpc down')),
  burns: () => Promise.resolve([]),
  time: () => Promise.resolve(0),
};

const idle = { 'arbitrum-sepolia': reader([]), 'op-sepolia': reader([]), 'avalanche-fuji': reader([]) };

describe('readTransit', () => {
  it('lists the burns that have not arrived, with the time of their block, and skips the ones that have', async () => {
    const readers = {
      ...idle,
      'ethereum-sepolia': reader([
        { block: 4900n, n: 1, customerId: 7n },
        { block: 4950n, n: 2 },
      ]),
      'base-sepolia': reader([{ block: 3000n, n: 3 }]),
    };
    const transit = await readTransit(readers, (_domain, hash) => Promise.resolve(hash === tx(2)));
    expect(transit.failed).toEqual([]);
    expect(transit.burns.map(({ tx: hash, domain, time, customerId }) => ({ hash, domain, time, customerId }))).toEqual(
      [
        { hash: tx(1), domain: 0, time: 1_700_004_900, customerId: 7n },
        { hash: tx(3), domain: 6, time: 1_700_003_000, customerId: undefined },
      ],
    );
  });

  it('reads a window that spans several log ranges', async () => {
    const readers = {
      ...idle,
      'ethereum-sepolia': reader([
        { block: 4500n, n: 1 },
        { block: 4999n, n: 2 },
      ]),
      'base-sepolia': reader([]),
    };
    const transit = await readTransit(readers, () => Promise.resolve(false));
    expect(transit.burns).toHaveLength(2);
  });

  it('still lists a burn that has waited for hours', async () => {
    const readers = {
      ...idle,
      'ethereum-sepolia': reader([{ block: 17_000n, n: 1 }], 20_000n),
      'base-sepolia': reader([]),
    };
    const transit = await readTransit(readers, () => Promise.resolve(false));
    expect(transit.burns).toHaveLength(1);
  });

  it('names a network it could not read and still lists the other', async () => {
    const transit = await readTransit(
      { ...idle, 'ethereum-sepolia': failing, 'base-sepolia': reader([{ block: 4999n, n: 3 }]) },
      () => Promise.resolve(false),
    );
    expect(transit.failed).toEqual([0]);
    expect(transit.burns.map((b) => b.domain)).toEqual([6]);
  });
});

describe('readTransit when a lookup is unknown', () => {
  it('marks the network failed when a burn arrival could not be checked', async () => {
    const readers = {
      ...idle,
      'ethereum-sepolia': reader([
        { block: 4900n, n: 1 },
        { block: 4950n, n: 2 },
      ]),
      'base-sepolia': reader([]),
    };
    const transit = await readTransit(readers, (_domain, hash) => Promise.resolve(hash === tx(1) ? undefined : false));
    expect(transit.burns).toEqual([]);
    expect(transit.failed).toEqual([0]);
  });
});

describe('readTransit log cache', () => {
  const memory = (): {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    size: () => number;
  } => {
    const map = new Map<string, string>();
    return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), size: () => map.size };
  };
  const counting = (inner: TimedReader): { reader: TimedReader; reads: () => number } => {
    let reads = 0;
    return {
      reader: {
        ...inner,
        burns: (from, to) => {
          reads += 1;
          return inner.burns(from, to);
        },
      },
      reads: () => reads,
    };
  };

  it('reads a settled log range once and serves it from the store on the next load', async () => {
    const store = memory();
    const base = counting(reader([{ block: 9000n, n: 3, customerId: 5n }], 20_050n));
    const readers = { ...idle, 'ethereum-sepolia': reader([], 20_000n), 'base-sepolia': base.reader };
    const first = await readTransit(readers, () => Promise.resolve(false), store);
    const reads = base.reads();
    const second = await readTransit(readers, () => Promise.resolve(false), store);
    expect(base.reads() - reads).toBeLessThanOrEqual(1);
    expect(second.burns).toEqual(first.burns);
    expect(second.burns[0]?.customerId).toBe(5n);
  });

  it('still lists the burns when the browser store is full', async () => {
    const readers = { ...idle, 'ethereum-sepolia': reader([{ block: 4000n, n: 1 }]), 'base-sepolia': reader([]) };
    const transit = await readTransit(readers, () => Promise.resolve(false), {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(transit.failed).toEqual([]);
    expect(transit.burns).toHaveLength(1);
  });

  it('never keeps the newest range, which can still grow', async () => {
    const store = memory();
    await readTransit(
      { ...idle, 'ethereum-sepolia': reader([], 1100n), 'base-sepolia': reader([], 50n) },
      () => Promise.resolve(false),
      store,
    );
    expect(store.getItem('logs:ethereum-sepolia:1000:1100')).toBeNull();
    expect(store.getItem('logs:base-sepolia:0:50')).toBeNull();
  });
});

describe('readTransit load', () => {
  it('never has more than two log reads open at once on a chain', async () => {
    let open = 0;
    let peak = 0;
    const base: TimedReader = {
      head: () => Promise.resolve(3600n),
      burns: async () => {
        open += 1;
        peak = Math.max(peak, open);
        await new Promise((resolve) => setTimeout(resolve, 1));
        open -= 1;
        return [];
      },
      time: () => Promise.resolve(0),
    };
    await readTransit({ ...idle, 'ethereum-sepolia': reader([]), 'base-sepolia': base }, () => Promise.resolve(false));
    expect(peak).toBe(2);
  });

  it('retries a rate-limited log read once and keeps the chain visible', async () => {
    let calls = 0;
    const flaky: TimedReader = {
      ...reader([{ block: 4999n, n: 5 }]),
      burns: (from, to) =>
        calls++ === 0 ? Promise.reject(new Error('Status: 429')) : reader([{ block: 4999n, n: 5 }]).burns(from, to),
    };
    const transit = await readTransit({ ...idle, 'ethereum-sepolia': reader([]), 'base-sepolia': flaky }, () =>
      Promise.resolve(false),
    );
    expect(transit.failed).toEqual([]);
    expect(transit.burns).toHaveLength(1);
  });
});

describe('isDelayed', () => {
  it('flags a burn that has waited longer than the limit', () => {
    const burn = { tx: tx(1), domain: 0, amount: 1n, time: 1000 };
    expect(isDelayed(burn, 1000 + DELAYED_AFTER)).toBe(false);
    expect(isDelayed(burn, 1001 + DELAYED_AFTER)).toBe(true);
  });
});

describe('sourceTransport', () => {
  const head = (fetchFn: typeof fetch) =>
    createPublicClient({
      chain: sepolia,
      transport: sourceTransport('ethereum-sepolia', { fetchFn, retryDelay: 1 }),
    }).getBlockNumber();
  const answer = (): Response => Response.json({ jsonrpc: '2.0', id: 1, result: '0x10' });

  it('retries a rate-limited read before it gives up on the endpoint', async () => {
    const hosts: string[] = [];
    const flaky: typeof fetch = (input) => {
      hosts.push(new URL(input instanceof Request ? input.url : String(input)).host);
      return Promise.resolve(hosts.length === 1 ? new Response('slow down', { status: 429 }) : answer());
    };
    expect(await head(flaky)).toBe(16n);
    expect(new Set(hosts).size).toBe(1);
  });

  it('drops a huge Retry-After so a limited read still ends quickly', async () => {
    let calls = 0;
    const limited: typeof fetch = () => {
      calls += 1;
      return Promise.resolve(
        calls === 1 ? new Response('slow down', { status: 429, headers: { 'Retry-After': '99999' } }) : answer(),
      );
    };
    const started = Date.now();
    expect(await head(limited)).toBe(16n);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('leaves an address that could not be reached alone for some minutes', async () => {
    const hosts: string[] = [];
    const blocked: typeof fetch = (input) => {
      const { host } = new URL(input instanceof Request ? input.url : String(input));
      hosts.push(host);
      return host === 'arbitrum-sepolia-rpc.publicnode.com'
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(answer());
    };
    const read = () =>
      createPublicClient({
        chain: arbitrumSepolia,
        transport: sourceTransport('arbitrum-sepolia', { fetchFn: blocked }),
      }).getBlockNumber({ cacheTime: 0 });
    const asked = () => hosts.filter((host) => host === 'arbitrum-sepolia-rpc.publicnode.com').length;
    await read();
    const first = asked();
    await read();
    expect(asked()).toBe(first);
    vi.setSystemTime(Date.now() + 10 * 60 * 1000);
    await read();
    vi.useRealTimers();
    expect(asked()).toBeGreaterThan(first);
  });

  const hostOf = (input: Parameters<typeof fetch>[0]): string =>
    new URL(input instanceof Request ? input.url : String(input)).host;
  const blockNumber = (name: 'ethereum-sepolia' | 'op-sepolia' | 'avalanche-fuji', transport: Transport) =>
    createPublicClient({ chain: CHAINS[name].viemChain, transport }).getBlockNumber({ cacheTime: 0 });

  it('asks resting addresses again in the same read when every other one fails', async () => {
    let online = false;
    const fetchFn: typeof fetch = (input) => {
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      const host = hostOf(input);
      return Promise.resolve(host.endsWith('thirdweb.com') ? new Response('slow down', { status: 429 }) : answer());
    };
    const transport = sourceTransport('ethereum-sepolia', { fetchFn, retryDelay: 1 });
    await expect(blockNumber('ethereum-sepolia', transport)).rejects.toThrow();
    online = true;
    expect(await blockNumber('ethereum-sepolia', transport)).toBe(16n);
  });

  it('forgets every rest when the browser comes back online', async () => {
    const browser = new EventTarget();
    vi.stubGlobal('window', browser);
    vi.resetModules();
    const fresh = await import('./transit.ts');
    const hosts: string[] = [];
    let blocked = true;
    const fetchFn: typeof fetch = (input) => {
      hosts.push(hostOf(input));
      return blocked && hostOf(input).startsWith('optimism')
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(answer());
    };
    const transport = fresh.sourceTransport('op-sepolia', { fetchFn, retryDelay: 1 });
    await blockNumber('op-sepolia', transport);
    blocked = false;
    browser.dispatchEvent(new Event('online'));
    hosts.length = 0;
    await blockNumber('op-sepolia', transport);
    vi.unstubAllGlobals();
    expect(hosts).toEqual(['optimism-sepolia-rpc.publicnode.com']);
  });

  it('rests an address that timed out', async () => {
    const hosts: string[] = [];
    const hanging: typeof fetch = (input, init) => {
      hosts.push(hostOf(input));
      if (!hostOf(input).endsWith('publicnode.com')) return Promise.resolve(answer());
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    };
    const transport = sourceTransport('avalanche-fuji', { fetchFn: hanging, retryDelay: 1, timeout: 20 });
    await blockNumber('avalanche-fuji', transport);
    hosts.length = 0;
    await blockNumber('avalanche-fuji', transport);
    expect(hosts).toEqual(['api.avax-test.network']);
  });

  const logsFrom = async (refused: boolean, toBlock = 1249n) => {
    const spans: bigint[] = [];
    const fetchFn: typeof fetch = (input, init) => {
      if (hostOf(input).endsWith('publicnode.com')) return Promise.reject(new TypeError('Failed to fetch'));
      const { id, params } = JSON.parse(init?.body as string) as {
        id: number;
        params: [{ fromBlock: Hex; toBlock: Hex }];
      };
      spans.push(BigInt(params[0].toBlock) - BigInt(params[0].fromBlock) + 1n);
      const reply = refused ? { error: { code: -32602, message: 'block range too large' } } : { result: [] };
      return Promise.resolve(Response.json({ jsonrpc: '2.0', id, ...reply }));
    };
    const logs = createPublicClient({
      chain: avalancheFuji,
      transport: sourceTransport('avalanche-fuji', { fetchFn, retryDelay: 1 }),
    }).getLogs({ fromBlock: 1000n, toBlock });
    return { logs: await logs.catch(() => 'failed'), spans };
  };

  it('asks an address that takes 100 blocks in spans of that size', async () => {
    expect(await logsFrom(false)).toEqual({ logs: [], spans: [100n, 100n, 50n] });
  });

  it('reads a whole Fuji range from the address that takes 100 blocks', async () => {
    const { logs, spans } = await logsFrom(false, 1000n + CHAINS['avalanche-fuji'].logRange - 1n);
    expect(logs).toEqual([]);
    expect(spans).toHaveLength(20);
  });

  it('fails a range that needs more than 20 spans without asking for any of it', async () => {
    expect(await logsFrom(false, 3000n)).toEqual({ logs: 'failed', spans: [] });
  });

  it('fails a refused log range rather than listing nothing', async () => {
    expect((await logsFrom(true)).logs).toBe('failed');
  });

  it('falls back to a second public endpoint when the first keeps answering 429', async () => {
    const hosts: string[] = [];
    const limited: typeof fetch = (input) => {
      const host = new URL(input instanceof Request ? input.url : String(input)).host;
      hosts.push(host);
      return Promise.resolve(
        host === 'ethereum-sepolia-rpc.publicnode.com' ? new Response('slow down', { status: 429 }) : answer(),
      );
    };
    expect(await head(limited)).toBe(16n);
    expect(hosts[0]).toBe('ethereum-sepolia-rpc.publicnode.com');
    expect(hosts.at(-1)).not.toBe('ethereum-sepolia-rpc.publicnode.com');
  });
});
