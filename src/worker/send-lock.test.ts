import { describe, expect, it, vi, afterEach } from 'vitest';
import { BurnSentError } from '../burn/send.ts';
import {
  guarded,
  INFLIGHT_MS,
  KEEP_SENT,
  namespaceGate,
  QUIET_CAP_MS,
  QUIET_MS,
  namespaceHooks,
  RECEIPT_TIMEOUT_MS,
  SendBusy,
  SendGateObject,
  SendLock,
  VISITOR_DAILY,
} from './send-lock.ts';
import { memoryStorage, namespaceOf } from './testing.ts';

afterEach(() => {
  vi.useRealTimers();
});

describe('the test payment send lock', () => {
  it('refuses a second claim while a send is in flight and allows one after the worst send time', async () => {
    let now = 1_000_000;
    const lock = new SendLock(memoryStorage(), () => now);
    expect(await lock.claim()).toBe(true);
    expect(await lock.claim()).toBe(false);
    now += INFLIGHT_MS - 1;
    expect(await lock.claim()).toBe(false);
    now += 1;
    expect(await lock.claim()).toBe(true);
  });

  it('frees the flag after a send that did not happen, so the next claim passes at once', async () => {
    const lock = new SendLock(memoryStorage(), () => 5_000_000);
    expect(await lock.claim()).toBe(true);
    await lock.release(false);
    expect(await lock.claim()).toBe(true);
  });

  it('refuses a claim within a minute of a send and allows one after', async () => {
    let now = 5_000_000;
    const lock = new SendLock(memoryStorage(), () => now);
    await lock.claim();
    await lock.release(true);
    now += 59_999;
    expect(await lock.claim()).toBe(false);
    now += 1;
    expect(await lock.claim()).toBe(true);
  });

  it('lets an unspaced claim through inside the gap, so the cron is not held up by a visitor send', async () => {
    const lock = new SendLock(memoryStorage(), () => 5_000_000);
    await lock.claim();
    await lock.release(true);
    expect(await lock.claim()).toBe(false);
    expect(await lock.claim(false)).toBe(true);
    expect(await lock.claim(false)).toBe(false);
  });

  it('counts visits per visitor and day', async () => {
    let now = 10 * 86_400_000;
    const lock = new SendLock(memoryStorage(), () => now);
    expect(await lock.visits('a')).toBe(0);
    for (let i = 0; i < VISITOR_DAILY; i++) await lock.note('a');
    expect(await lock.visits('a')).toBe(VISITOR_DAILY);
    expect(await lock.visits('b')).toBe(0);
    now += 86_400_000;
    expect(await lock.visits('a')).toBe(0);
  });

  it('keeps the receive record of a refund burn', async () => {
    const lock = new SendLock(memoryStorage());
    expect(await lock.find('tx')).toBeUndefined();
    await lock.save('tx', 'base-sepolia 0xab');
    expect(await lock.find('tx')).toBe('base-sepolia 0xab');
  });

  it('keeps one list of pending burns for each treasury, through the shared object', async () => {
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    const gate = namespaceGate(namespaceOf(object));
    expect(await gate.pending('CA')).toBeUndefined();
    await gate.remember('CA', '{"a":1}');
    expect(await gate.pending('CA')).toBe('{"a":1}');
    expect(await gate.pending('CB')).toBeUndefined();
  });

  it('times out receipt waits before the flag expires', () => {
    expect(RECEIPT_TIMEOUT_MS * 2 + 60_000).toBeLessThan(INFLIGHT_MS);
  });

  it('answers an unknown path with 404 and frees no flag', async () => {
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    await object.fetch(new Request('https://gate/claim', { method: 'POST' }));
    const answer = await object.fetch(new Request('https://gate/relase', { method: 'POST' }));
    expect(answer.status).toBe(404);
    const again = await object.fetch(new Request('https://gate/claim?spaced=0', { method: 'POST' }));
    expect(await again.json()).toBe(false);
  });

  it('serves claim and release through one object and reaches it by one fixed name', async () => {
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    const names: string[] = [];
    const gate = namespaceGate({
      idFromName: (name) => (names.push(name), name),
      get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }),
    });
    expect(await gate.claim()).toBe(true);
    expect(await gate.claim()).toBe(false);
    await gate.release(false);
    expect(await gate.claim()).toBe(true);
    expect(new Set(names).size).toBe(1);
  });

  it('serves visits, notes and the refund record through the same object', async () => {
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    const gate = namespaceGate(namespaceOf(object));
    await gate.note('203.0.113.9');
    expect(await gate.visits('203.0.113.9')).toBe(1);
    expect(await gate.find('tx')).toBeUndefined();
    await gate.save('tx', 'ethereum-sepolia 0xab');
    expect(await gate.find('tx')).toBe('ethereum-sepolia 0xab');
    expect(await gate.claim(false)).toBe(true);
  });

  it('serves visits and finds without the exclusive section and keeps writes inside it', async () => {
    let exclusive = 0;
    const object = new SendGateObject({
      storage: memoryStorage(),
      blockConcurrencyWhile: (work) => ((exclusive += 1), work()),
    });
    const gate = namespaceGate(namespaceOf(object));
    await gate.find('tx');
    await gate.visits('203.0.113.9');
    expect(exclusive).toBe(0);
    await gate.save('tx', 'ethereum-sepolia 0xab');
    expect(exclusive).toBe(1);
    expect(await gate.find('tx')).toBe('ethereum-sepolia 0xab');
  });

  it('gives the key to one of two callers that claim at the same moment', async () => {
    let tail: Promise<unknown> = Promise.resolve();
    const object = new SendGateObject({
      storage: memoryStorage(),
      blockConcurrencyWhile: (work) => {
        const next = tail.then(work);
        tail = next.catch(() => undefined);
        return next;
      },
    });
    const gate = namespaceGate(namespaceOf(object));
    const won = await Promise.all([gate.claim(false, 'a'), gate.claim(false, 'b')]);
    expect(won.filter(Boolean)).toHaveLength(1);
  });

  it('builds nothing until the gate is used', () => {
    const idFromName = vi.fn();
    namespaceGate({ idFromName, get: vi.fn() });
    expect(idFromName).not.toHaveBeenCalled();
  });
});

