import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Account, Contract, Keypair, nativeToScVal, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import { StrKey } from '@stellar/stellar-sdk/base';
import { bytesToHex, hexToBytes, LimitExceededRpcError } from 'viem';
import { BurnSentError } from '../burn/send.ts';
import type { BurnCall } from '../burn/plan.ts';
import { parseCustomerHook } from '../guard/hook.ts';
import { SANDBOX_FULL } from '../web/sandbox-model.ts';
import { envelopeFrom, SANDBOX_TREASURY, withSandboxTreasury } from '../web/testing.ts';
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };
import { INFLIGHT_MS, SendLock } from './send-lock.ts';
import {
  ALLOWED_ORIGIN,
  forgetLimit,
  handleTestPayment,
  liveTestPayment,
  visitorKey,
  type Availability,
  type TestPayment,
  type TestPaymentDeps,
} from './test-payment.ts';
import { TEST_PATH } from './routes.ts';
import { readSpans } from './refill.ts';
import { memoryStorage, transfersRpc } from './testing.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const RECEIVER = 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X';
const HEAD = 10_000n;
const HASH = `0x${'ab'.repeat(32)}` as const;
const config = {
  receiver: RECEIVER,
  issued: [7n, 43n],
  gate: {
    claim: vi.fn(() => Promise.resolve(true)),
    release: vi.fn(() => Promise.resolve()),
    visits: vi.fn(() => Promise.resolve(0)),
    note: vi.fn(() => Promise.resolve()),
  },
  allow: () => Promise.resolve(true),
};

type Deps = TestPaymentDeps & { send: ReturnType<typeof vi.fn> };
function deps(over: Partial<TestPaymentDeps> = {}): Deps {
  return {
    head: () => Promise.resolve(HEAD),
    visitorBurns: () => Promise.resolve([]),
    feeBps: () => Promise.resolve(1.3),
    balance: () => Promise.resolve(50_000_000n),
    openStrays: () => Promise.resolve(0),
    send: vi.fn(() => Promise.resolve(HASH)),
    ...over,
  } as Deps;
}
const post = (body: string | undefined, init: RequestInit = {}) =>
  new Request(`https://relayer.example${TEST_PATH}`, { method: 'POST', ...(body !== undefined && { body }), ...init });
const ask = (d: Deps, body: string | undefined = '{}', init?: RequestInit) =>
  handleTestPayment(post(body, init), d, config);
const error = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;

