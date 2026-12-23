import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyHtml, debounce, rpcFetch } from './shared.ts';

const ask = () => rpcFetch('https://rpc.test', { method: 'POST', headers: {}, body: '{}' });

describe('rpcFetch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks a refused call once more', async () => {
    const fetchFn = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ status: 200 });
    vi.stubGlobal('fetch', fetchFn);
    const answer = ask();
    await vi.runAllTimersAsync();
    await expect(answer).resolves.toEqual({ status: 200 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not ask again after a call that timed out, so a stalled read ends after one time limit', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    vi.stubGlobal('fetch', fetchFn);
    const failed = expect(ask()).rejects.toThrow('timed out');
    await vi.runAllTimersAsync();
    await failed;
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('has at most six calls open at once', async () => {
    const answers: (() => void)[] = [];
    const fetchFn = vi.fn(
      () =>
        new Promise((resolve) =>
          answers.push(() => {
            resolve({ status: 200 });
          }),
        ),
    );
    vi.stubGlobal('fetch', fetchFn);
    const all = Array.from({ length: 8 }, ask);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFn).toHaveBeenCalledTimes(6);
    while (answers.length > 0) {
      answers.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    }
    await Promise.all(all);
  });
});

describe('debounce', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs a search once, after the typing pauses', () => {
    const run = vi.fn();
    const typed = debounce(run, 200);
    typed();
    vi.advanceTimersByTime(150);
    typed();
    vi.advanceTimersByTime(150);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('copyHtml', () => {
  it('gives a copy button that copies exactly the text it shows', () => {
    const html = copyHtml('CABC<1>', 'treasury contract ID');
    expect(html).toContain('<span class="mono">CABC&lt;1&gt;</span>');
    expect(html).toContain('data-copy="CABC&lt;1&gt;" aria-label="Copy treasury contract ID"');
  });
});
