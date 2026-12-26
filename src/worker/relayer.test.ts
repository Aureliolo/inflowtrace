import { describe, expect, it, vi } from 'vitest';
import type { DepositSweeps } from '../deposit/sweep.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { MIN_SWEEP } from '../deposit/sweep.ts';
import { ARRIVAL_EVENTS, ARRIVAL_HASH } from '../live/fake.ts';
import type { ChainName } from '../burn/chains.ts';
import type { Burn, ChainReader } from '../watch/reader.ts';
import { GIVE_UP_MS } from '../watch/watch.ts';
import type { WatchWiring } from '../watch/wiring.ts';
import { parseDeployments, type Deployments } from '../deploy/record.ts';
import deployments from '../../data/deployments.json' with { type: 'json' };
import sender from '../../data/sandbox-sender.json' with { type: 'json' };
import relayer, { fetchPublic, relayOnce, runScheduled, type Env } from './relayer.ts';
import { envelopeFrom, stray } from '../web/testing.ts';
import { SETTLE_LOOKUPS, SETTLE_SCAN_BUDGET, type LiveStrays } from './strays.ts';
import type { RefundLegDeps } from './refund-leg.ts';
import type { Outcome } from '../web/actions.ts';
import { APPROVER_LOCK, namespaceGate, SendGateObject, SendLock, type Gate, type GateNamespace } from './send-lock.ts';
import { memoryStorage, namespaceOf, transfersRpc } from './testing.ts';
import { Address, Keypair, nativeToScVal, StrKey, xdr } from '@stellar/stellar-sdk';

const bindings = {
  SEND_GATE: {
    idFromName: () => 'id',
    get: () => ({ fetch: (url: string) => Promise.resolve(Response.json(!url.includes('/just-approved'))) }),
  },
  TEST_PAYMENT_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  REFUND_LEG_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  SETTLE_LIMIT: { limit: () => Promise.resolve({ success: true }) },
};
const env: Env = { EVM_PRIVATE_KEY: '0x01', STELLAR_SECRET_KEY: 'S' };
const withGate = (SEND_GATE: GateNamespace = bindings.SEND_GATE) =>
  ({ ...env, SEND_GATE }) as unknown as Parameters<typeof runScheduled>[0];
const memory = (): SendLock => new SendLock(memoryStorage());
const noLegs: RefundLegDeps = {
  refunds: () => Promise.resolve([]),
  attest: () => Promise.resolve(undefined),
  received: () => Promise.resolve(false),
  funded: () => Promise.resolve(true),
  receive: () => Promise.reject(new Error('no legs expected')),
};
const relay = (
  wire: Parameters<typeof relayOnce>[2],
  record: Deployments,
  gate: Gate = memory(),
  legs: RefundLegDeps = noLegs,
) => relayOnce(env, gate, wire, record, () => legs);
const noHooks = () => ({ events: () => Promise.resolve([]), hooks: memory(), targets: [], now: () => 0 });
const run = (...args: Parameters<typeof runScheduled>) =>
  runScheduled(args[0], args[1], args[2], args[3], args[4], args[5], noHooks);
