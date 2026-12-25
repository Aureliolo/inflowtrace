import { isSaved, type DeskView } from './desk-model.ts';
import type { Mine, TryStep } from './home.ts';
import { SESSION_PREFIX } from './pay-model.ts';

export const REREAD_MS = 60_000;
const IDLE_MS = 30 * 60_000;
export const SETTLED_LINK = '#sandbox-card .dc-steps [data-f="tx"]';
const UNKEYED = new Set(['aria-controls', 'aria-expanded', 'disabled', 'style']);

export const isLive = (view: DeskView | undefined, failed: boolean): boolean =>
  view !== undefined && !isSaved(view) && !failed;

export interface Reread {
  hidden: boolean;
  view: string;
  live: boolean;
  dialog: boolean;
  reading: boolean;
  idleMs: number;
}

export const rereadDue = ({ hidden, view, live, dialog, reading, idleMs }: Reread): boolean =>
  !hidden && (view === 'home' || view === 'payments') && live && !dialog && !reading && idleMs < IDLE_MS;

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
  tick: (step: TryStep) => void,
): Mine | undefined {
  if (arrived && payment.txHash !== mine?.txHash) return undefined;
  tick('send');
  return { txHash: payment.txHash, amount: payment.amount, arrived };
}

export function watchSettled(
  host: Element,
  done: boolean,
  tick: () => void,
  Observer: typeof MutationObserver = MutationObserver,
): void {
  if (done) return;
  const observer = new Observer(() => {
    if (!host.querySelector(SETTLED_LINK)) return;
    observer.disconnect();
    tick();
  });
  observer.observe(host, { childList: true, subtree: true });
}

export function onRevisit(target: EventTarget, redraw: () => void): void {
  target.addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) redraw();
  });
  target.addEventListener('storage', (event) => {
    if ((event as StorageEvent).key?.startsWith(SESSION_PREFIX)) redraw();
  });
}

const identity = (element: Element): string =>
  [
    element.closest('tr')?.textContent ?? '',
    element.tagName,
    ...[...element.attributes].filter(({ name }) => !UNKEYED.has(name)).map(({ value }) => value),
  ].join('|');

export function redrawInPlace(host: HTMLElement, draw: () => void, active: Element | null): void {
  const open = new Set([...host.querySelectorAll('.xb[aria-expanded="true"]')].map(identity));
  const focused = active !== null && host.contains(active) ? active : undefined;
  const alike = (): HTMLElement[] => (focused ? [...host.querySelectorAll<HTMLElement>(focused.tagName)] : []);
  const at = focused ? alike().indexOf(focused as HTMLElement) : -1;
  const wanted = focused && identity(focused);
  draw();
  for (const button of host.querySelectorAll('.xb')) {
    if (!open.has(identity(button))) continue;
    button.setAttribute('aria-expanded', 'true');
    const detail = button.closest('tr')?.nextElementSibling;
    if (detail) detail.removeAttribute('hidden');
  }
  if (!focused) return;
  const next = alike();
  (next.find((element) => identity(element) === wanted) ?? next[at])?.focus({ preventScroll: true });
}
