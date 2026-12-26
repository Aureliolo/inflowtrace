import { ICONS } from './icons.ts';
import type { NetworkId } from './pay-model.ts';
import { redraw } from './shared.ts';

export const STUCK_MS = 60_000;
const REFUSED_TTL_MS = 24 * 60 * 60_000;

export function redrawKeepingFocus(
  app: Element,
  html: string,
  { wasFolded, network, phone }: { wasFolded: boolean; network: NetworkId; phone: boolean },
): void {
  const held = document.activeElement instanceof HTMLElement ? document.activeElement.dataset : undefined;
  const act = held?.['act'];
  const netFocus = held?.['net'] ?? (act === 'anyway' ? network : undefined);
  const focus = netFocus ?? held?.['method'];
  const onSummary = held !== undefined && document.activeElement === document.querySelector('.netd summary');
  const netsOpen =
    wasFolded && document.querySelector(`.netd[open] [data-net="${network}"][aria-pressed="true"]`) !== null;
  const selector =
    act && act !== 'anyway'
      ? act === 'check' || act === 'change'
        ? `[data-act="${act}"]`
        : '.pay'
      : onSummary || (phone && netFocus && !netsOpen)
        ? '.netd summary'
        : focus && `[data-net="${focus}"],[data-method="${focus}"]`;
  const logo = document.querySelector('.logo');
  redraw(app, `${ICONS}<div class="co">${html}</div>`);
  if (logo) document.querySelector('.logo')?.replaceWith(logo);
  const nets = phone ? document.querySelector<HTMLDetailsElement>('.netd') : null;
  if (nets) nets.open = netsOpen;
  if (selector)
    (
      document.querySelector<HTMLElement>(selector) ??
      (act && act !== 'anyway' ? document.querySelector<HTMLElement>('[data-act]') : null)
    )?.focus();
}

export const refusal = (refusedKey: string): { tx?: unknown; at?: unknown; error?: unknown } | undefined => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(refusedKey) ?? 'null');
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
};

export function dropOldRefusal(refusedKey: string): void {
  const refusedAt = refusal(refusedKey)?.at;
  if (
    localStorage.getItem(refusedKey) !== null &&
    (typeof refusedAt !== 'number' || Date.now() - refusedAt > REFUSED_TTL_MS)
  )
    localStorage.removeItem(refusedKey);
}

export const answerWithin = <T>(request: Promise<T>): Promise<T> => {
  let timeout: number | undefined;
  const silence = new Promise<never>((_, reject) => {
    timeout = window.setTimeout(() => {
      reject(new Error('Your wallet did not answer'));
    }, STUCK_MS);
  });
  return Promise.race([request, silence]).finally(() => {
    window.clearTimeout(timeout);
  });
};
