import { CHAINS, STELLAR_EXPLORER } from '../burn/chains.ts';
import { escapeHtml } from '../desk/html.ts';
import { BOM } from '../recovery/format.ts';
import { RPC_PACE, type RpcFetch } from '../scan/rpc.ts';
import { icon } from './icons.ts';
import { pacedFetch } from './iris.ts';

const THEMES = ['light', 'dark', 'system'] as const;
type Theme = (typeof THEMES)[number];

export const installWallet = (): string =>
  `<a class="btn wget" href="https://varialwallet.com" target="_blank" rel="noreferrer noopener">${icon('ext')}Install wallet</a>`;

export const THEME_SWITCH =
  `<div class="themes"><span>Theme</span><div class="seg" id="theme" role="group" aria-label="Theme">` +
  THEMES.map(
    (t) =>
      `<button type="button" data-theme="${t}" aria-pressed="false">${t[0]?.toUpperCase() ?? ''}${t.slice(1)}</button>`,
  ).join('') +
  `</div></div>`;

const isTheme = (value: string | null): value is Theme => THEMES.some((t) => t === value);

export function initTheme(): void {
  const apply = (theme: Theme): void => {
    document.documentElement.dataset['theme'] = theme;
    for (const button of document.querySelectorAll<HTMLElement>('#theme button'))
      button.setAttribute('aria-pressed', String(button.dataset['theme'] === theme));
  };
  const saved = localStorage.getItem('theme');
  apply(isTheme(saved) ? saved : 'system');
  document.getElementById('theme')?.addEventListener('click', ({ target }) => {
    const theme = target instanceof HTMLElement ? (target.dataset['theme'] ?? null) : null;
    if (!isTheme(theme)) return;
    localStorage.setItem('theme', theme);
    apply(theme);
  });
}

export async function onLatest<V, R>(latest: () => V, work: (view: V) => Promise<R>): Promise<[V, R]> {
  const from = latest();
  const result = await work(from);
  return latest() === from ? [from, result] : onLatest(latest, work);
}

const FORMULA = /^[=+\-@\t\r]/;
const NUMBER = /^-?\d+(\.\d+)?$/;

const EXPLORER_HOSTS = new Set(
  [STELLAR_EXPLORER, ...Object.values(CHAINS).map((c) => c.explorer)].map((url) => new URL(url).hostname),
);

export function hashInLink(input: string): string {
  if (!/^https:\/\//i.test(input) || !URL.canParse(input)) return input;
  const { hostname, pathname } = new URL(input);
  if (!EXPLORER_HOSTS.has(hostname)) return input;
  const [hash, ...more] = pathname.split('/').filter((part) => isTxHash(part) || isStellarHash(part));
  return hash !== undefined && more.length === 0 ? hash : input;
}

export const isTxHash = (text: string): boolean => /^0x[0-9a-f]{64}$/i.test(text);

export const isStellarHash = (text: string): boolean => /^[0-9a-f]{64}$/i.test(text);

const csvCell = (value: string): string => {
  const start = FORMULA.test(value) && !NUMBER.test(value) ? `'${value}` : value;
  const safe = start.replaceAll(/[;\r\n]"*(?=[=+\-@\t\r])/g, "$&'");
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export const csvText = (head: readonly string[], rows: readonly (readonly string[])[]): string =>
  BOM + [head, ...rows].map((cells) => cells.map(csvCell).join(',')).join('\n');

const ROW_WIDTHS = [100, 80, 60, 90];

export const rowsSkeletonHtml = (reading = 'Loading live data from the testnet.'): string =>
  `<div class="rows-skel" role="status"><span class="sr">${reading}</span>` +
  ROW_WIDTHS.map((width) => `<div class="skel" style="width:${String(width)}%"></div>`).join('') +
  `</div>`;

export const listLoadingHtml = (): string => `<div class="tbl">${rowsSkeletonHtml()}</div>`;

export const byId = (id: string): HTMLElement => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The page has no #${id}.`);
  return element;
};

export function control<T extends HTMLElement>(id: string, kind: new () => T): T {
  const element = byId(id);
  if (!(element instanceof kind)) throw new Error(`#${id} is not a ${kind.name}.`);
  return element;
}

export const grouped = (text: string): string =>
  text.replace(/(?<![.\d])\d{4,}/g, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ','));

export function shortId(text: string): string {
  const lead = text.startsWith('0x') ? 6 : 4;
  return text.length <= lead + 5 ? text : `${text.slice(0, lead)}…${text.slice(-4)}`;
}

const READ_MS = 10_000;
const LOOKUP_MS = 4000;

export const browserFetch: RpcFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(READ_MS) });

