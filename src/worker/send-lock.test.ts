import { describe, expect, it, vi } from 'vitest';
import { INFLIGHT_MS, namespaceGate, RECEIPT_TIMEOUT_MS, SendGateObject, SendLock } from './send-lock.ts';

function storage() {
  const map = new Map<string, unknown>();
  return { get: (key: string) => Promise.resolve(map.get(key)), put: (key: string, value: number) => (map.set(key, value), Promise.resolve()) };
}

describe('the test payment send lock', () => {
  it('refuses a second claim while a send is in flight and allows one after the worst send time', async () => {
    let now = 1_000_000;
    const lock = new SendLock(storage(), () => now);
    expect(await lock.claim()).toBe(true);
    expect(await lock.claim()).toBe(false);
    now += INFLIGHT_MS - 1;
    expect(await lock.claim()).toBe(false);
    now += 1;
    expect(await lock.claim()).toBe(true);
  });

  it('frees the flag after a send that did not happen, so the next claim passes at once', async () => {
    const lock = new SendLock(storage(), () => 5_000_000);
    expect(await lock.claim()).toBe(true);
    await lock.release(false);
    expect(await lock.claim()).toBe(true);
  });

  it('refuses a claim within a minute of a send and allows one after', async () => {
    let now = 5_000_000;
    const lock = new SendLock(storage(), () => now);
    await lock.claim();
    await lock.release(true);
    now += 59_999;
    expect(await lock.claim()).toBe(false);
    now += 1;
    expect(await lock.claim()).toBe(true);
  });

  it('times out receipt waits before the flag expires', () => {
    expect(RECEIPT_TIMEOUT_MS * 2 + 60_000).toBeLessThan(INFLIGHT_MS);
  });

  it('serves claim and release through one object and reaches it by one fixed name', async () => {
    const object = new SendGateObject({ storage: storage(), blockConcurrencyWhile: (work) => work() });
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

  it('builds nothing until the gate is used', () => {
    const idFromName = vi.fn();
    namespaceGate({ idFromName, get: vi.fn() });
    expect(idFromName).not.toHaveBeenCalled();
  });
});