describe('the shared send guard', () => {
  it('claims, runs and frees the flag unsent, even when the send throws', async () => {
    const lock = new SendLock(memoryStorage(), () => 5_000_000);
    await expect(guarded(lock, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await lock.claim(false)).toBe(true);
  });

  it('refuses with SendBusy while another sender holds the key, and runs nothing', async () => {
    const lock = new SendLock(memoryStorage(), () => 5_000_000);
    await lock.claim(false);
    const work = vi.fn(() => Promise.resolve(1));
    await expect(guarded(lock, work)).rejects.toBeInstanceOf(SendBusy);
    expect(work).not.toHaveBeenCalled();
  });

  it('does not let a late release of one sender free the flag of the next', async () => {
    let now = 5_000_000;
    const lock = new SendLock(memoryStorage(), () => now);
    await lock.claim(false, 'first');
    now += INFLIGHT_MS;
    await lock.claim(false, 'second');
    await lock.release(false, 'first');
    expect(await lock.claim(false, 'third')).toBe(false);
    await lock.release(false, 'second');
    expect(await lock.claim(false, 'third')).toBe(true);
  });

  const sharedGate = (): ReturnType<typeof namespaceGate> => {
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    return namespaceGate(namespaceOf(object));
  };

  it('passes the owner through the shared object, so a stale release frees nothing', async () => {
    const gate = sharedGate();
    expect(await gate.claim(false, 'a')).toBe(true);
    await gate.release(false, 'b');
    expect(await gate.claim(false, 'c')).toBe(false);
    await gate.release(false, 'a');
    expect(await gate.claim(false, 'c')).toBe(true);
  });

  it('passes a hold through the shared object, so the flag runs out after it', async () => {
    vi.useFakeTimers();
    const gate = sharedGate();
    await gate.claim(false, 'a');
    await gate.release(false, 'a', 90);
    vi.advanceTimersByTime(89_999);
    expect(await gate.claim(false, 'b')).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await gate.claim(false, 'b')).toBe(true);
  });

  it.each([true, false])('keeps the flag until it runs out when a burn may be out (spaced %s)', async (spaced) => {
    let now = 5_000_000;
    const lock = new SendLock(memoryStorage(), () => now);
    const timeout = new BurnSentError('rpc failed');
    await expect(guarded(lock, () => Promise.reject(new Error('boom')), spaced)).rejects.toThrow('boom');
    await expect(guarded(lock, () => Promise.reject(timeout), spaced)).rejects.toBe(timeout);
    now += INFLIGHT_MS - 1;
    expect(await lock.claim(false)).toBe(false);
    now += 1;
    expect(await lock.claim(false)).toBe(true);
  });

  it('starts the visitor gap only for a spaced send that went through', async () => {
    const lock = new SendLock(memoryStorage(), () => 5_000_000);
    await guarded(lock, () => Promise.resolve(1));
    expect(await lock.claim()).toBe(true);
    await lock.release(false);
    await guarded(lock, () => Promise.resolve(1), true);
    expect(await lock.claim()).toBe(false);
  });
});

