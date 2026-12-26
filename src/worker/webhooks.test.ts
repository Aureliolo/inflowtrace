import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebhookEvent } from '../webhook/events.ts';
import { SIGNATURE_HEADER, signPayload, verifySignature } from '../webhook/sign.ts';
import {
  KEEP_DELIVERIES,
  namespaceGate,
  SendGateObject,
  SendLock,
  type Delivery,
  type GateNamespace,
} from './send-lock.ts';
import { config, NONCE, SANDBOX_TREASURY, stray, withSandboxTreasury } from '../web/testing.ts';
import { memoryStorage } from './testing.ts';
import {
  deliverPending,
  fetchDeliveries,
  fetchReceiver,
  MAX_BODY,
  MAX_ENDPOINTS,
  MAX_PER_RUN,
  liveWebhooks,
  operatorTargets,
  receiveWebhook,
  SANDBOX_SECRET,
  type Target,
  type WebhookDeps,
} from './webhooks.ts';

const NOW = 1_800_000_000;
const memory = (): SendLock => {
  const map = new Map<string, unknown>();
  return new SendLock({
    get: (key) => Promise.resolve(map.get(key)),
    put: (key, value) => (map.set(key, value), Promise.resolve()),
  });
};
const event = (n: number): WebhookEvent => ({
  id: `deposit.credited:${String(n)}`,
  type: 'deposit.credited',
  created: n,
  data: { txHash: String(n) },
});
let targetCount = 0;
const target = (post: Target['post'] = () => Promise.resolve(true), secret = 'whsec_op'): Target => ({
  key: `t${String((targetCount += 1))}`,
  secret,
  post,
});
const deps = (events: WebhookEvent[], targets: Target[], hooks = memory()): WebhookDeps => ({
  events: () => Promise.resolve(events),
  hooks,
  targets,
  now: () => NOW,
});
const post = async (
  body: string,
  over: { secret?: string; at?: number; headers?: Record<string, string> } = {},
): Promise<Request> =>
  new Request('https://worker.example/webhook-receiver', {
    method: 'POST',
    headers: {
      [SIGNATURE_HEADER]: await signPayload(over.secret ?? SANDBOX_SECRET, body, over.at ?? NOW),
      ...over.headers,
    },
    body,
  });

const unsigned = (): void => {
  beforeEach(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const hashed = new Map<string, Promise<ArrayBuffer>>();
    vi.spyOn(crypto.subtle, 'digest').mockImplementation((algorithm, data) => {
      const key = Buffer.from(data as Uint8Array).toString();
      const hash = hashed.get(key) ?? digest(algorithm, data);
      hashed.set(key, hash);
      return hash;
    });
    vi.spyOn(crypto.subtle, 'importKey').mockResolvedValue({} as CryptoKey);
    vi.spyOn(crypto.subtle, 'sign').mockResolvedValue(new ArrayBuffer(32));
  });
};

describe('delivering events', () => {
  it('posts each new event once, signed for the target, oldest first', async () => {
    const seen: { body: string; signature: string }[] = [];
    const hooks = memory();
    const run = deps(
      [event(2), event(1)],
      [target((body, signature) => (seen.push({ body, signature }), Promise.resolve(true)))],
      hooks,
    );
    expect(await deliverPending(run)).toBe('Webhooks: delivered 2 of 2 events.');
    expect(seen.map((s) => (JSON.parse(s.body) as WebhookEvent).id)).toEqual([
      'deposit.credited:1',
      'deposit.credited:2',
    ]);
    expect(await verifySignature('whsec_op', seen[0]?.body ?? '', seen[0]?.signature ?? '', NOW)).toBe(true);
    expect(await deliverPending(run)).toBe('Webhooks: delivered 0 of 0 events.');
    expect(seen).toHaveLength(2);
  });

  it('sends at most MAX_PER_RUN events in one run and the rest on the next', async () => {
    const send = vi.fn(() => Promise.resolve(true));
    const run = deps(
      Array.from({ length: MAX_PER_RUN + 2 }, (_, i) => event(i)),
      [target(send)],
    );
    await deliverPending(run);
    expect(send).toHaveBeenCalledTimes(MAX_PER_RUN);
    await deliverPending(run);
    expect(send).toHaveBeenCalledTimes(MAX_PER_RUN + 2);
  });

  it('keeps an event for the next run when a target refuses it or throws', async () => {
    let up = false;
    const run = deps(
      [event(1)],
      [
        target(() => Promise.resolve(true)),
        target(() => (up ? Promise.resolve(true) : Promise.reject(new Error('down')))),
      ],
    );
    expect(await deliverPending(run)).toBe('Webhooks: delivered 1 of 2 events.');
    up = true;
    expect(await deliverPending(run)).toBe('Webhooks: delivered 1 of 1 events.');
  });
});