describe('the public test payment route', () => {
  beforeEach(() => {
    forgetLimit();
    config.gate.claim.mockClear();
  });

  it('reads no chain logs for repeat requests while a limit holds', async () => {
    const head = vi.fn(() => Promise.resolve(HEAD));
    const d = deps({ head, visitorBurns: () => Promise.resolve([HEAD - 20n]) });
    for (let i = 0; i < 5; i++) expect((await ask(d)).status).toBe(429);
    expect(head).toHaveBeenCalledTimes(1);
  });

  it('sends the first visit of the day to the id one edit from a customer for 1.35 USDC and the second to an id with no likely owner for 1 USDC', async () => {
    const visits = vi.spyOn(config.gate, 'visits');
    const idOf = async (count: number): Promise<Pick<TestPayment, 'customerId' | 'amount'>> => {
      visits.mockResolvedValueOnce(count);
      const { customerId, amount } = (await (await ask(deps())).json()) as TestPayment;
      return { customerId, amount };
    };
    expect(await idOf(0)).toEqual({ customerId: '443', amount: '1.35' });
    forgetLimit();
    expect(await idOf(1)).toEqual({ customerId: '999', amount: '1' });
    visits.mockRestore();
  });

  it('burns 1 USDC fast to the sandbox receiver under the named id and says it lands paid', async () => {
    const d = deps();
    const response = await ask(d, '{"customerId":7}');
    expect(response.status).toBe(200);
    expect((await response.json()) as TestPayment).toEqual({
      txHash: HASH,
      customerId: '7',
      outcome: 'paid',
      amount: '1',
    });
    const [call] = d.send.mock.calls[0] as [BurnCall];
    expect(call).toMatchObject({
      chain: 'ethereum-sepolia',
      minFinalityThreshold: 1000,
      mintRecipient: bytesToHex(StrKey.decodeContract(RECEIVER)),
    });
    expect(call.maxFee).toBeGreaterThan(0n);
    expect(call.amount - call.maxFee).toBeGreaterThanOrEqual(1_000_000n);
    expect(call.amount).toBeLessThanOrEqual(1_000_000n + 1_001n);
    expect(parseCustomerHook(hexToBytes(call.hookData))).toBe(7n);
  });

  it('burns 2 USDC when a large one is asked for', async () => {
    const d = deps();
    const answer = (await (await ask(d, '{"customerId":443,"large":true}')).json()) as TestPayment;
    expect(answer.amount).toBe('2');
    const [call] = d.send.mock.calls[0] as [BurnCall];
    expect(call.amount - call.maxFee).toBeGreaterThanOrEqual(2_000_000n);
    expect((await ask(deps(), '{"large":false}')).status).toBe(400);
  });

  it('says a stray when the id is not issued, and uses an unissued id when none is named', async () => {
    const named = (await (await ask(deps(), '{"customerId":"18446744073709551615"}')).json()) as TestPayment;
    expect(named).toMatchObject({ customerId: '18446744073709551615', outcome: 'stray' });
    for (const body of [undefined, '', '{}']) {
      const none = (await (await ask(deps(), body)).json()) as TestPayment;
      expect(none.outcome).toBe('stray');
    }
  });

  it('answers the preflight and adds CORS for the Pages origin only', async () => {
    const d = deps();
    const preflight = await handleTestPayment(
      post(undefined, { method: 'OPTIONS', headers: { origin: ALLOWED_ORIGIN } }),
      d,
      config,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(d.send).not.toHaveBeenCalled();
    const other = await ask(d, '{}', { headers: { origin: 'https://evil.example' } });
    expect(other.status).toBe(403);
    expect(other.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(d.send).not.toHaveBeenCalled();
    expect((await ask(deps())).headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
  });

  it.each([
    ['the rate limit', { allow: () => Promise.reject(new Error('binding down')) }],
    ['the visitor count', { gate: { ...config.gate, visits: () => Promise.reject(new Error('gate down')) } }],
  ])('answers JSON with CORS headers when %s throws before any send', async (_name, over) => {
    const d = deps();
    const response = await handleTestPayment(post('{}', { headers: { origin: ALLOWED_ORIGIN } }), d, {
      ...config,
      ...over,
    });
    expect(response.status).toBe(502);
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await error(response)).toContain('Try again later');
    expect(d.send).not.toHaveBeenCalled();
  });

  it('refuses other methods and other paths', async () => {
    const d = deps();
    expect(
      (await handleTestPayment(new Request(`https://relayer.example${TEST_PATH}`, { method: 'PUT' }), d, config))
        .status,
    ).toBe(405);
    expect(
      (await handleTestPayment(new Request('https://relayer.example/other', { method: 'POST', body: '{}' }), d, config))
        .status,
    ).toBe(404);
    expect(d.send).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', 'nope'],
    ['an array', '[]'],
    ['null', 'null'],
    ['an extra key', '{"customerId":7,"amount":9}'],
    ['another key only', '{"amount":9}'],
    ['a negative id', '{"customerId":-1}'],
    ['a fraction', '{"customerId":1.5}'],
    ['an unsafe integer', '{"customerId":18446744073709551615}'],
    ['a boolean', '{"customerId":true}'],
    ['a hex string', '{"customerId":"0x7"}'],
    ['an id of 2^64', '{"customerId":"18446744073709551616"}'],
    ['a padded string', '{"customerId":" 7"}'],
  ])('rejects %s with 400', async (_name, body) => {
    const d = deps();
    expect((await ask(d, body)).status).toBe(400);
    expect(d.send).not.toHaveBeenCalled();
  });

  it('rejects a body over 200 characters with 413', async () => {
    const d = deps();
    expect((await ask(d, `{"customerId":"7"${' '.repeat(300)}}`)).status).toBe(413);
    expect(d.send).not.toHaveBeenCalled();
  });

  it('rejects a body whose content-length is over 200 without reading it', async () => {
    const d = deps();
    const body = new ReadableStream();
    const request = new Request(`https://relayer.example${TEST_PATH}`, {
      method: 'POST',
      body,
      headers: { 'content-length': '5000000' },
      duplex: 'half',
    } as RequestInit);
    expect((await handleTestPayment(request, d, config)).status).toBe(413);
    expect(body.locked).toBe(false);
  });

  it('stops reading a body with no length once it passes 200 bytes', async () => {
    const d = deps();
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(new Uint8Array(100));
    });
    const request = new Request(`https://relayer.example${TEST_PATH}`, {
      method: 'POST',
      body: new ReadableStream({ pull }),
      duplex: 'half',
    } as RequestInit);
    expect((await handleTestPayment(request, d, config)).status).toBe(413);
    expect(pull.mock.calls.length).toBeLessThan(10);
  });

  it('tells a visitor the true wait from the last burn for the 10 minute gap', async () => {
    const response = await ask(deps({ visitorBurns: () => Promise.resolve([HEAD - 100n, HEAD - 20n]) }));
    expect(response.headers.get('retry-after')).toBe(String(30 * 12));
  });

  it('tells a visitor the true wait from the oldest burn for the daily limit', async () => {
    const burns = Array.from({ length: 20 }, (_, i) => HEAD - 7000n + BigInt(i) * 60n);
    const response = await ask(deps({ visitorBurns: () => Promise.resolve(burns) }));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe(String(201 * 12));
    expect(await error(response)).toBe('The daily limit of test payments is used up.');
  });

  it('tells a visitor the later of the daily and the 10 minute end when both apply', async () => {
    const burns = [HEAD - 7200n, ...Array.from({ length: 18 }, (_, i) => HEAD - 3000n + BigInt(i) * 60n), HEAD - 10n];
    const response = await ask(deps({ visitorBurns: () => Promise.resolve(burns) }));
    expect(response.headers.get('retry-after')).toBe(String(40 * 12));
  });

  it('serves the seconds left of a cached refusal and stops caching when the wait ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const head = vi.fn(() => Promise.resolve(HEAD));
      const d = deps({ head, visitorBurns: () => Promise.resolve([HEAD - 49n]) });
      expect((await ask(d)).headers.get('retry-after')).toBe('12');
      vi.advanceTimersByTime(5000);
      expect((await ask(d)).headers.get('retry-after')).toBe('7');
      expect(head).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(8000);
      await ask(d);
      expect(head).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the burn that brings the daily count under the limit', async () => {
    const burns = Array.from({ length: 21 }, (_, i) => HEAD - 7000n + BigInt(i) * 60n);
    const response = await ask(deps({ visitorBurns: () => Promise.resolve(burns) }));
    expect(response.headers.get('retry-after')).toBe(String(261 * 12));
  });

  it('never refuses an empty window for the gap, even near block zero', async () => {
    expect((await ask(deps({ head: () => Promise.resolve(10n) }))).status).toBe(200);
  });

  it('refuses a second burn within 10 minutes with 429 and counts only the wallet fast burns it is given', async () => {
    const d = deps({ visitorBurns: () => Promise.resolve([HEAD - 49n]) });
    const response = await ask(d);
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('12');
    expect(await response.json()).toEqual({
      error: 'All visitors share one test payment every 10 minutes, and one was just sent.',
      retryAfter: 12,
    });
    expect(d.send).not.toHaveBeenCalled();
    forgetLimit();
    const spent = deps({ visitorBurns: () => Promise.resolve([HEAD - 50n]) });
    expect((await ask(spent)).status).toBe(200);
  });

  it('refuses the 21st burn in a rolling 24 hours with 429', async () => {
    const calls: [bigint, bigint][] = [];
    const nineteen = Array.from({ length: 19 }, (_, i) => HEAD - 100n - BigInt(i));
    const ok = deps({
      visitorBurns: (from, to) => {
        calls.push([from, to]);
        return Promise.resolve(nineteen);
      },
    });
    expect((await ask(ok)).status).toBe(200);
    expect(calls[0]).toEqual([HEAD - 7200n, HEAD]);
    const full = deps({ visitorBurns: () => Promise.resolve([...nineteen, HEAD - 200n]) });
    const response = await ask(full);
    expect(response.status).toBe(429);
    expect(await error(response)).toContain('daily');
    expect(full.send).not.toHaveBeenCalled();
  });

  it('pauses test payments under 26 USDC', async () => {
    const low = deps({ balance: () => Promise.resolve(25_999_999n) });
    expect((await ask(low)).status).toBe(503);
    expect(low.send).not.toHaveBeenCalled();
    forgetLimit();
    expect((await ask(deps({ balance: () => Promise.resolve(26_000_000n) }))).status).toBe(200);
  });

  it('makes a fixed number of upstream calls per send and no stray scan for an issued customer', async () => {
    let calls = 0;
    const count =
      <T>(value: T) =>
      () => {
        calls += 1;
        return Promise.resolve(value);
      };
    const counted = deps({
      head: count(HEAD),
      visitorBurns: count([]),
      feeBps: count(1.3),
      balance: count(50_000_000n),
      openStrays: vi.fn(count(0)),
    });
    expect((await ask(counted, '{"customerId":7}')).status).toBe(200);
    expect(counted.openStrays).not.toHaveBeenCalled();
    expect(calls).toBe(4);
    forgetLimit();
    expect((await ask(counted, '{"customerId":999}')).status).toBe(200);
    expect(counted.openStrays).toHaveBeenCalledTimes(1);
  });

  it('refuses with 409 when five strays are already open', async () => {
    const full = deps({ openStrays: () => Promise.resolve(5) });
    const refused = await ask(full);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(SANDBOX_FULL);
    expect(full.send).not.toHaveBeenCalled();
    forgetLimit();
    expect((await ask(deps({ openStrays: () => Promise.resolve(4) }))).status).toBe(200);
  });

  it('sends a payment to an issued customer even while five strays are open', async () => {
    const full = deps({ openStrays: () => Promise.resolve(5) });
    const response = await ask(full, '{"customerId":7}');
    expect(response.status).toBe(200);
    expect(((await response.json()) as TestPayment).outcome).toBe('paid');
    expect(full.send).toHaveBeenCalledTimes(1);
  });

  it('refuses with 429 and sends nothing when another send holds the gate', async () => {
    const d = deps();
    const held = {
      ...config.gate,
      claim: vi.fn(() => Promise.resolve(false)),
      release: vi.fn(() => Promise.resolve()),
    };
    const response = await handleTestPayment(post('{}'), d, { ...config, gate: held });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(d.send).not.toHaveBeenCalled();
    expect(held.release).not.toHaveBeenCalled();
  });

  it('claims the gate after the chain reads and just before the send, and releases it as sent', async () => {
    const order: string[] = [];
    const gate = {
      ...config.gate,
      claim: () => (order.push('claim'), Promise.resolve(true)),
      release: (sent: boolean) => (order.push(`release ${String(sent)}`), Promise.resolve()),
    };
    const d = deps({
      head: () => (order.push('head'), Promise.resolve(HEAD)),
      send: vi.fn(() => (order.push('send'), Promise.resolve(HASH))),
    });
    expect((await handleTestPayment(post('{}'), d, { ...config, gate })).status).toBe(200);
    expect(order).toEqual(['head', 'claim', 'send', 'release true']);
  });

  it('never claims the gate when a limit refuses, and frees it at once, unsent, when the send fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const released: boolean[] = [];
    const claim = vi.fn(() => Promise.resolve(true));
    const gate = { ...config.gate, claim, release: (sent: boolean) => (released.push(sent), Promise.resolve()) };
    await handleTestPayment(post('{}'), deps({ visitorBurns: () => Promise.resolve([HEAD - 20n]) }), {
      ...config,
      gate,
    });
    expect(claim).not.toHaveBeenCalled();
    forgetLimit();
    await handleTestPayment(post('{}'), deps({ send: vi.fn(() => Promise.reject(new Error('boom'))) }), {
      ...config,
      gate,
    });
    log.mockRestore();
    expect(released).toEqual([false]);
  });

  it('holds every visitor for 7 minutes and counts the sender once a burn may be out', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new Map<string, unknown>();
    let now = 10 * 86_400_000;
    const gate = new SendLock(
      { get: (k) => Promise.resolve(store.get(k)), put: (k, v) => (store.set(k, v), Promise.resolve()) },
      () => now,
    );
    const timeout = new BurnSentError('rpc failed');
    expect(
      (await handleTestPayment(post('{}'), deps({ send: vi.fn(() => Promise.reject(timeout)) }), { ...config, gate }))
        .status,
    ).toBe(502);
    expect(await gate.visits('unknown')).toBe(1);
    forgetLimit();
    const second = vi.fn(() => Promise.resolve(HASH));
    const other = () => post('{}', { headers: { 'cf-connecting-ip': '203.0.113.2' } });
    now += 61_000;
    forgetLimit();
    expect((await handleTestPayment(other(), deps({ send: second }), { ...config, gate })).status).toBe(429);
    expect(second).not.toHaveBeenCalled();
    now += INFLIGHT_MS - 61_000;
    forgetLimit();
    expect((await handleTestPayment(other(), deps({ send: second }), { ...config, gate })).status).toBe(200);
    log.mockRestore();
  });

  it.each([
    ['stays counted while its receipt is awaited', () => new Promise<typeof HASH>(() => undefined)],
    ['is counted once after it lands', () => Promise.resolve(HASH)],
  ])('counts the sender as soon as the burn hash is known: one that %s', async (_name, receipt) => {
    const gate = new SendLock(memoryStorage(), () => 1_000_000);
    const send = vi.fn(async (_call: BurnCall, sent?: () => Promise<void>) => {
      await sent?.();
      return receipt();
    });
    const answer = handleTestPayment(post('{}'), deps({ send }), { ...config, gate });
    await vi.waitFor(async () => {
      expect(await gate.visits('unknown')).toBe(1);
    });
    await Promise.race([answer, sleep(10)]);
    expect(await gate.visits('unknown')).toBe(1);
  });

  it('counts nothing and keeps no gap when the send fails before any receipt wait', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new Map<string, unknown>();
    const gate = new SendLock(
      { get: (k) => Promise.resolve(store.get(k)), put: (k, v) => (store.set(k, v), Promise.resolve()) },
      () => 1_000_000,
    );
    expect(
      (
        await handleTestPayment(post('{}'), deps({ send: vi.fn(() => Promise.reject(new Error('boom'))) }), {
          ...config,
          gate,
        })
      ).status,
    ).toBe(502);
    expect(await gate.visits('unknown')).toBe(0);
    expect((await handleTestPayment(post('{}'), deps(), { ...config, gate })).status).toBe(200);
    log.mockRestore();
  });

  it('runs the work under keepAlive so a disconnect cannot strand the gate', async () => {
    const gate = new SendLock(memoryStorage());
    const keepAlive = vi.fn<(work: Promise<unknown>) => void>();
    await handleTestPayment(post('{}'), deps(), { ...config, gate, keepAlive });
    expect(keepAlive).toHaveBeenCalledOnce();
    await expect(keepAlive.mock.calls[0]?.[0]).resolves.toBeInstanceOf(Response);
    expect(await gate.claim(false)).toBe(true);
  });

  it('answers 429 before any chain read when the visitor is over the rate limit, keyed on the connecting address', async () => {
    const head = vi.fn(() => Promise.resolve(HEAD));
    const d = deps({ head });
    const allow = vi.fn(() => Promise.resolve(false));
    const response = await handleTestPayment(post('{}', { headers: { 'cf-connecting-ip': '203.0.113.9' } }), d, {
      ...config,
      allow,
    });
    expect(response.status).toBe(429);
    expect(allow).toHaveBeenCalledWith('203.0.113.9');
    expect(head).not.toHaveBeenCalled();
    expect(config.gate.claim).not.toHaveBeenCalled();
  });

  it('remembers a 409 and a 503 for a minute like a 429', async () => {
    const strays = vi.fn(() => Promise.resolve(5));
    const full = deps({ openStrays: strays });
    for (let i = 0; i < 4; i++) expect((await ask(full)).status).toBe(409);
    expect(strays).toHaveBeenCalledTimes(1);
    forgetLimit();
    const balance = vi.fn(() => Promise.resolve(0n));
    const low = deps({ balance });
    for (let i = 0; i < 4; i++) expect((await ask(low)).status).toBe(503);
    expect(balance).toHaveBeenCalledTimes(1);
  });

  it('does not let a remembered 409 refuse a payment to an issued customer', async () => {
    const full = deps({ openStrays: () => Promise.resolve(5) });
    expect((await ask(full)).status).toBe(409);
    expect((await ask(full, '{"customerId":7}')).status).toBe(200);
  });

  it('answers a plain 503 and logs no stack when the deps cannot be built', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await handleTestPayment(
      post('{}'),
      () => {
        throw new Error('bad key 0xSECRET');
      },
      config,
    );
    expect(response.status).toBe(503);
    expect(await error(response)).not.toContain('SECRET');
    expect(log.mock.calls.flat().join(' ')).not.toContain('SECRET');
    log.mockRestore();
  });

  it('answers 502 with a fixed text and logs no secret when the chain fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const secret = 'https://rpc.example/v3/KEY123';
    const response = await ask(deps({ head: () => Promise.reject(new Error(`request to ${secret} failed`)) }));
    expect(response.status).toBe(502);
    expect(response.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    const text = await response.text();
    expect(text).not.toContain('KEY123');
    expect(JSON.stringify(log.mock.calls)).not.toContain('KEY123');
    log.mockRestore();
    expect((await ask(deps())).status).toBe(200);
  });

  it('says in a 502 whether nothing was sent', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const body = async (over: Parameters<typeof deps>[0]): Promise<unknown> => {
      forgetLimit();
      return (await ask(deps(over))).json();
    };
    expect(await body({ send: vi.fn(() => Promise.reject(new Error('boom'))) })).toMatchObject({ nothingSent: true });
    expect(await body({ head: () => Promise.reject(new Error('rpc')) })).toMatchObject({ nothingSent: true });
    expect(await body({ send: vi.fn(() => Promise.reject(new BurnSentError('lost'))) })).not.toHaveProperty(
      'nothingSent',
    );
    log.mockRestore();
  });

  it('answers 502 when the burn itself fails and frees the lock', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = deps({ send: vi.fn(() => Promise.reject(new Error('boom'))) });
    expect((await ask(broken)).status).toBe(502);
    log.mockRestore();
    expect((await ask(deps())).status).toBe(200);
  });
});

