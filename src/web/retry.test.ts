import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retrying } from './retry.ts';

describe('the retry after a failed read', () => {
  let worked: boolean;
  let reads: number;
  let page: EventTarget & { hidden: boolean };
  const read = (): Promise<boolean> => {
    reads += 1;
    return Promise.resolve(worked);
  };
  const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
  const touch = (type: string): void => void page.dispatchEvent(new Event(type));

  beforeEach(() => {
    vi.useFakeTimers();
    [worked, reads, page] = [false, 0, Object.assign(new EventTarget(), { hidden: false })];
    vi.stubGlobal('document', page);
    vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits 15 s, 30 s, 1, 2 and 5 minutes, then stays at 5', async () => {
    await retrying(read)();
    for (const [i, wait] of [15, 30, 60, 120, 300, 300].entries()) {
      await pass(wait - 1);
      expect(reads).toBe(i + 1);
      await pass(1);
      expect(reads).toBe(i + 2);
    }
  });

  it('stops after a read that works and starts from 15 s at the next failure', async () => {
    const run = retrying(read);
    await run();
    await pass(15);
    worked = true;
    await pass(30);
    await pass(600);
    expect(reads).toBe(3);
    worked = false;
    await run();
    await pass(15);
    expect(reads).toBe(5);
  });

  it('reads nothing while the tab is hidden and once when it comes back', async () => {
    await retrying(read)();
    page.hidden = true;
    await pass(600);
    touch('visibilitychange');
    expect(reads).toBe(1);
    page.hidden = false;
    touch('visibilitychange');
    await pass(0);
    expect(reads).toBe(2);
  });

  it('stops after 30 minutes without the visitor, not while the visitor is there', async () => {
    await retrying(read)();
    for (let minute = 0; minute < 40; minute += 5) {
      touch('pointermove');
      await pass(300);
    }
    const busy = reads;
    await pass(30 * 60);
    const stopped = reads;
    await pass(60 * 60);
    expect(busy).toBeGreaterThan(8);
    expect(reads).toBe(stopped);
  });

  it('drops the waiting retry for a manual one', async () => {
    const run = retrying(read);
    await run();
    await pass(10);
    await run();
    await pass(29);
    expect(reads).toBe(2);
  });

  it('never runs two reads at once, and reads again for a call made meanwhile', async () => {
    const answers: ((value: boolean) => void)[] = [];
    const run = retrying(() => new Promise((answer) => answers.push(answer)));
    const first = run();
    void run();
    void run();
    expect(answers).toHaveLength(1);
    answers[0]?.(true);
    await pass(0);
    expect(answers).toHaveLength(2);
    answers[1]?.(true);
    await first;
    expect(answers).toHaveLength(2);
  });

  it.each(['pointermove', 'visibilitychange'])('reads at once on %s after 30 idle minutes', async (type) => {
    await retrying(read)();
    await pass(40 * 60);
    const stopped = reads;
    touch(type);
    await pass(0);
    expect(reads).toBe(stopped + 1);
  });

  it('reads at once when the connection returns after a failed read', async () => {
    const run = retrying(read);
    touch('online');
    expect(reads).toBe(0);
    await run();
    touch('online');
    await pass(0);
    expect(reads).toBe(2);
  });

  it('reads again when the connection returns during a read that then fails', async () => {
    let fail = (): void => undefined;
    const run = retrying(() => {
      reads += 1;
      if (reads > 1) return Promise.resolve(true);
      return new Promise((resolve) => {
        fail = () => {
          resolve(false);
        };
      });
    });
    const first = run();
    touch('online');
    fail();
    await first;
    expect(reads).toBe(2);
  });

  it('keeps reading after a read that throws', async () => {
    const run = retrying(() => {
      reads += 1;
      return Promise.reject(new Error('broken'));
    });
    await run();
    await pass(15);
    expect(reads).toBe(2);
  });
});