describe('a long catch-up', () => {
  it('holds 1500 events for each of four endpoints as sent, and posts none twice', async () => {
    let posts = 0;
    const count = (): Target => target(() => Promise.resolve((posts += 1) > 0));
    const targets = [count(), count(), count(), count()];
    const events = Array.from({ length: 1500 }, (_, i) => event(i));
    const hooks = memory();
    await hooks.mark(targets.flatMap(({ key }) => events.slice(0, -20).map(({ id }) => `${key}|${id}`)));
    const run = deps(events, targets, hooks);
    for (let n = 0; n < 20 / MAX_PER_RUN + 1; n += 1) await deliverPending(run);
    expect(posts).toBe(80);
    expect(await hooks.sent()).toHaveLength(6000);
  });
});

describe('the sent list', () => {
  it('holds a short hash in place of the endpoint URL', async () => {
    const hooks = memory();
    const long = { ...target(), key: `https://operator.example/${'x'.repeat(1000)}` };
    await deliverPending(deps([event(1)], [long], hooks));
    expect(await hooks.sent()).toEqual([expect.stringMatching(/^[0-9a-f]{16}\|deposit\.credited:1$/)]);
  });

  it('counts a key stored with the whole URL as sent', async () => {
    const hooks = memory();
    const post = vi.fn(() => Promise.resolve(true));
    const known = target(post);
    await hooks.mark([`${known.key}|${event(1).id}`]);
    await deliverPending(deps([event(1)], [known], hooks));
    expect(post).not.toHaveBeenCalled();
  });
});

describe('one dead target', () => {
  it('never stops newer events reaching a healthy target', async () => {
    const reached: string[] = [];
    const healthy = target((body) => (reached.push((JSON.parse(body) as WebhookEvent).id), Promise.resolve(true)));
    const run = deps(
      Array.from({ length: MAX_PER_RUN + 2 }, (_, i) => event(i)),
      [healthy, target(() => Promise.resolve(false))],
    );
    for (let n = 0; n < 3; n += 1) await deliverPending(run);
    expect(reached).toHaveLength(MAX_PER_RUN + 2);
  });
});