describe('asking whether a test payment can be sent', () => {
  beforeEach(() => {
    forgetLimit();
  });

  const look = async (d: Deps, over: Partial<typeof config> = {}): Promise<Availability> =>
    (await (
      await handleTestPayment(new Request(`https://relayer.example${TEST_PATH}`), d, { ...config, ...over })
    ).json()) as Availability;

  it('answers without sending and reads the chain once a minute', async () => {
    const head = vi.fn(() => Promise.resolve(HEAD));
    const d = deps({ head });
    for (let i = 0; i < 4; i++) expect(await look(d)).toEqual({ customerId: '443', left: 2 });
    expect(head).toHaveBeenCalledTimes(1);
    expect(d.send).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the gap',
      { visitorBurns: () => Promise.resolve([HEAD - 20n]) },
      {
        status: 429,
        error: 'All visitors share one test payment every 10 minutes, and one was just sent.',
        retryAfter: 360,
      },
    ],
    [
      'the shared limit',
      { visitorBurns: () => Promise.resolve(Array.from({ length: 20 }, (_, i) => HEAD - 7000n + BigInt(i) * 60n)) },
      { status: 429, error: 'The daily limit of test payments is used up.', retryAfter: 2412 },
    ],
    [
      'a low wallet',
      { balance: () => Promise.resolve(0n) },
      { status: 503, error: 'The Test mode wallet is low on test USDC, so test payments are paused.', retryAfter: 60 },
    ],
    [
      'five open deposits',
      { openStrays: () => Promise.resolve(5) },
      { status: 409, error: SANDBOX_FULL, retryAfter: 60 },
    ],
  ])('names %s and its wait', async (_name, over, refused) => {
    expect((await look(deps(over))).refused).toEqual(refused);
  });

  it("names the visitor's own limit at the second payment with no chain read", async () => {
    const head = vi.fn(() => Promise.resolve(HEAD));
    const at = (visits: number) => ({ gate: { ...config.gate, visits: vi.fn(() => Promise.resolve(visits)) } });
    expect((await look(deps(), at(1))).refused).toBeUndefined();
    const answer = await look(deps({ head }), at(2));
    expect(answer.refused?.error).toBe('Each internet connection can send 2 test payments a day.');
    expect(answer.refused?.retryAfter).toBeGreaterThan(0);
    expect(head).not.toHaveBeenCalled();
  });

  it('counts against its own allowance, so asking never uses up the sends', async () => {
    const allow = vi.fn(() => Promise.resolve(true));
    await look(deps(), { allow });
    expect(allow).toHaveBeenCalledWith('check:unknown');
  });

  it('reads the open deposits again after a 409, so settling one lets the check and the send through', async () => {
    let open = 5;
    const d = deps({ openStrays: () => Promise.resolve(open) });
    expect((await ask(d)).status).toBe(409);
    expect((await look(d)).refused?.status).toBe(409);
    open = 4;
    expect(await look(d)).toEqual({ customerId: '443', left: 2 });
    expect((await ask(d, '{"customerId":443}')).status).toBe(200);
  });

  it('names the gap between payments, not the open deposits it stored before', async () => {
    let burns: bigint[] = [];
    const d = deps({ openStrays: () => Promise.resolve(5), visitorBurns: () => Promise.resolve(burns) });
    expect((await ask(d)).status).toBe(409);
    burns = [HEAD - 1n];
    expect((await look(d)).refused?.status).toBe(429);
  });

  it('forgets a clear answer once a payment is sent', async () => {
    const head = vi.fn(() => Promise.resolve(HEAD));
    const d = deps({ head });
    await look(d);
    await ask(d);
    await look(d);
    expect(head).toHaveBeenCalledTimes(3);
  });
});

