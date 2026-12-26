import { describe, expect, it } from 'vitest';
import type { DeskView } from './desk-model.ts';
import { idleClock, isLive, onRevisit, onTestPayment, rereadDue, type Reread } from './home-live.ts';

const due: Reread = { hidden: false, view: 'home', live: true, card: false, dialog: false, reading: false, idleMs: 0 };

describe('reading again', () => {
  it('reads on Home and Payments only, while someone is there and nothing else is going on', () => {
    expect(rereadDue(due)).toBe(true);
    expect(rereadDue({ ...due, view: 'payments', idleMs: 29 * 60_000 })).toBe(true);
    for (const off of [
      { hidden: true },
      { view: 'unmatched' },
      { live: false },
      { dialog: true },
      { reading: true },
      { idleMs: 30 * 60_000 },
    ])
      expect(rereadDue({ ...due, ...off })).toBe(false);
  });

  it('reads in Test mode only while no unfinished deposit card is shown, whatever the main desk says', () => {
    const empty: Reread = { ...due, view: 'sandbox', live: false };
    expect(rereadDue(empty)).toBe(true);
    for (const off of [{ card: true }, { hidden: true }, { dialog: true }, { idleMs: 30 * 60_000 }])
      expect(rereadDue({ ...empty, ...off })).toBe(false);
  });

  it('counts the time since the visitor last did something', () => {
    const target = new EventTarget();
    let now = 0;
    const idle = idleClock(target, () => now);
    now = 5000;
    expect(idle()).toBe(5000);
    target.dispatchEvent(new Event('keydown'));
    expect(idle()).toBe(0);
  });

  it('calls a view live only after a live read that has not failed', () => {
    expect(isLive(undefined, false)).toBe(false);
    expect(isLive({ savedAt: 1 } as DeskView, false)).toBe(false);
    expect(isLive({} as DeskView, true)).toBe(false);
    expect(isLive({} as DeskView, false)).toBe(true);
  });
});

describe('the visitor own payment', () => {
  const payment = { txHash: 'a', amount: '1' };

  it('keeps a payment the visitor made, and not another arrival', () => {
    const mine = onTestPayment(undefined, payment, false);
    expect(mine).toEqual({ ...payment, arrived: false });
    expect(onTestPayment(mine, { txHash: 'b', amount: '1' }, true)).toBeUndefined();
  });

  it('draws again on a back-cache return', () => {
    const target = new EventTarget();
    let draws = 0;
    onRevisit(target, () => (draws += 1));
    target.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(draws).toBe(0);
    target.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(draws).toBe(1);
  });
});