describe('the quiet time after an approval', () => {
  const clocked = (): { lock: SendLock; pass: (ms: number) => void } => {
    let now = 5_000_000;
    return { lock: new SendLock(memoryStorage(), () => now), pass: (ms) => (now += ms) };
  };

  it('lasts 10 minutes from the last approval', async () => {
    const { lock, pass } = clocked();
    expect(await lock.justApproved()).toBe(false);
    await lock.approved();
    pass(QUIET_MS - 1);
    expect(await lock.justApproved()).toBe(true);
    pass(1);
    expect(await lock.justApproved()).toBe(false);
  });

  it('ends 20 minutes into a steady run of approvals, and starts again after a gap', async () => {
    const { lock, pass } = clocked();
    await lock.approved();
    for (let passed = 300_000; passed < QUIET_CAP_MS; passed += 300_000) {
      pass(300_000);
      await lock.approved();
      expect(await lock.justApproved()).toBe(true);
    }
    pass(300_000);
    await lock.approved();
    expect(await lock.justApproved()).toBe(false);
    pass(QUIET_MS);
    await lock.approved();
    expect(await lock.justApproved()).toBe(true);
  });

  it('reads an unreadable stored value as no approval', async () => {
    const storage = memoryStorage();
    await storage.put('approvedAt', 'soon');
    await storage.put('approvalsFrom', 'soon');
    expect(await new SendLock(storage).justApproved()).toBe(false);
  });
});

describe('the webhook log', () => {
  const entry = (id: string, valid = true) => ({ id, type: 'deposit.credited', at: 1, valid, body: '{}' });

  it('keeps every delivery, even a repeat of one id', async () => {
    const lock = new SendLock(memoryStorage());
    await lock.keep(entry('a'));
    await lock.keep(entry('a'));
    await lock.keep(entry('a', false));
    expect(await lock.deliveries()).toHaveLength(3);
  });

  it('remembers only the newest sent ids', async () => {
    const lock = new SendLock(memoryStorage());
    await lock.mark(Array.from({ length: KEEP_SENT }, (_, i) => `old${String(i)}`));
    await lock.mark(['new']);
    const sent = await lock.sent();
    expect(sent).toHaveLength(KEEP_SENT);
    expect(sent.at(-1)).toBe('new');
    expect(sent).not.toContain('old0');
  });

  it('reads and writes many notes in one call each through the Durable Object routes', async () => {
    const object = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    const fetch = vi.fn((url: string, init?: { method: string; body?: string }) =>
      object.fetch(new Request(url, init)),
    );
    const gate = namespaceGate({ idFromName: () => 'id', get: () => ({ fetch }) });
    await gate.rememberAll([
      ['a', '1'],
      ['b', '2'],
    ]);
    expect(await gate.pendingAll(['a', 'none', 'b'])).toEqual(['1', undefined, '2']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reaches the same log through the Durable Object routes', async () => {
    const gate = new SendGateObject({ storage: memoryStorage(), blockConcurrencyWhile: (work) => work() });
    const hooks = namespaceHooks({
      idFromName: () => 'id',
      get: () => ({ fetch: (url, init) => gate.fetch(new Request(url, init)) }),
    });
    await hooks.keep(entry('a'));
    await hooks.mark(['a']);
    expect(await hooks.sent()).toEqual(['a']);
    expect(await hooks.deliveries()).toEqual([entry('a')]);
  });
});