describe('the per-visitor daily allowance', () => {
  const from = (ip: string) => ({ headers: { 'cf-connecting-ip': ip } });

  it('stops a visitor who used the day, before any chain read, so one script cannot drain the shared allowance', async () => {
    const head = vi.fn(() => Promise.resolve(HEAD));
    const store = new Map<string, unknown>();
    let now = 10 * 86_400_000;
    const gate = new SendLock(
      { get: (k) => Promise.resolve(store.get(k)), put: (k, v) => (store.set(k, v), Promise.resolve()) },
      () => (now += 61_000),
    );
    const results: number[] = [];
    for (let i = 0; i < 3; i++) {
      forgetLimit();
      results.push(
        (await handleTestPayment(post('{}', from('203.0.113.9')), deps({ head }), { ...config, gate })).status,
      );
    }
    expect(results).toEqual([200, 200, 429]);
    expect(head).toHaveBeenCalledTimes(2);
    expect((await handleTestPayment(post('{}', from('203.0.113.10')), deps(), { ...config, gate })).status).toBe(200);
  });

  it('counts a failed send for nobody', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const note = vi.fn(() => Promise.resolve());
    await handleTestPayment(
      post('{}', from('203.0.113.9')),
      deps({ send: vi.fn(() => Promise.reject(new Error('boom'))) }),
      { ...config, gate: { ...config.gate, note } },
    );
    log.mockRestore();
    expect(note).not.toHaveBeenCalled();
  });

  it('answers a bad body before it spends a rate-limit call or a chain read', async () => {
    const allow = vi.fn(() => Promise.resolve(true));
    const head = vi.fn(() => Promise.resolve(HEAD));
    expect((await handleTestPayment(post('nope'), deps({ head }), { ...config, allow })).status).toBe(400);
    expect(allow).not.toHaveBeenCalled();
    expect(head).not.toHaveBeenCalled();
  });

  it('keys an IPv6 visitor on its /64, so a rotating host address gains nothing', () => {
    expect(visitorKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:0db8:0001:0002');
    expect(visitorKey('2001:DB8:1:2::1')).toBe('2001:0db8:0001:0002');
    expect(visitorKey('2001:db8::')).toBe('2001:0db8:0000:0000');
    expect(visitorKey('::1')).toBe('0000:0000:0000:0000');
    expect(visitorKey('203.0.113.9')).toBe('203.0.113.9');
    expect(visitorKey('::ffff:203.0.113.9')).toBe('::ffff:203.0.113.9');
  });

  it('hands the rate limiter the /64 key', async () => {
    const allow = vi.fn(() => Promise.resolve(true));
    await handleTestPayment(post('{}', from('2001:db8:1:2:aaaa:bbbb:cccc:dddd')), deps(), { ...config, allow });
    expect(allow).toHaveBeenCalledWith('2001:0db8:0001:0002');
  });
});