describe('refused events', () => {
  unsigned();

  const paid = (id: string, treasury: string, amount = '1.00'): WebhookEvent => ({
    id,
    type: 'deposit.credited',
    created: 1,
    data: { amount, treasury },
  });
  const many = (prefix: string, count: number, treasury: string, amount?: string): WebhookEvent[] =>
    Array.from({ length: count }, (_, i) => paid(`${prefix}${String(i)}`, treasury, amount));

  const neverPosted = async (events: WebhookEvent[]): Promise<string[]> => {
    const posted = new Set<string>();
    let minute = 0;
    const only = target((body) => {
      const { id } = JSON.parse(body) as WebhookEvent;
      if (id.startsWith('bad')) return Promise.resolve(false);
      posted.add(id);
      return Promise.resolve(true);
    });
    const run: WebhookDeps = { ...deps(events, [only]), mainTreasury: 'main', now: () => NOW + 60 * minute };
    for (; minute < 360; minute += 1) await deliverPending(run);
    return events.map(({ id }) => id).filter((id) => !id.startsWith('bad') && !posted.has(id));
  };

  it.each([
    ['one good payment behind four refused ones', [...many('bad', 4, 'main'), paid('good', 'main')]],
    [
      'good payments at the fifth and tenth places of ten',
      [...many('bad', 4, 'main'), paid('good4', 'main'), ...many('bad-b', 4, 'main'), paid('good9', 'main')],
    ],
  ])('never costs the first kind %s', async (_, events) => {
    expect(await neverPosted([...events, paid('bad-test', 'test')])).toEqual([]);
    const flooded = await neverPosted([...events, ...many('dust', 4 * MAX_PER_RUN, 'test', '0.0000001')]);
    expect(flooded.filter((id) => id.startsWith('good'))).toEqual([]);
  });

  it.each([
    [
      'one refused event of the next kind',
      [
        ...many('bad', 5, 'main'),
        paid('bad-test', 'test'),
        paid('good-test-1', 'test'),
        paid('good-test-2', 'test'),
        paid('good-dust', 'main', '0.0000001'),
      ],
    ],
    ['three and two refused', [...many('bad', 3, 'main'), ...many('bad-t', 2, 'test'), paid('small', 'main', '0.50')]],
    ['one and four refused', [paid('bad', 'main'), ...many('bad-t', 4, 'test'), paid('small', 'main', '0.50')]],
    [
      'a flood of one later kind',
      [...many('bad', 5, 'main'), ...many('bad-t', 400, 'test'), paid('small', 'main', '0.50')],
    ],
  ])('leave the later kinds a turn despite %s', async (_, events) => {
    expect(await neverPosted(events)).toEqual([]);
  });
});

describe('a flood of dust', () => {
  it('never keeps a real event from being posted, and lets the main treasury go first', async () => {
    const reached: string[] = [];
    const paid = (id: string, amount: string, treasury: string): WebhookEvent => ({
      id,
      type: 'deposit.credited',
      created: 1,
      data: { amount, treasury },
    });
    const dust = Array.from({ length: 500 }, (_, i) => paid(`dust${String(i)}`, '0.0000001', 'main'));
    const real = Array.from({ length: MAX_PER_RUN }, (_, i) => paid(`main${String(i)}`, '1.00', 'main'));
    const refunded = { ...paid('refunded', '0.0000001', 'test'), type: 'unmatched_deposit.refunded' };
    const run = {
      ...deps(
        [...dust, paid('test', '5.00', 'test'), refunded, ...real],
        [target((body) => (reached.push((JSON.parse(body) as WebhookEvent).id), Promise.resolve(true)))],
      ),
      mainTreasury: 'main',
    };
    await deliverPending(run);
    expect(reached.sort()).toEqual(real.map((e) => e.id));
    reached.length = 0;
    await deliverPending(run);
    expect(reached.slice(0, 2).sort()).toEqual(['refunded', 'test']);
  });
});

describe('the lower ranks', () => {
  const paid = (id: string, treasury: string): WebhookEvent => ({
    id,
    type: 'deposit.credited',
    created: 1,
    data: { amount: '1.00', treasury },
  });
  const main = (n: number) => Array.from({ length: n }, (_, i) => paid(`main${String(i)}`, 'main'));
  const test = ['test0', 'test1', 'test2'].map((id) => paid(id, 'test'));
  const run = (events: WebhookEvent[], refuse: boolean) => {
    const reached: string[] = [];
    const to = target((body) => {
      const { id } = JSON.parse(body) as WebhookEvent;
      if (refuse && id.startsWith('main')) return Promise.resolve(false);
      reached.push(id);
      return Promise.resolve(true);
    });
    return { reached, deps: { ...deps(events, [to]), mainTreasury: 'main' } };
  };

  it('are posted while a target keeps refusing a full run of higher ones', async () => {
    const { reached, deps: refusing } = run([...main(MAX_PER_RUN), ...test], true);
    for (let n = 0; n < 3; n += 1) await deliverPending(refusing);
    expect(reached.sort()).toEqual(test.map((e) => e.id));
  });

  it('get a slot when more higher ones wait than one run takes', async () => {
    const { reached, deps: busy } = run([...main(MAX_PER_RUN + 1), ...test], false);
    await deliverPending(busy);
    expect(reached).toHaveLength(MAX_PER_RUN);
    expect(reached).toContain('test0');
  });
});

