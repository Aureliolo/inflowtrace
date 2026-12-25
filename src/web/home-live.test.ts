import { describe, expect, it } from 'vitest';
import type { DeskView } from './desk-model.ts';
import {
  idleClock,
  isLive,
  onRevisit,
  onTestPayment,
  redrawInPlace,
  rereadDue,
  watchSettled,
  type Reread,
} from './home-live.ts';
import { sessionKey } from './pay-model.ts';

const due: Reread = { hidden: false, view: 'home', live: true, dialog: false, reading: false, idleMs: 0 };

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

describe('the Try it wiring', () => {
  const payment = { txHash: 'a', amount: '1' };

  it('ticks send for a payment the visitor made, and not for another arrival', () => {
    const ticked: string[] = [];
    const tick = (step: string): void => void ticked.push(step);
    const mine = onTestPayment(undefined, payment, false, tick);
    expect(mine).toEqual({ ...payment, arrived: false });
    expect(onTestPayment(mine, { txHash: 'b', amount: '1' }, true, tick)).toBeUndefined();
    expect(ticked).toEqual(['send']);
  });

  it('ticks settle once when the link appears, then stops watching', () => {
    let link: object | null = null;
    let run = (): void => undefined;
    let watching = false;
    let ticks = 0;
    class Fake {
      constructor(callback: () => void) {
        run = callback;
      }
      observe(): void {
        watching = true;
      }
      disconnect(): void {
        watching = false;
      }
    }
    const host = { querySelector: () => link } as unknown as Element;
    const observer = Fake as unknown as typeof MutationObserver;
    watchSettled(host, true, () => (ticks += 1), observer);
    expect(watching).toBe(false);
    watchSettled(host, false, () => (ticks += 1), observer);
    run();
    expect([watching, ticks]).toEqual([true, 0]);
    link = {};
    run();
    expect([watching, ticks]).toEqual([false, 1]);
  });

  it('draws again on a back-cache return and when a pay page in another tab saves its session', () => {
    const target = new EventTarget();
    let draws = 0;
    onRevisit(target, () => (draws += 1));
    target.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    target.dispatchEvent(Object.assign(new Event('storage'), { key: 'theme' }));
    expect(draws).toBe(0);
    target.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    target.dispatchEvent(Object.assign(new Event('storage'), { key: sessionKey('C', '43', '2') }));
    expect(draws).toBe(2);
  });
});

describe('redrawing in place', () => {
  const link = (href: string, focused: string[]) => ({
    tagName: 'A',
    attributes: [{ name: 'href', value: href }],
    closest: () => null,
    focus: () => void focused.push(href),
  });

  it('gives the focus back to the same control, even when a new one is drawn before it', () => {
    const focused: string[] = [];
    let links = [link('#a', focused), link('#b', focused)];
    const held = links[1] as unknown as Element;
    const host = {
      contains: () => true,
      querySelectorAll: (selector: string) => (selector === 'A' ? links : []),
    } as unknown as HTMLElement;
    redrawInPlace(
      host,
      () => {
        links = ['#new', '#a', '#b'].map((href) => link(href, focused));
      },
      held,
    );
    expect(focused).toEqual(['#b']);
  });
});