export const rpcFetch: RpcFetch = pacedFetch(browserFetch, RPC_PACE);

export const browserGet = (url: string): Promise<Response> => fetch(url, { signal: AbortSignal.timeout(READ_MS) });

export const irisFetch = (url: string): Promise<Response> => fetch(url, { signal: AbortSignal.timeout(LOOKUP_MS) });

export const copyHtml = (
  value: string,
  what: string,
  shown = `<span class="mono">${escapeHtml(value)}</span>`,
): string =>
  shown +
  `<button class="btn icb" type="button" data-copy="${escapeHtml(value)}" aria-label="Copy ${what}">${icon('copy')}` +
  `</button>`;

export function initMenus(): void {
  const close = (pressed?: EventTarget | null): void => {
    for (const menu of document.querySelectorAll<HTMLDetailsElement>('details.menu-pop[open]')) {
      if (pressed && menu.contains(pressed as Node)) continue;
      menu.open = false;
      if (pressed === undefined && menu.contains(document.activeElement)) menu.querySelector('summary')?.focus();
    }
  };
  document.addEventListener(
    'click',
    ({ target }) => {
      close(target);
    },
    true,
  );
  document.addEventListener('keydown', ({ key }) => {
    if (key === 'Escape') close();
  });
}

export function debounce(run: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  };
}

const PATIENCE_MS = 10_000;

export function untilDrawn(box: Node, drawn: () => boolean): void {
  if (drawn()) return;
  const over = new AbortController();
  const watch = new MutationObserver(() => {
    if (drawn()) end();
  });
  const end = (): void => {
    watch.disconnect();
    over.abort();
  };
  for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown'])
    window.addEventListener(type, end, { signal: over.signal });
  setTimeout(end, PATIENCE_MS);
  watch.observe(box, { childList: true, subtree: true });
}

const INTERACTIVE = 'a, button, input, select, label, summary';

export function initExpand(): void {
  document.addEventListener('click', ({ target }) => {
    const origin = target instanceof Element ? target : null;
    const button =
      origin?.closest<HTMLElement>('.xb') ??
      (origin?.closest(INTERACTIVE) ? null : (origin?.closest('tr')?.querySelector<HTMLElement>('.xb') ?? null));
    const detail = document.getElementById(button?.getAttribute('aria-controls') ?? '');
    if (!button || !detail) return;
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    detail.hidden = !open;
  });
}

const CONTROLS = 'a, button, input, select, summary, h2, [tabindex]';
const MARKS = [
  'id',
  'href',
  'aria-controls',
  'data-facet',
  'data-end',
  'data-clear',
  'data-ppage',
  'data-copy',
  'data-go',
  'data-open',
  'data-hist',
  'data-review',
  'data-per',
  'data-send',
  'data-example',
  'data-day',
  'data-act',
  'data-net',
  'data-method',
  'data-memo-check',
  'data-memo-retry',
  'data-memo-row',
  'data-memo-back',
];
const HALF_ENTERED = 'select, input[type="date"]';

const markOf = (element: Element): string => {
  const around = element.parentElement?.closest('section, tr[id], details[id]');
  return [
    element.tagName,
    around?.getAttribute('id') ?? around?.getAttribute('aria-label') ?? '',
    ...MARKS.map((name) => element.getAttribute(name) ?? '-'),
  ].join(' ');
};

const marked = (host: Element, mark: string): HTMLElement[] =>
  [...host.querySelectorAll<HTMLElement>(CONTROLS)].filter((element) => markOf(element) === mark);

const detailsKey = (details: Element, i: number): string => details.getAttribute('id') ?? String(i);

const rowButtons = (host: Element): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('.xb')];

const held = new WeakMap<Element, string>();

function drawHeld(host: Element): void {
  // A pressed button must still be there when the click lands.
  if (host.matches(':active')) {
    addEventListener(
      'pointerup',
      () => {
        setTimeout(() => {
          drawHeld(host);
        });
      },
      { once: true },
    );
    return;
  }
  const html = held.get(host);
  held.delete(host);
  if (html !== undefined) redraw(host, html);
}