describe('events a target keeps refusing', () => {
  it('never hold up newer ones, within the same calls per run', async () => {
    const reached: string[] = [];
    let calls = 0;
    let minute = 0;
    const picky = target((body) => {
      calls += 1;
      const { created, id } = JSON.parse(body) as WebhookEvent;
      if (created < MAX_PER_RUN) return Promise.resolve(false);
      reached.push(id);
      return Promise.resolve(true);
    });
    const run = {
      ...deps(
        Array.from({ length: MAX_PER_RUN * 3 }, (_, i) => event(i)),
        [picky],
      ),
      now: () => NOW + 60 * minute,
    };
    for (; minute < 10; minute += 1) {
      calls = 0;
      await deliverPending(run);
      expect(calls).toBeLessThanOrEqual(MAX_PER_RUN);
    }
    expect(reached).toHaveLength(MAX_PER_RUN * 2);
  });
});

describe('the built-in receiver', () => {
  it('keeps a validly signed event as valid', async () => {
    const hooks = memory();
    const body = JSON.stringify(event(1));
    const response = await receiveWebhook(await post(body), hooks, NOW);
    expect(response.status).toBe(200);
    expect(await hooks.deliveries()).toEqual([
      { id: 'deposit.credited:1', type: 'deposit.credited', at: NOW, valid: true, body },
    ]);
  });

  it('keeps a wrongly signed event, marked invalid, and answers 400', async () => {
    const hooks = memory();
    const response = await receiveWebhook(await post(JSON.stringify(event(1)), { secret: 'whsec_other' }), hooks, NOW);
    expect(response.status).toBe(400);
    expect((await hooks.deliveries())[0]).toMatchObject({ valid: false });
  });

  it('refuses a stale timestamp', async () => {
    const hooks = memory();
    expect((await receiveWebhook(await post(JSON.stringify(event(1)), { at: NOW - 3600 }), hooks, NOW)).status).toBe(
      400,
    );
  });

  it('shows a repeat of a valid event id, so a forged copy cannot hide the real delivery', async () => {
    const hooks = memory();
    const body = JSON.stringify(event(1));
    await receiveWebhook(await post(body), hooks, NOW);
    const again = await receiveWebhook(await post(body), hooks, NOW);
    expect(await again.json()).toEqual({ valid: true });
    expect(await hooks.deliveries()).toHaveLength(2);
  });

  it('reads a signed body whose multi-byte character is split across chunks', async () => {
    const body = JSON.stringify({ ...event(1), data: { memo: 'caf' + String.fromCodePoint(0xe9) } });
    const bytes = new TextEncoder().encode(body);
    const cut = bytes.indexOf(0xc3) + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut));
        controller.enqueue(bytes.slice(cut));
        controller.close();
      },
    });
    const request = new Request('https://worker.example/webhook-receiver', {
      method: 'POST',
      body: stream,
      duplex: 'half',
      headers: { [SIGNATURE_HEADER]: await signPayload(SANDBOX_SECRET, body, NOW) },
    } as RequestInit);
    expect((await receiveWebhook(request, memory(), NOW)).status).toBe(200);
  });

  it('sends nothing again once each of 4 targets has 60 events', async () => {
    const hooks = memory();
    let sends = 0;
    const targets = Array.from({ length: 4 }, () => target(() => ((sends += 1), Promise.resolve(true))));
    const events = Array.from({ length: 60 }, (_, n) => event(n));
    for (let n = 0; n < 30; n += 1) await deliverPending(deps(events, targets, hooks));
    sends = 0;
    await deliverPending(deps(events, targets, hooks));
    expect(sends).toBe(0);
  });

  it('keeps only the newest few deliveries', async () => {
    const hooks = memory();
    for (let n = 0; n < KEEP_DELIVERIES + 3; n += 1)
      await receiveWebhook(await post(JSON.stringify(event(n))), hooks, NOW);
    const kept = await hooks.deliveries();
    expect(kept).toHaveLength(KEEP_DELIVERIES);
    expect(kept[0]?.id).toBe(`deposit.credited:${String(KEEP_DELIVERIES + 2)}`);
  });

  it('refuses a body over the cap without keeping it', async () => {
    const hooks = memory();
    expect((await receiveWebhook(await post('x'.repeat(MAX_BODY + 1)), hooks, NOW)).status).toBe(413);
    expect(
      (await receiveWebhook(await post('{}', { headers: { 'content-length': String(MAX_BODY + 1) } }), hooks, NOW))
        .status,
    ).toBe(413);
    expect(await hooks.deliveries()).toEqual([]);
  });

  it('stops reading a chunked body with no content-length once it passes the cap', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (pulled >= 1024 * 1024) c.close();
        else {
          pulled += chunk.length;
          c.enqueue(chunk);
        }
      },
    });
    const request = new Request('https://worker.example/webhook-receiver', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect((await receiveWebhook(request, memory(), NOW)).status).toBe(413);
    expect(pulled).toBeLessThan(MAX_BODY * 4);
  });

  it('keeps a body that is not JSON without an id', async () => {
    const hooks = memory();
    await receiveWebhook(await post('not json'), hooks, NOW);
    expect((await hooks.deliveries())[0]).toMatchObject({ id: '', type: '', valid: true });
  });
});