const noExpiry = () => ({
  strays: () => Promise.resolve([]),
  refund: () => Promise.reject(new Error('no expiry expected')),
});
const tx = (n: number) => `0x${String(n).repeat(64)}` as const;
const burn = (n: number): Burn => ({ tx: tx(n), block: 90n, amount: MIN_ATTRIBUTABLE / 10n, customerId: 7n });
const ATTESTED = { attestations: [{ message: '0x0102', attestation: '0x03' }], refused: 0 };
const HEAD = 20_000n;
const main = (): Deployments => {
  const record = parseDeployments(JSON.stringify(deployments));
  delete record.sandbox;
  return record;
};
const withSandbox = (): Deployments => {
  const pair = main();
  delete pair.history;
  return {
    ...main(),
    sandbox: {
      ...pair,
      receiver: { ...pair.receiver, id: 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X' },
    },
  };
};
const fakeRefill = <T extends object>(over: T) => ({
  openStrays: () => Promise.resolve(0),
  waiting: () => Promise.resolve(false),
  head: () => Promise.resolve(10_000n),
  visitorBurns: () => Promise.resolve([]),
  feeBps: () => Promise.resolve(1.3),
  balance: () => Promise.resolve(0n),
  send: vi.fn(),
  ...over,
});

const funded = () => {
  const send = vi.fn(() => Promise.resolve(tx(9)));
  return { send, refill: () => fakeRefill({ balance: () => Promise.resolve(20_000_000n), send }) };
};

const visitorLimit = ({ limit = true, keys }: { limit?: boolean; keys?: string[] }) => ({
  limit: ({ key }: { key: string }) => {
    keys?.push(key);
    return Promise.resolve({ success: limit });
  },
});
const visitorHeaders = ({ origin, ip }: { origin?: string; ip?: string }): Record<string, string> => ({
  ...(origin && { origin }),
  ...(ip && { 'cf-connecting-ip': ip }),
});

describe('the refund leg route', () => {
  const ask = (
    tx: string,
    over: {
      method?: string;
      limit?: boolean;
      paymentLimit?: boolean;
      saved?: string;
      origin?: string;
      ip?: string;
      keys?: string[];
    } = {},
  ) => {
    const found = {
      ...bindings,
      SEND_GATE: {
        idFromName: () => 'id',
        get: () => ({ fetch: () => Promise.resolve(Response.json(over.saved ?? null)) }),
      },
      TEST_PAYMENT_LIMIT: { limit: () => Promise.resolve({ success: over.paymentLimit ?? true }) },
      REFUND_LEG_LIMIT: visitorLimit(over),
    };
    return fetchPublic(
      new Request(`https://relayer.example/refund-leg?tx=${tx}`, {
        method: over.method ?? 'GET',
        headers: visitorHeaders(over),
      }),
      env,
      found,
      withSandbox(),
    );
  };
  const hash = 'ab'.repeat(32);

  it('refuses any origin but the desk', async () => {
    expect((await ask(hash, { saved: `base-sepolia ${tx(8)}`, origin: 'https://evil.example' })).status).toBe(403);
    expect(
      (await ask(hash, { saved: `base-sepolia ${tx(8)}`, origin: 'https://inflowtrace.paradisia.ch' })).status,
    ).toBe(200);
  });

  it('gives the source chain transaction of a completed refund, with its explorer link', async () => {
    const response = await ask(hash, { saved: `base-sepolia ${tx(8)}` });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://inflowtrace.paradisia.ch');
    expect(await response.json()).toMatchObject({
      chain: 'base-sepolia',
      receiveTx: tx(8),
      url: expect.stringContaining(tx(8)) as string,
    });
  });

  it('says so when the refund was refused as foreign', async () => {
    expect(await (await ask(hash, { saved: 'foreign' })).json()).toEqual({ foreign: true });
  });

  it('says only the chain once the refund is received, and answers 404 while nothing is saved', async () => {
    expect(await (await ask(hash, { saved: 'ethereum-sepolia' })).json()).toEqual({ chain: 'ethereum-sepolia' });
    expect((await ask(hash)).status).toBe(404);
  });

  it('reads past an exhausted test-payment limit, since the two share no limit', async () => {
    expect((await ask(hash, { saved: 'base-sepolia', paymentLimit: false })).status).toBe(200);
  });

  it('lets a finished leg be cached and never an unfinished one', async () => {
    expect((await ask(hash, { saved: `base-sepolia ${tx(8)}` })).headers.get('cache-control')).toContain(
      'max-age=3600',
    );
    expect((await ask(hash, { saved: 'base-sepolia' })).headers.get('cache-control')).toBe('no-store');
  });

  it('limits each visitor on their own address', async () => {
    const keys: string[] = [];
    await ask(hash, { ip: '203.0.113.9', keys });
    expect(keys).toEqual(['203.0.113.9']);
  });

  it('refuses a bad hash, other methods and a visitor over the limit', async () => {
    expect((await ask('nope', { saved: 'base-sepolia' })).status).toBe(404);
    expect((await ask(hash, { method: 'POST', saved: 'base-sepolia' })).status).toBe(404);
    expect((await ask(hash, { limit: false, saved: 'base-sepolia' })).status).toBe(429);
  });
});

const ownMessage = (): string => {
  const bytes = Buffer.alloc(148 + 228);
  Buffer.from(sender.address.slice(2), 'hex').copy(bytes, 148 + 100 + 12);
  return `0x${bytes.toString('hex')}`;
};

describe('the relay route', () => {
  const hash = `0x${'ab'.repeat(32)}`;
  const receive = vi.fn().mockResolvedValue({ hash: 'h', events: [] });
  const attestOnce = vi.fn(() =>
    Promise.resolve({ attestations: [{ message: ownMessage(), attestation: '0x02' }], refused: 0 }),
  );
  const wire = (() => ({
    attestOnce,
    receiveClient: () => ({ receive }),
  })) as unknown as Parameters<typeof fetchPublic>[5];
  const call = (
    query: string,
    over: {
      method?: string;
      origin?: string;
      limit?: boolean;
      keepAlive?: (work: Promise<unknown>) => void;
      wire?: typeof wire;
      gate?: GateNamespace;
      ip?: string;
      keys?: string[];
    } = {},
  ) => {
    const gate = {
      idFromName: () => 'id',
      get: () => ({ fetch: (url: string) => Promise.resolve(Response.json(url.includes('/find') ? null : true)) }),
    };
    const found = {
      ...bindings,
      SEND_GATE: over.gate ?? gate,
      REFUND_LEG_LIMIT: visitorLimit(over),
    };
    return fetchPublic(
      new Request(`https://relayer.example/relay?${query}`, {
        method: over.method ?? 'POST',
        headers: visitorHeaders(over),
      }),
      env,
      found,
      withSandbox(),
      over.keepAlive,
      over.wire ?? wire,
    );
  };

  it('refuses any origin but the desk and accepts the desk or none', async () => {
    expect((await call(`chain=ethereum-sepolia&tx=${hash}`, { origin: 'https://evil.example' })).status).toBe(403);
    expect(
      (await call(`chain=ethereum-sepolia&tx=${hash}`, { origin: 'https://inflowtrace.paradisia.ch' })).status,
    ).toBe(200);
    expect((await call(`chain=ethereum-sepolia&tx=${hash}`)).status).toBe(200);
  });

  it('refuses a bad hash, an unknown chain, other methods and a visitor over the limit', async () => {
    expect((await call('chain=ethereum-sepolia&tx=nope')).status).toBe(404);
    expect((await call(`chain=mars&tx=${hash}`)).status).toBe(404);
    expect((await call(`chain=ethereum-sepolia&tx=${hash}`, { method: 'GET' })).status).toBe(404);
    expect((await call(`chain=ethereum-sepolia&tx=${hash}`, { limit: false })).status).toBe(429);
  });

  it('limits each visitor on their own address, apart from their other limits', async () => {
    const keys: string[] = [];
    await call(`chain=ethereum-sepolia&tx=${hash}`, { ip: '203.0.113.9', keys });
    expect(keys).toEqual(['relay:203.0.113.9']);
  });

  it('relays an attested burn to the sandbox receiver and says done', async () => {
    const response = await call(`chain=ethereum-sepolia&tx=${hash}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://inflowtrace.paradisia.ch');
    expect(await response.json()).toEqual({ done: true });
    expect(attestOnce).toHaveBeenCalledExactlyOnceWith('ethereum-sepolia', hash);
    expect(receive).toHaveBeenCalledExactlyOnceWith(
      Uint8Array.from(Buffer.from(ownMessage().slice(2), 'hex')),
      Uint8Array.from([2]),
    );
  });

  it('hands the relay work to keepAlive so a dropped request still releases the send gate', async () => {
    const keepAlive = vi.fn<(work: Promise<unknown>) => void>();
    const gate = namespaceOf();
    await call(`chain=ethereum-sepolia&tx=${tx(5)}`, { keepAlive, gate });
    expect(keepAlive).toHaveBeenCalledOnce();
    await expect(keepAlive.mock.calls[0]?.[0]).resolves.toBe('done');
    expect(await namespaceGate(gate).claim(false)).toBe(true);
  });
});

describe('the worker fetch route', () => {
  it('answers a preflight when the runtime passes a context as the third argument', async () => {
    const preflight = new Request('https://relayer.example/test-payment', {
      method: 'OPTIONS',
      headers: { origin: 'https://inflowtrace.paradisia.ch' },
    });
    const key = `0x${'11'.repeat(32)}`;
    const ctx = { waitUntil: () => undefined };
    const call = relayer.fetch as unknown as (r: Request, e: Env, c: unknown) => Promise<Response>;
    expect((await call(preflight, { EVM_PRIVATE_KEY: key, STELLAR_SECRET_KEY: 'S' }, ctx)).status).toBe(204);
  });

  it('builds nothing for a preflight even with no secrets set', async () => {
    const preflight = new Request('https://relayer.example/test-payment', {
      method: 'OPTIONS',
      headers: { origin: 'https://inflowtrace.paradisia.ch' },
    });
    expect(
      (await fetchPublic(preflight, { EVM_PRIVATE_KEY: '', STELLAR_SECRET_KEY: '' }, bindings, withSandbox())).status,
    ).toBe(204);
  });

  it('answers a plain 503 for a POST when the key is missing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const request = new Request('https://relayer.example/test-payment', {
      method: 'POST',
      body: '{}',
      headers: { origin: 'https://inflowtrace.paradisia.ch' },
    });
    expect(
      (await fetchPublic(request, { EVM_PRIVATE_KEY: '', STELLAR_SECRET_KEY: '' }, bindings, withSandbox())).status,
    ).toBe(503);
    log.mockRestore();
  });

  it('answers 404 with no sandbox recorded and for any other path', async () => {
    const post = (path: string) => new Request(`https://relayer.example${path}`, { method: 'POST', body: '{}' });
    expect((await fetchPublic(post('/test-payment'), env, bindings, main())).status).toBe(404);
    expect((await fetchPublic(post('/'), env, bindings, withSandbox())).status).toBe(404);
  });
});

const ALREADY = new Error('HostError: Error(Contract, #6908)');

function wiring(
  burns: Burn[],
  receive: () => Promise<{ hash: string; events: xdr.ContractEvent[] }>,
  deposits?: DepositSweeps | DepositSweeps[],
  onRead: (from: bigint) => void = () => undefined,
) {
  const reader: ChainReader = {
    head: () => Promise.resolve(HEAD),
    burns: (from) => (onRead(from), Promise.resolve(burns)),
  };
  const wire: WatchWiring = {
    attestOnce: vi.fn(() => Promise.resolve(ATTESTED)),
    burnReader: () => reader,
    depositSweeps: (chain) => [deposits ?? []].flat().find((d) => d.chain === chain),
    receiveClient: () => ({ receive: vi.fn(receive) }),
  };
  return { wire: () => wire };
}
const arrival = () =>
  Promise.resolve({ hash: ARRIVAL_HASH, events: ARRIVAL_EVENTS.map((e) => xdr.ContractEvent.fromXdr(e, 'base64')) });

const readerOn =
  (holder: ChainName, burns: Burn[]): WatchWiring['burnReader'] =>
  (chain) => ({
    head: () => Promise.resolve(HEAD),
    burns: () => Promise.resolve(chain === holder ? burns : []),
  });

describe('the scheduled relayer', () => {
  it('relays a new burn into Stellar with no saved state', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let calls = 0;
    const { wire } = wiring([], () => ((calls += 1), arrival()));
    await relay(() => ({ ...wire(), burnReader: readerOn('ethereum-sepolia', [burn(1)]) }), main());
    expect(calls).toBe(1);
    expect(log.mock.calls.flat().join('\n')).toContain(`arrived on Stellar`);
    log.mockRestore();
  });

  it('reads about half an hour of blocks on each chain, so a run that failed does not lose a burn', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const from: bigint[] = [];
    const { wire } = wiring([], arrival, undefined, (f) => from.push(f));
    await relay(wire, main());
    expect(from[0]).toBe(HEAD - 150n);
    expect(from).toContain(HEAD - 9000n);
    log.mockRestore();
  });

  it.each(['arbitrum-sepolia', 'op-sepolia', 'avalanche-fuji'] as const)(
    'relays a burn that only %s holds, under its own name',
    async (chain) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const { wire } = wiring([], arrival);
      await relay(() => ({ ...wire(), burnReader: readerOn(chain, [burn(1)]) }), main());
      expect(log.mock.calls.flat().join('\n')).toContain(`${chain} burn ${tx(1)}: arrived on Stellar`);
      log.mockRestore();
    },
  );

  it('reads each new chain over its own look-back, in ranges its public RPC accepts', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const reads: Record<string, [bigint, bigint][]> = {};
    const reader = (name: string): ChainReader => ({
      head: () => Promise.resolve(100_000n),
      burns: (from, to) => ((reads[name] ??= []).push([from, to]), Promise.resolve([])),
    });
    const { wire } = wiring([], arrival);
    await relay(() => ({ ...wire(), burnReader: reader }), main());
    expect(reads['ethereum-sepolia']?.[0]?.[0]).toBe(99_850n);
    expect(reads['base-sepolia']?.[0]?.[0]).toBe(91_000n);
    expect(reads['arbitrum-sepolia']?.[0]?.[0]).toBe(70_000n);
    expect(reads['op-sepolia']?.[0]?.[0]).toBe(91_000n);
    expect(reads['avalanche-fuji']?.[0]?.[0]).toBe(91_000n);
    for (const name of ['ethereum-sepolia', 'base-sepolia', 'arbitrum-sepolia', 'op-sepolia', 'avalanche-fuji']) {
      expect(reads[name]?.every(([from, to]) => to - from < 10_000n)).toBe(true);
    }
    expect(reads['avalanche-fuji']).toEqual(reads['op-sepolia']);
    log.mockRestore();
  });

  it('reads Base Sepolia in wide ranges, so half an hour of its fast blocks is one request', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const spans: bigint[] = [];
    const reader: ChainReader = {
      head: () => Promise.resolve(20_000n),
      burns: (from, to) => (spans.push(to - from + 1n), Promise.resolve([])),
    };
    const { wire } = wiring([], arrival);
    await relay(
      () => ({
        ...wire(),
        burnReader: (chain) =>
          chain === 'base-sepolia' ? reader : { head: () => Promise.resolve(0n), burns: () => Promise.resolve([]) },
      }),
      main(),
    );
    expect(spans.reduce((a, b) => (b > a ? b : a))).toBe(9001n);
    log.mockRestore();
  });

  it('skips a burn the receiver already holds, and the run still succeeds', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([burn(1)], () => Promise.reject(ALREADY));
    await expect(relay(wire, main())).resolves.toBeUndefined();
    expect(log.mock.calls.flat().join('\n')).toContain('already received, nothing to do');
    log.mockRestore();
  });

  it('sweeps a funded deposit address of an issued customer', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sweep = vi.fn(() => Promise.resolve(tx(5)));
    const deposits: DepositSweeps = {
      chain: 'ethereum-sepolia',
      customerIds: [7n],
      balance: () => Promise.resolve(MIN_SWEEP),
      sweep,
    };
    const { wire } = wiring([], arrival, deposits);
    await relay(wire, main());
    expect(sweep).toHaveBeenCalledExactlyOnceWith(7n);
    log.mockRestore();
  });

  it('sweeps a funded deposit address on Base Sepolia as well as on Ethereum Sepolia', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sweepEth = vi.fn(() => Promise.resolve(tx(5)));
    const sweepBase = vi.fn(() => Promise.resolve(tx(6)));
    const funded = () => Promise.resolve(MIN_SWEEP);
    const { wire } = wiring([], arrival, [
      { chain: 'ethereum-sepolia', customerIds: [7n], balance: funded, sweep: sweepEth },
      { chain: 'base-sepolia', customerIds: [7n], balance: funded, sweep: sweepBase },
    ]);
    await relay(wire, main());
    expect(sweepEth).toHaveBeenCalledExactlyOnceWith(7n);
    expect(sweepBase).toHaveBeenCalledExactlyOnceWith(7n);
    log.mockRestore();
  });

  it.each(['arbitrum-sepolia', 'op-sepolia', 'avalanche-fuji'] as const)(
    'sweeps a funded deposit address on %s',
    async (chain) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const sweep = vi.fn(() => Promise.resolve(tx(6)));
      const { wire } = wiring([], arrival, {
        chain,
        customerIds: [7n],
        balance: () => Promise.resolve(MIN_SWEEP),
        sweep,
      });
      await relay(wire, main());
      expect(sweep).toHaveBeenCalledExactlyOnceWith(7n);
      log.mockRestore();
    },
  );

  it('sweeps through the shared send lock and frees it again', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const lock = memory();
    const claim = vi.spyOn(lock, 'claim');
    const sweep = vi.fn(() => Promise.resolve(tx(5)));
    const { wire } = wiring([], arrival, {
      chain: 'ethereum-sepolia',
      customerIds: [7n],
      balance: () => Promise.resolve(MIN_SWEEP),
      sweep,
    });
    await relay(wire, main(), lock);
    expect(claim).toHaveBeenCalledWith(false, expect.any(String));
    expect(await lock.claim(false)).toBe(true);
    log.mockRestore();
  });

  it('does not sweep while a test payment holds the relayer key', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const lock = memory();
    await lock.claim();
    const sweep = vi.fn(() => Promise.resolve(tx(5)));
    const { wire } = wiring([], arrival, {
      chain: 'ethereum-sepolia',
      customerIds: [7n],
      balance: () => Promise.resolve(MIN_SWEEP),
      sweep,
    });
    await expect(relay(wire, main(), lock)).resolves.toBeUndefined();
    expect(sweep).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain('sweeps postponed');
    log.mockRestore();
  });

  it('completes a refund on its source chain in the same run, for each recorded treasury', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const receive = vi.fn(() => Promise.resolve(tx(8)));
    const legs: RefundLegDeps = {
      ...noLegs,
      refunds: () =>
        Promise.resolve([
          { burnTx: 'a'.repeat(64), chain: 'base-sepolia', burner: `0x${'00'.repeat(32)}`, amount: 1n },
        ]),
      attest: () => Promise.resolve({ message: '0x01', attestation: '0x02' }),
      receive,
    };
    const { wire } = wiring([], arrival);
    const lock = memory();
    await relayOnce(env, lock, wire, main(), () => legs);
    expect(receive).toHaveBeenCalledExactlyOnceWith('base-sepolia', { message: '0x01', attestation: '0x02' });
    expect(await lock.find('a'.repeat(64))).toBe(`base-sepolia ${tx(8)}`);
    log.mockRestore();
  });

  it('fails the run when the refund legs cannot be read, by name only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const legs: RefundLegDeps = {
      ...noLegs,
      refunds: () => Promise.reject(new TypeError('https://rpc.example/key123')),
    };
    const { wire } = wiring([], arrival);
    const error = await relayOnce(env, memory(), wire, main(), () => legs).catch((e: unknown) => e as Error);
    expect(String(error)).toContain('1 problem');
    expect(log.mock.calls.flat().join('\n')).not.toContain('key123');
    log.mockRestore();
  });

  it('leaves a dust burn alone', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const receive = vi.fn(arrival);
    const { wire } = wiring([{ ...burn(1), amount: MIN_ATTRIBUTABLE / 10n - 1n }], receive);
    await relay(wire, main());
    expect(receive).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('handles at most ten burns of a chain in one run', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const wired = wiring(
      Array.from({ length: 15 }, (_, n) => ({ ...burn(n + 1), block: BigInt(100 + n) })),
      arrival,
    );
    await relay(wired.wire, main());
    expect(vi.mocked(wired.wire().attestOnce)).toHaveBeenCalledTimes(50);
    log.mockRestore();
  });

  it('skips a transaction that carries several messages', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const receive = vi.fn(arrival);
    const wired = wiring([burn(1)], receive);
    const many = { attestations: Array.from({ length: 300 }, () => ATTESTED.attestations[0]), refused: 0 };
    vi.mocked(wired.wire().attestOnce).mockResolvedValue(many as never);
    await relay(wired.wire, main());
    expect(receive).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain('300 messages in one transaction, skipped');
    log.mockRestore();
  });

  it('logs only the error name of a head failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const reader: ChainReader = {
      head: () => Promise.reject(new TypeError('https://rpc.example/key123')),
      burns: () => Promise.resolve([]),
    };
    const base = wiring([], arrival).wire();
    const error = await relay(() => ({ ...base, burnReader: () => reader }), main()).catch((e: unknown) => e as Error);
    expect(String(error)).not.toContain('key123');
    log.mockRestore();
  });

  it('keeps relaying the other chain and the sandbox when one head read rejects, and fails the run by name', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const bad: ChainReader = {
      head: () => Promise.reject(new TypeError('https://rpc.example/key123')),
      burns: () => Promise.resolve([]),
    };
    const { wire } = wiring([burn(1)], arrival);
    const targets: string[] = [];
    const record = withSandbox();
    const error = await relay(
      (_env, target) => (
        targets.push(target.receiver.id),
        { ...wire(), burnReader: (chain) => (chain === 'ethereum-sepolia' ? bad : wire().burnReader(chain)) }
      ),
      record,
    ).catch((e: unknown) => e as Error);
    if (!(error instanceof Error)) throw new Error('expected a rejection');
    expect(targets).toEqual([record.receiver.id, record.sandbox?.receiver.id]);
    expect(error.message).toBe('The relayer met 2 problems. See the log lines above.');
    const lines = log.mock.calls.flat().join('\n');
    expect(lines).toContain('ethereum-sepolia: TypeError');
    expect(lines).not.toContain('key123');
    log.mockRestore();
  });

  it('logs only the error name of a failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const wired = wiring([burn(1)], () => Promise.reject(new TypeError('https://rpc.example/key123')));
    await expect(relay(wired.wire, main())).rejects.toThrow();
    expect(log.mock.calls.flat().join('\n')).not.toContain('key123');
    log.mockRestore();
  });

  it('fails the run when a delivery fails, so the failure shows in Cloudflare', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([], () => Promise.reject(new Error('rpc down')));
    await expect(
      relay(() => ({ ...wire(), burnReader: readerOn('ethereum-sepolia', [burn(1)]) }), main()),
    ).rejects.toThrow('The relayer met 1 problem');
    log.mockRestore();
  });

  it('relays burns to the sandbox receiver as well as the main one', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([], arrival);
    const sent: string[] = [];
    const record = withSandbox();
    await relay(
      (_env, target) => ({
        ...wire(),
        burnReader: readerOn('ethereum-sepolia', [burn(1)]),
        receiveClient: () => ({ receive: () => (sent.push(target.receiver.id), arrival()) }),
      }),
      record,
    );
    expect(sent).toEqual([record.receiver.id, record.sandbox?.receiver.id]);
    log.mockRestore();
  });

  it('relays only the main receiver when no sandbox is recorded', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([], arrival);
    const wired = vi.fn(wire);
    await relay(wired, main());
    expect(wired).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it('still refills the sandbox when the relay fails, then reports the failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { send, refill } = funded();
    await expect(
      run(withGate(), 0, withSandbox(), () => Promise.reject(new Error('rpc down')), refill, noExpiry),
    ).rejects.toThrow('rpc down');
    expect(send).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  const refilling = (order: string[]) => () =>
    fakeRefill({
      balance: () => Promise.resolve(20_000_000n),
      send: vi.fn(() => (order.push('refill'), Promise.resolve(tx(9)))),
    });

  it('refills before it relays, so a stuck relay cannot starve the refill', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const order: string[] = [];
    const refill = refilling(order);
    await run(withGate(), 0, withSandbox(), () => (order.push('relay'), Promise.resolve()), refill, noExpiry);
    expect(order).toEqual(['refill', 'relay']);
    log.mockRestore();
  });

  it('refills through the shared send lock', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const claimed: boolean[] = [];
    const open = {
      idFromName: () => 'id',
      get: () => ({
        fetch: (url: string) => (
          url.includes('/claim') && claimed.push(url.includes('spaced=0')),
          Promise.resolve(Response.json(!url.includes('/just-approved')))
        ),
      }),
    };
    const { send, refill } = funded();
    await run(withGate(open), 0, withSandbox(), () => Promise.resolve(), refill, noExpiry);
    expect(claimed).toEqual([false]);
    expect(send).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('holds the refill back after an approval noted in the shared store', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    const shared: GateNamespace = {
      idFromName: (name) => name,
      get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }),
    };
    await namespaceGate(shared).approved();
    const { send, refill } = funded();
    await run(withGate(shared), 0, withSandbox(), () => Promise.resolve(), refill, noExpiry);
    expect(send).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain('an approval was sent under 10 minutes ago');
    log.mockRestore();
  });

  it('skips the refill, without failing the run, while another send holds the relayer key', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const busy = { idFromName: () => 'id', get: () => ({ fetch: () => Promise.resolve(Response.json(false)) }) };
    const { send, refill } = funded();
    await expect(
      run(withGate(busy), 0, withSandbox(), () => Promise.resolve(), refill, noExpiry),
    ).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain('another send holds the relayer key');
    log.mockRestore();
  });

  it('names only the error when the refill fails', async () => {
    const refill = () => fakeRefill({ waiting: () => Promise.reject(new TypeError('https://rpc.example/key123')) });
    await expect(run(withGate(), 0, withSandbox(), () => Promise.resolve(), refill, noExpiry)).rejects.toThrow(
      /^The sandbox refill failed: TypeError$/,
    );
  });

  it('expires old sandbox strays before the refill and the relay, and only when a sandbox is recorded', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const order: string[] = [];
    const refill = refilling(order);
    const expire = () => ({ strays: () => (order.push('expire'), Promise.resolve([])), refund: vi.fn() });
    await run(withGate(), 0, withSandbox(), () => (order.push('relay'), Promise.resolve()), refill, expire);
    expect(order).toEqual(['expire', 'refill', 'relay']);
    order.length = 0;
    await run(withGate(), 0, main(), () => (order.push('relay'), Promise.resolve()), refill, expire);
    expect(order).toEqual(['relay']);
    log.mockRestore();
  });

  it('gives the refill and the expiry one shared set of strays', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const seen: unknown[] = [];
    const refill = (_env: unknown, strays: unknown) => (seen.push(strays), fakeRefill({}));
    const expire = (_env: unknown, strays: unknown) => (
      seen.push(strays),
      { strays: () => Promise.resolve([]), refund: vi.fn() }
    );
    await run(withGate(), 0, withSandbox(), () => Promise.resolve(), refill, expire);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    log.mockRestore();
  });

  it('expires nothing while a settlement holds the approver lock, whatever the test payment lock does', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const names = new Map<unknown, SendGateObject>();
    const namespace: GateNamespace = {
      idFromName: (name) => name,
      get: (name) => {
        const object =
          names.get(name) ?? new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
        names.set(name, object);
        return { fetch: (url, init) => object.fetch(new Request(url, init)) };
      },
    };
    const refund = vi.fn((): Promise<Outcome> => Promise.resolve({ ok: true, hash: 'h', url: 'u' }));
    const old = [stray({ txHash: 'a'.repeat(64) }), stray({ txHash: 'b'.repeat(64) })];
    const expire = () => ({ strays: () => Promise.resolve(old), refund });
    const hour = () =>
      run(
        withGate(namespace),
        3_600_000 * 1_111_111,
        withSandbox(),
        () => Promise.resolve(),
        () => fakeRefill({}),
        expire,
      );
    await namespaceGate(namespace, APPROVER_LOCK).claim(false, 'settle');
    await hour();
    expect(refund).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('Test mode expiry: another send holds the approver key, skipped.');
    await namespaceGate(namespace, APPROVER_LOCK).release(false, 'settle');
    await namespaceGate(namespace).claim(false, 'payment');
    await hour();
    expect(refund).toHaveBeenCalled();
    refund.mockResolvedValueOnce({ ok: false, message: 'No answer.', unanswered: true });
    await hour();
    expect(await namespaceGate(namespace, APPROVER_LOCK).claim(false, 'settle')).toBe(false);
    log.mockRestore();
  });

  it('stops the settle route scan at its request budget with nothing sent', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const methods: string[] = [];
    vi.stubGlobal('fetch', (_url: string, init: { body: string }) => {
      const { method } = JSON.parse(init.body) as { method: string };
      methods.push(method);
      const result =
        method === 'getHealth'
          ? { oldestLedger: 10, latestLedger: 1000 }
          : { events: [], cursor: `${String(methods.length * 2 ** 32)}-0`, latestLedger: 1000 };
      return Promise.resolve(Response.json({ result }));
    });
    const record = withSandbox();
    const response = await fetchPublic(
      new Request('https://relayer.example/settle', {
        method: 'POST',
        body: JSON.stringify({
          treasury: record.sandbox?.treasury.id,
          deposit: 'a'.repeat(64),
          action: 'refund',
        }),
      }),
      env,
      bindings,
      record,
    );
    expect(response.status).toBe(502);
    expect(methods).toHaveLength(SETTLE_SCAN_BUDGET);
    expect(methods).not.toContain('sendTransaction');
    vi.unstubAllGlobals();
    log.mockRestore();
  });

  it('still answers the settle route when more transfers arrived than its scan may request', async () => {
    const record = withSandbox();
    const treasury = record.sandbox?.treasury.id ?? '';
    const payer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();
    const events = Array.from({ length: SETTLE_SCAN_BUDGET + 100 }, (_, n) => ({
      id: String(n).padStart(19, '0'),
      ledger: 500,
      ledgerClosedAt: '2026-12-15T12:00:00Z',
      txHash: String(n).padStart(64, '0'),
      contractId: record.usdc,
      topic: [
        nativeToScVal('transfer', { type: 'symbol' }),
        new Address(payer).toScVal(),
        new Address(treasury).toScVal(),
        nativeToScVal('USDC:G', { type: 'string' }),
      ].map((t) => t.toXdr('base64')),
      value: nativeToScVal(1n, { type: 'i128' }).toXdr('base64'),
    }));
    const methods: string[] = [];
    vi.stubGlobal('fetch', (_url: string, init: { body: string }) => {
      const { method } = JSON.parse(init.body) as { method: string };
      methods.push(method);
      const result =
        method === 'getHealth'
          ? { oldestLedger: 10, latestLedger: 1000 }
          : method === 'getTransaction'
            ? { envelopeXdr: envelopeFrom(payer) }
            : { events, cursor: String(1000n << 32n), latestLedger: 1000 };
      return Promise.resolve(Response.json({ result }));
    });
    const response = await fetchPublic(
      new Request('https://relayer.example/settle', {
        method: 'POST',
        body: JSON.stringify({ treasury, deposit: 'a'.repeat(64), action: 'refund' }),
      }),
      env,
      bindings,
      record,
    );
    expect(response.status).toBe(409);
    expect(methods.filter((m) => m === 'getTransaction')).toHaveLength(SETTLE_LOOKUPS);
    vi.unstubAllGlobals();
  });

  it('expires only on the first run of the hour', async () => {
    const expire = vi.fn(() => ({ strays: () => Promise.resolve([]), refund: vi.fn() }));
    await run(
      withGate(),
      10 * 60_000,
      withSandbox(),
      () => Promise.resolve(),
      () => fakeRefill({}),
      expire,
    );
    expect(expire).not.toHaveBeenCalled();
    await run(
      withGate(),
      3_600_000,
      withSandbox(),
      () => Promise.resolve(),
      () => fakeRefill({}),
      expire,
    );
    expect(expire).toHaveBeenCalledTimes(1);
  });

  it('logs every failed step by error name, not only the first', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fail = (): Promise<never> => Promise.reject(new TypeError('https://rpc.example/key123'));
    const expire = () => ({ strays: fail, refund: vi.fn() });
    await expect(run(withGate(), 0, withSandbox(), fail, () => fakeRefill({}), expire)).rejects.toThrow(
      /^The sandbox expiry failed: TypeError$/,
    );
    expect(errors.mock.calls).toEqual([['The sandbox expiry failed: TypeError'], ['The relay failed: TypeError']]);
    errors.mockRestore();
  });

  it('names only the error when the expiry fails, and still relays', async () => {
    const relay = vi.fn(() => Promise.resolve());
    const refill = () => fakeRefill({});
    const expire = () => ({
      strays: () => Promise.reject(new TypeError('https://rpc.example/key123')),
      refund: vi.fn(),
    });
    await expect(run(withGate(), 0, withSandbox(), relay, refill, expire)).rejects.toThrow(
      /^The sandbox expiry failed: TypeError$/,
    );
    expect(relay).toHaveBeenCalledTimes(1);
  });

  it('does not refill when no sandbox is recorded', async () => {
    const refill = vi.fn();
    await run(withGate(), 0, main(), () => Promise.resolve(), refill, noExpiry);
    expect(refill).not.toHaveBeenCalled();
  });

  it('reads the chains when the cron calls it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const urls: string[] = [];
    vi.stubGlobal('fetch', (url: unknown) => {
      urls.push(String(url));
      return Promise.resolve(new Response('', { status: 404 }));
    });
    const cron = {
      EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}`,
      STELLAR_SECRET_KEY: Keypair.random().secret(),
      EVM_RPC_URL_BASE_SEPOLIA: 'https://base.rpc.test',
      STELLAR_RPC_URL: 'https://stellar.rpc.test',
      SEND_GATE: namespaceOf(),
    } as unknown as Parameters<typeof relayer.scheduled>[1];
    await expect(relayer.scheduled({ scheduledTime: 10 * 60_000 }, cron)).rejects.toThrow();
    expect(urls.some((url) => url.startsWith('https://base.rpc.test'))).toBe(true);
  });
});

describe('burns the scan window has left behind', () => {
  const unattested = () => Promise.resolve(undefined);
  const list = async (gate: Gate) =>
    JSON.parse((await gate.pending(main().treasury.id)) ?? '{}') as Record<string, { pending: string[] }>;
  const pass = async (gate: Gate, burns: Burn[], attestOnce: WatchWiring['attestOnce']) => {
    const receive = vi.fn(arrival);
    const reader: ChainReader = { head: () => Promise.resolve(HEAD), burns: () => Promise.resolve(burns) };
    const idle: ChainReader = { head: () => Promise.resolve(HEAD), burns: () => Promise.resolve([]) };
    const wired: WatchWiring = {
      ...wiring([], arrival).wire(),
      attestOnce,
      burnReader: (chain) => (chain === 'ethereum-sepolia' ? reader : idle),
      receiveClient: () => ({ receive }),
    };
    await relay(() => wired, main(), gate);
    return receive;
  };
  const quiet = () => vi.spyOn(console, 'log').mockImplementation(() => undefined);

  it('delivers a burn attested only after it left the window', async () => {
    const log = quiet();
    const gate = memory();
    expect(await pass(gate, [burn(1)], unattested)).not.toHaveBeenCalled();
    expect(await pass(gate, [], () => Promise.resolve(ATTESTED as never))).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('forgets a burn once it is delivered', async () => {
    const log = quiet();
    const gate = memory();
    await pass(gate, [burn(1)], unattested);
    expect((await list(gate))['ethereum-sepolia']?.pending).toEqual([tx(1)]);
    await pass(gate, [], () => Promise.resolve(ATTESTED as never));
    expect(await list(gate)).toEqual({});
    log.mockRestore();
  });

  it('forgets a burn after 24 hours and says it gave up', async () => {
    const log = quiet();
    const gate = memory();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    await pass(gate, [burn(1)], unattested);
    clock.mockReturnValue(1_000 + GIVE_UP_MS + 1);
    await expect(pass(gate, [], unattested)).rejects.toThrow('1 problem');
    expect(await list(gate)).toEqual({});
    clock.mockRestore();
    log.mockRestore();
  });

  it('keeps at most 5 burns of a chain, never pushing out a stored one', async () => {
    const log = quiet();
    const gate = memory();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    await pass(gate, [burn(1), burn(2)], unattested);
    clock.mockReturnValue(2_000);
    await pass(gate, [3, 4, 5, 6].map(burn), unattested);
    expect((await list(gate))['ethereum-sepolia']?.pending).toEqual([1, 2, 3, 4, 5].map(tx));
    clock.mockRestore();
    log.mockRestore();
  });

  it('writes the list only when it changed', async () => {
    const log = quiet();
    const gate = memory();
    const remember = vi.spyOn(gate, 'remember');
    await pass(gate, [burn(1)], unattested);
    await pass(gate, [], unattested);
    expect(remember).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('retries a remembered burn after one failed head read', async () => {
    const log = quiet();
    const gate = memory();
    await pass(gate, [burn(1)], unattested);
    const receive = vi.fn(arrival);
    const reader: ChainReader = {
      head: vi.fn().mockRejectedValueOnce(new Error('rpc down')).mockResolvedValue(HEAD),
      burns: () => Promise.resolve([]),
    };
    await relay(
      () => ({ ...wiring([], arrival).wire(), burnReader: () => reader, receiveClient: () => ({ receive }) }),
      main(),
      gate,
    );
    expect(receive).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('treats a bad stored list as empty', async () => {
    const log = quiet();
    const gate = memory();
    await gate.remember(main().treasury.id, '{"ethereum-sepolia":{"next":"0","pending":[7]}}');
    await expect(pass(gate, [burn(1)], () => Promise.resolve(ATTESTED as never))).resolves.toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('keeps a burn whose delivery the network fee ceiling refused', async () => {
    const log = quiet();
    const gate = memory();
    const refused = () => Promise.reject(new Error('Total fee 4300000000 exceeds the maximum uint32 value'));
    const reader: ChainReader = { head: () => Promise.resolve(HEAD), burns: () => Promise.resolve([burn(1)]) };
    await expect(
      relay(() => ({ ...wiring([], refused).wire(), burnReader: () => reader }), main(), gate),
    ).rejects.toThrow('problem');
    expect((await list(gate))['ethereum-sepolia']?.pending).toEqual([tx(1)]);
    log.mockRestore();
  });

  it('refills only while no Test mode payment is still on its way', async () => {
    const log = quiet();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(GIVE_UP_MS * 2);
    const record = withSandbox();
    const treasury = record.sandbox?.treasury.id ?? '';
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    let broken = false;
    const namespace: GateNamespace = {
      idFromName: (name) => name,
      get: () => ({
        fetch: (url, init) =>
          broken && url.includes('/pending')
            ? Promise.reject(new TypeError('key123'))
            : object.fetch(new Request(url, init)),
      }),
    };
    const { send, refill } = funded();
    const hour = () => run(withGate(namespace), 0, record, () => Promise.resolve(), refill, noExpiry);
    const remember = (since: number) =>
      namespaceGate(namespace).remember(
        treasury,
        JSON.stringify({ 'ethereum-sepolia': { next: '0', pending: [tx(1)], since: { [tx(1)]: since } } }),
      );
    await namespaceGate(namespace).remember(`unmatched:${treasury}`, JSON.stringify([tx(1)]));
    await remember(Date.now() - 60_000);
    await hour();
    expect(log.mock.calls.flat().join('\n')).toContain('an earlier payment has not arrived yet');
    broken = true;
    await hour();
    expect(send).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).not.toContain('key123');
    broken = false;
    await remember(Date.now() - GIVE_UP_MS - 1);
    await hour();
    expect(send).toHaveBeenCalledOnce();
    clock.mockRestore();
    log.mockRestore();
  });

  it('still retries an older burn after a failed run full of newer delivered ones', async () => {
    const log = quiet();
    const gate = memory();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    await pass(gate, [burn(9)], unattested);
    clock.mockReturnValue(2_000);
    await expect(pass(gate, [1, 2, 3, 4, 5].map(burn), () => Promise.reject(new Error('503')))).rejects.toThrow(
      'problem',
    );
    const asked = vi.fn(unattested);
    await pass(gate, [], asked);
    expect(asked).toHaveBeenCalledWith('ethereum-sepolia', tx(9));
    clock.mockRestore();
    log.mockRestore();
  });

  it.each([
    { name: 'a stranger burn', from: '0x1111111111111111111111111111111111111111', customerId: 999n, sends: 1 },
    { name: 'our own payment to a listed customer', from: sender.address, customerId: undefined, sends: 1 },
    { name: 'our own unmatched deposit', from: sender.address, customerId: 999n, sends: 0 },
  ])('holds the refill back only for what will land unmatched: $name', async ({ from, customerId, sends }) => {
    const log = quiet();
    const record = withSandbox();
    const listed = BigInt(record.sandbox?.customerIds?.[0] ?? '0');
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    const namespace: GateNamespace = {
      idFromName: (name) => name,
      get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }),
    };
    const reader: ChainReader = {
      head: () => Promise.resolve(HEAD),
      burns: () => Promise.resolve([{ ...burn(1), sender: from, customerId: customerId ?? listed }]),
    };
    const wired: WatchWiring = { ...wiring([], arrival).wire(), attestOnce: unattested, burnReader: () => reader };
    await relay(() => wired, record, namespaceGate(namespace));
    const send = vi.fn(() => Promise.resolve(tx(9)));
    await run(
      withGate(namespace),
      0,
      record,
      () => Promise.resolve(),
      () => fakeRefill({ balance: () => Promise.resolve(20_000_000n), send }),
      noExpiry,
    );
    expect(send).toHaveBeenCalledTimes(sends);
    log.mockRestore();
  });

  it.each(['pending', 'remember'] as const)(
    'relays on while the store cannot %s, naming only the error',
    async (method) => {
      const log = quiet();
      const gate = memory();
      vi.spyOn(gate, method).mockRejectedValue(new TypeError('https://store.example/key123'));
      const attest = method === 'pending' ? () => Promise.resolve(ATTESTED as never) : unattested;
      await expect(pass(gate, [burn(1)], attest)).resolves.toBeDefined();
      const lines = log.mock.calls.flat().join('\n');
      expect(lines).toContain('pending burns: TypeError');
      expect(lines).not.toContain('key123');
      log.mockRestore();
    },
  );
});

describe('the webhook routes and step', () => {
  const ask = (path: string, record: Deployments, init: RequestInit = {}) =>
    fetchPublic(new Request(`https://relayer.example${path}`, init), env, bindings, record);

  it('serves the receiver and the delivery list on a sandbox Worker only', async () => {
    expect((await ask('/webhooks', withSandbox())).status).toBe(200);
    expect((await ask('/webhook-receiver', withSandbox(), { method: 'POST', body: '{}' })).status).toBe(400);
    expect((await ask('/webhooks', main())).status).toBe(404);
    expect((await ask('/webhook-receiver', main(), { method: 'POST', body: '{}' })).status).toBe(404);
  });

  it('relays before it delivers the sandbox events, so delivery cannot stop the relayer', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const order: string[] = [];
    const hooks = () => ({
      events: () => (order.push('deliver'), Promise.reject(new TypeError('rpc down'))),
      hooks: memory(),
      targets: [],
      now: () => 0,
    });
    await expect(
      runScheduled(
        withGate(),
        0,
        withSandbox(),
        () => (order.push('relay'), Promise.resolve()),
        () => fakeRefill({ openStrays: () => Promise.resolve(2) }),
        noExpiry,
        hooks,
      ),
    ).rejects.toThrow(/^The webhook delivery failed: TypeError$/);
    expect(order).toEqual(['relay', 'deliver']);
    log.mockRestore();
  });

  it('hands the webhook step the scan the refill and expiry already use', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const seen: unknown[] = [];
    const refill = (_env: unknown, strays: unknown) => (
      seen.push(strays),
      fakeRefill({ openStrays: () => Promise.resolve(2) })
    );
    const hooks = (_env: unknown, strays: unknown) => (seen.push(strays), noHooks());
    await runScheduled(withGate(), 0, withSandbox(), () => Promise.resolve(), refill, noExpiry, hooks);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);
    log.mockRestore();
  });

  it('reads only so many transactions of the scan however much dust the treasury holds', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const stranger = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();
    const record = withSandbox();
    const { usdc, treasury } = record.sandbox ?? record;
    const dust = Array.from({ length: SETTLE_LOOKUPS + 20 }, (_, i) => ({
      from: stranger,
      ledger: 100_000 - i,
      envelopeXdr: envelopeFrom(stranger),
    }));
    const chain = transfersRpc({ usdc, treasury: treasury.id }, dust, 100_000);
    vi.stubGlobal('fetch', chain.fetch);
    let listed = 0;
    await runScheduled(
      withGate(),
      0,
      record,
      () => Promise.resolve(),
      () => fakeRefill({ openStrays: () => Promise.resolve(2) }),
      noExpiry,
      (_env, strays: LiveStrays) => ({
        ...noHooks(),
        events: async () => ((listed = (await strays.list()).length), []),
      }),
    );
    vi.unstubAllGlobals();
    expect(listed).toBe(dust.length);
    expect(chain.lookups()).toBe(SETTLE_LOOKUPS);
    log.mockRestore();
  });

  it('skips delivery when no sandbox is recorded', async () => {
    const events = vi.fn(() => Promise.resolve([]));
    await runScheduled(
      withGate(),
      0,
      main(),
      () => Promise.resolve(),
      () => fakeRefill({}),
      noExpiry,
      () => ({ events, hooks: memory(), targets: [], now: () => 0 }),
    );
    expect(events).not.toHaveBeenCalled();
  });
});

