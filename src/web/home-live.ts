import { isSaved, type DeskView } from './desk-model.ts';
import type { Mine } from './home.ts';

export const REREAD_MS = 60_000;
const IDLE_MS = 30 * 60_000;

export const isLive = (view: DeskView | undefined, failed: boolean): boolean =>
  view !== undefined && !isSaved(view) && !failed;

export interface Reread {
  hidden: boolean;
  view: string;
  live: boolean;
  card: boolean;
  dialog: boolean;
  reading: boolean;
  idleMs: number;
}

export const rereadDue = ({ hidden, view, live, card, dialog, reading, idleMs }: Reread): boolean =>
  !hidden &&
  !dialog &&
  idleMs < IDLE_MS &&
  (view === 'sandbox' ? !card : ['home', 'payments'].includes(view) && live && !reading);

export function idleClock(target: EventTarget, now: () => number = Date.now): () => number {
  let at = now();
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'scroll'])
    target.addEventListener(
      type,
      () => {
        at = now();
      },
      { capture: true, passive: true },
    );
  return () => now() - at;
}

export function onTestPayment(
  mine: Mine | undefined,
  payment: { txHash: string; amount: string },
  arrived: boolean,
): Mine | undefined {
  if (arrived && payment.txHash !== mine?.txHash) return undefined;
  return { txHash: payment.txHash, amount: payment.amount, arrived };
}

export function onRevisit(target: EventTarget, redraw: () => void): void {
  target.addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) redraw();
  });
}