describe('the receiver and delivery routes', () => {
  const allow =
    (ok = true) =>
    () =>
      Promise.resolve(ok);
  const read = (init: RequestInit = {}) => new Request('https://worker.example/webhooks', init);

  it('rate limits the receiver before it reads the body', async () => {
    const hooks = memory();
    expect((await fetchReceiver(await post('{}'), hooks, allow(false))).status).toBe(429);
    expect(await hooks.deliveries()).toEqual([]);
  });

  it('answers only POST on the receiver', async () => {
    expect(
      (await fetchReceiver(new Request('https://worker.example/webhook-receiver'), memory(), allow())).status,
    ).toBe(404);
  });

  it('lists the kept deliveries to the desk origin only', async () => {
    const hooks = memory();
    const entry: Delivery = { id: 'a', type: 't', at: NOW, valid: true, body: '{}' };
    await hooks.keep(entry);
    const ok = await fetchDeliveries(read({ headers: { origin: 'https://inflowtrace.paradisia.ch' } }), hooks, allow());
    expect(await ok.json()).toEqual([entry]);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://inflowtrace.paradisia.ch');
    expect((await fetchDeliveries(read({ headers: { origin: 'https://evil.example' } }), hooks, allow())).status).toBe(
      403,
    );
    expect((await fetchDeliveries(read(), hooks, allow(false))).status).toBe(429);
    expect((await fetchDeliveries(read({ method: 'POST' }), hooks, allow())).status).toBe(404);
  });
});

describe('the operator endpoints', () => {
  const urls = (list: string): Record<string, string> => ({ WEBHOOK_SECRET: 'whsec_op', WEBHOOK_URLS: list });

  it('sends nothing without a secret', () => {
    expect(operatorTargets({ WEBHOOK_URLS: 'https://hooks.example/a' })).toEqual([]);
  });

  it('keeps only https URLs, at most MAX_ENDPOINTS of them', () => {
    const list = [
      'http://plain.example',
      'not a url',
      ...Array.from({ length: MAX_ENDPOINTS + 1 }, (_, i) => `https://hooks.example/${String(i)}`),
    ].join(', ');
    expect(operatorTargets(urls(list)).map(({ key }) => key)).toEqual(
      Array.from({ length: MAX_ENDPOINTS }, (_, i) => `https://hooks.example/${String(i)}`),
    );
  });

  it('posts the body with the signature header, without following redirects', async () => {
    const fetchFn = vi.fn(() => Promise.resolve(new Response('', { status: 202 })));
    const [only] = operatorTargets(urls('https://hooks.example/a'), fetchFn);
    expect(await only?.post('{}', 't=1,v1=ab', 1)).toBe(true);
    expect(fetchFn).toHaveBeenCalledWith(
      'https://hooks.example/a',
      expect.objectContaining({
        method: 'POST',
        body: '{}',
        redirect: 'manual',
        signal: expect.any(AbortSignal) as AbortSignal,
        headers: expect.objectContaining({ [SIGNATURE_HEADER]: 't=1,v1=ab' }) as object,
      }),
    );
  });

  it('counts a non-2xx answer as a failure', async () => {
    const [only] = operatorTargets(urls('https://hooks.example/a'), () =>
      Promise.resolve(new Response('', { status: 500 })),
    );
    expect(await only?.post('{}', 'x', 1)).toBe(false);
  });
});