export function redraw(host: Element, html: string, asked = false): void {
  const focused = document.activeElement;
  if (!asked && focused && host.contains(focused) && focused.matches(HALF_ENTERED)) {
    if (!held.has(host))
      host.addEventListener(
        'focusout',
        () => {
          setTimeout(() => {
            drawHeld(host);
          });
        },
        { once: true },
      );
    held.set(host, html);
    return;
  }
  held.delete(host);

  const before = rowButtons(host);
  const known = new Set(before.map((button) => button.getAttribute('aria-controls')));
  const opened = before.filter((button) => button.getAttribute('aria-expanded') === 'true');
  const unfolded = new Set([...host.querySelectorAll('details')].flatMap((d, i) => (d.open ? [detailsKey(d, i)] : [])));
  const scrolled = [...host.querySelectorAll('.table-wrap')].map((wrap) => wrap.scrollLeft);
  const inside = focused && host.contains(focused) ? focused : undefined;
  const mark = inside ? markOf(inside) : '';
  const place = inside ? marked(host, mark).indexOf(inside as HTMLElement) : -1;
  const tabindex = inside?.getAttribute('tabindex');

  host.innerHTML = html;

  const now = rowButtons(host);
  const successor = (old: Element): HTMLElement | undefined => {
    const id = old.getAttribute('aria-controls');
    const from = old.getAttribute('data-from');
    return (
      now.find((button) => button.getAttribute('aria-controls') === id) ??
      (from === null
        ? undefined
        : now.find(
            (button) => button.getAttribute('data-from') === from && !known.has(button.getAttribute('aria-controls')),
          ))
    );
  };
  for (const button of opened.map(successor)) {
    const detail = document.getElementById(button?.getAttribute('aria-controls') ?? '');
    if (!button || !detail) continue;
    button.setAttribute('aria-expanded', 'true');
    detail.hidden = false;
  }
  for (const [i, details] of [...host.querySelectorAll('details')].entries())
    if (unfolded.has(detailsKey(details, i))) details.open = true;
  for (const [i, wrap] of [...host.querySelectorAll('.table-wrap')].entries()) wrap.scrollLeft = scrolled[i] ?? 0;
  if (!inside || place < 0) return;
  const target =
    marked(host, mark)[place] ?? (inside.getAttribute('data-from') === null ? undefined : successor(inside));
  // A heading is only focusable once it is told to be.
  if (tabindex === '-1' && target?.getAttribute('tabindex') === null) target.setAttribute('tabindex', '-1');
  const disabled = (target?.getAttribute('disabled') ?? null) !== null;
  const reachable =
    disabled && target ? target.parentElement?.querySelector<HTMLElement>('button:not([disabled])') : target;
  reachable?.focus({ preventScroll: true });
}

export function focusHeading(host: Element): void {
  const heading = host.querySelector<HTMLElement>('h2');
  heading?.setAttribute('tabindex', '-1');
  heading?.focus();
}

export function announce(text: string): void {
  const box = document.getElementById('said');
  if (box) box.textContent = text;
}

function unsay(text: string): void {
  const box = document.getElementById('said');
  if (box?.textContent === text) box.textContent = '';
}

export function initCopy(): void {
  document.addEventListener('click', ({ target }) => {
    const button = target instanceof Element ? target.closest<HTMLElement>('[data-copy]') : null;
    if (!button) return;
    const part = button.querySelector('span') ?? button;
    const label = button.dataset['label'] ?? part.innerHTML;
    button.dataset['label'] = label;
    const say = (text: string): void => {
      part.textContent = text;
      announce(text);
      setTimeout(() => {
        unsay(text);
        part.innerHTML = label;
      }, 1500);
    };
    const value = button.dataset['copy'] ?? '';
    const text = button.dataset['link'] === undefined ? value : new URL(value, location.href).href;
    navigator.clipboard.writeText(text).then(
      () => {
        say('Copied');
      },
      () => {
        say('Not copied');
      },
    );
  });
}

export function detailEntry(key: string) {
  const open = (): boolean => (history.state as Record<string, unknown> | null)?.[key] === true;
  const enter = (address?: string): void => {
    history[open() ? 'replaceState' : 'pushState']({ [key]: true }, '', address);
  };
  return { open, enter };
}
