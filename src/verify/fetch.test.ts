import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEADLINE_MS, verifyFetch } from './fetch.ts';

afterEach(() => vi.useRealTimers());

const dropped = (_url: string, init: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    setTimeout(() => {
      reject(new DOMException('timed out', 'TimeoutError'));
    }, 10_000);
    init.signal?.addEventListener('abort', () => {
      reject(new DOMException('timed out', 'TimeoutError'));
    });
  });

const refused = (): Promise<Response> => Promise.reject(new Error('fetch failed'));

describe('the requests of npm run verify', () => {
  it.each([
    ['drops every packet', dropped],
    ['fails at once', refused],
  ])('all end within two minutes when the network %s', async (_name, net) => {
    vi.useFakeTimers();
    const deadline = new AbortController();
    setTimeout(() => {
      deadline.abort(new DOMException('out of time', 'TimeoutError'));
    }, DEADLINE_MS);
    const fetchFn = verifyFetch(net, deadline.signal);
    let ended = 0;
    for (let i = 0; i < 200; i += 1) void fetchFn('https://node', {}).catch(() => (ended += 1));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ended).toBe(200);
  });
});