describe('the live webhook step and the main treasury', () => {
  const namespace = (): GateNamespace => {
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    return {
      idFromName: () => 'id',
      get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }),
    };
  };
  const operator = { WEBHOOK_SECRET: 'whsec_op', WEBHOOK_URLS: 'https://hooks.example/a' };
  const strays = { items: () => Promise.resolve([]) };
  const rpc = vi.fn(() =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: { latestLedger: 100 } }) }),
  );

  it('reads the main treasury only when an operator endpoint is set', async () => {
    await liveWebhooks({}, namespace(), strays, config, rpc).events();
    expect(rpc).not.toHaveBeenCalled();
    await liveWebhooks(operator, namespace(), strays, config, rpc).events();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('keeps the built-in receiver to Test mode events', async () => {
    const sent: string[] = [];
    const live = liveWebhooks(operator, namespace(), strays, config, rpc);
    const main = { ...event(1), data: { treasury: config.deployments.treasury.id } };
    await deliverPending({
      ...live,
      events: () => Promise.resolve([main]),
      targets: live.targets.map((t) => ({ ...t, post: () => (sent.push(t.key), Promise.resolve(true)) })),
    });
    expect(sent).toEqual(['https://hooks.example/a']);
  });

  it.each([
    { env: { WEBHOOK_URLS: 'https://hooks.example/a' }, missing: 'WEBHOOK_SECRET is not set' },
    { env: { WEBHOOK_SECRET: 'whsec_op', WEBHOOK_URLS: 'http://hooks.example/a' }, missing: 'it has no https URL' },
  ])('says why nothing reaches the endpoints: $missing', ({ env, missing }) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    liveWebhooks(env, namespace(), strays, config, rpc);
    expect(log).toHaveBeenCalledWith(`WEBHOOK_URLS is set, but no event is sent to it: ${missing}.`);
    log.mockRestore();
  });

  it('has only the operator endpoints when no sandbox is recorded', () => {
    const deployments = { ...config.deployments };
    delete deployments.sandbox;
    const live = liveWebhooks(operator, namespace(), strays, { ...config, deployments }, rpc);
    expect(live.targets.map((t) => t.key)).toEqual(['https://hooks.example/a']);
  });

  it('adds the source transaction to a Test mode deposit', async () => {
    const gates = namespace();
    const burnTx = `0x${'b'.repeat(64)}`;
    await namespaceGate(gates).remember(`origin:0:${NONCE}`, JSON.stringify({ sender: 's', sourceTx: burnTx }));
    const sandboxed = withSandboxTreasury(SANDBOX_TREASURY);
    const live = liveWebhooks({}, gates, { items: () => Promise.resolve([stray()]) }, sandboxed, rpc);
    expect((await live.events())[0]?.data['sourceTx']).toBe(burnTx);
  });

  it('still returns the other events when the main treasury cannot be read', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const live = liveWebhooks(operator, namespace(), strays, config, () => Promise.reject(new TypeError('down')));
    expect(await live.events()).toEqual([]);
    expect(log).toHaveBeenCalledWith('main treasury events: TypeError');
  });
});