describe('reading the visitor burn spans', () => {
  const limited = (): LimitExceededRpcError => new LimitExceededRpcError(new Error('busy'));

  it('reads one span at a time and joins them in order', async () => {
    let open = 0;
    const read = vi.fn(async (from: bigint) => {
      open += 1;
      await Promise.resolve();
      expect(open).toBe(1);
      open -= 1;
      return [from];
    });
    expect(await readSpans(0n, 25n, 10n, read)).toEqual([0n, 10n, 20n]);
    expect(read.mock.calls).toEqual([
      [0n, 9n],
      [10n, 19n],
      [20n, 25n],
    ]);
  });

  it('retries a span once after a rate limit', async () => {
    vi.useFakeTimers();
    const read = vi.fn().mockRejectedValueOnce(limited()).mockResolvedValue([5n]);
    const result = readSpans(0n, 9n, 10n, read);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toEqual([5n]);
    expect(read).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('gives up when the retry is limited too, and passes other errors on', async () => {
    vi.useFakeTimers();
    const twice = readSpans(0n, 9n, 10n, vi.fn().mockRejectedValue(limited()));
    const caught = expect(twice).rejects.toBeInstanceOf(LimitExceededRpcError);
    await vi.advanceTimersByTimeAsync(1000);
    await caught;
    vi.useRealTimers();
    await expect(readSpans(0n, 9n, 10n, vi.fn().mockRejectedValue(new Error('x')))).rejects.toThrow('x');
  });
});

describe('the open deposits a live test payment counts', () => {
  const LATEST = 100_000;
  const web = withSandboxTreasury(SANDBOX_TREASURY);
  const { usdc, receiver } = web.deployments.sandbox ?? web.deployments;
  const stranger = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();
  const dust = Array.from({ length: 40 }, (_, i) => ({
    from: stranger,
    ledger: LATEST - i,
    envelopeXdr: envelopeFrom(stranger),
  }));

  const arrival = (): string => {
    const message = Buffer.alloc(148 + 228);
    Buffer.from('8fe6b999dc680ccfdd5bf7eb0974218be2542daa', 'hex').copy(message, 56);
    Buffer.from(StrKey.decodeContract('CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP')).copy(message, 76);
    Buffer.from(StrKey.decodeContract(receiver.id)).copy(message, 184);
    Buffer.from(sandboxSender.address.slice(2), 'hex').copy(message, 260);
    return new TransactionBuilder(new Account(stranger, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(new Contract(receiver.id).call('receive', nativeToScVal(message)))
      .setTimeout(0)
      .build()
      .toEnvelope()
      .toXdr('base64');
  };

  const count = async (transfers: Parameters<typeof transfersRpc>[1]): Promise<number> => {
    const chain = transfersRpc({ usdc, treasury: SANDBOX_TREASURY }, transfers, LATEST);
    vi.stubGlobal('fetch', chain.fetch);
    try {
      return await liveTestPayment({ EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}` }, web).openStrays();
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it('stays inside its request budget under many small foreign transfers', async () => {
    await expect(count(dust)).resolves.toBe(0);
  });

  it('still counts a test deposit of its own that is older than the dust', async () => {
    const own = { from: receiver.id, ledger: LATEST - 1000, envelopeXdr: arrival() };
    await expect(count([...dust, own])).resolves.toBe(1);
  });
});