describe('where a payment the Worker relays came from', () => {
  const nonce = Buffer.alloc(32, 0x34);
  const burnTx = `0x${'ab'.repeat(32)}`;
  const attested = (receiver: string) => {
    const message = Buffer.alloc(148 + 228);
    nonce.copy(message, 12);
    Buffer.from('8fe6b999dc680ccfdd5bf7eb0974218be2542daa', 'hex').copy(message, 56);
    Buffer.from(StrKey.decodeContract('CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP')).copy(message, 76);
    Buffer.from(StrKey.decodeContract(receiver)).copy(message, 184);
    Buffer.from(sender.address.slice(2), 'hex').copy(message, 260);
    return { attestations: [{ message: `0x${message.toString('hex')}`, attestation: '0x02' }], refused: 0 };
  };
  const noted = async (gate: Gate) =>
    JSON.parse((await gate.pending(`origin:0:0x${nonce.toString('hex')}`)) ?? 'null') as unknown;
  const receive = () => Promise.resolve({ hash: 'h', events: [] });

  it('is noted by the scheduled run', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const gate = memory();
    const record = main();
    const { wire } = wiring([burn(1)], arrival);
    const own = () => ({
      ...wire(),
      attestOnce: () => Promise.resolve(attested(record.receiver.id)),
      receiveClient: () => ({ receive }),
    });
    await relay(own, record, gate);
    expect(await noted(gate)).toMatchObject({ sender: sender.address, sourceTx: tx(1) });
    log.mockRestore();
  });

  it('is noted by the relay route', async () => {
    const record = withSandbox();
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    const gates: GateNamespace = {
      idFromName: () => 'id',
      get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }),
    };
    const wire = (() => ({
      attestOnce: () => Promise.resolve(attested(record.sandbox?.receiver.id ?? '')),
      receiveClient: () => ({ receive }),
    })) as unknown as Parameters<typeof fetchPublic>[5];
    const response = await fetchPublic(
      new Request(`https://relayer.example/relay?chain=ethereum-sepolia&tx=${burnTx}`, { method: 'POST' }),
      env,
      { ...bindings, SEND_GATE: gates },
      record,
      undefined,
      wire,
    );
    expect(response.status).toBe(200);
    expect(await noted(namespaceGate(gates))).toMatchObject({ sender: sender.address, sourceTx: burnTx });
  });
});
