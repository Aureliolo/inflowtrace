import { escapeHtml } from '../demo/page.ts';
import type { RpcFetch } from '../scan/rpc.ts';

const THEMES = ['light', 'dark', 'system'] as const;
type Theme = (typeof THEMES)[number];

export const THEME_SWITCH = `<div class="themes"><span>Theme</span><div class="seg" id="theme" role="group" aria-label="Theme">${THEMES.map((t) => `<button type="button" data-theme="${t}" aria-pressed="false">${t[0]?.toUpperCase() ?? ''}${t.slice(1)}</button>`).join('')}</div></div>`;

const isTheme = (value: string | null): value is Theme => THEMES.some((t) => t === value);

export function initTheme(): void {
  const apply = (theme: Theme): void => {
    document.documentElement.dataset['theme'] = theme;
    for (const button of document.querySelectorAll<HTMLElement>('#theme button')) button.setAttribute('aria-pressed', String(button.dataset['theme'] === theme));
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

export const browserFetch: RpcFetch = (url, init) => fetch(url, init);

export const copyButton = (value: string, label: string, what: string): string => `<button type="button" class="btn copy" data-copy="${escapeHtml(value)}" aria-label="${escapeHtml(what)}">${escapeHtml(label)}</button>`;

export function initExpand(): void {
  document.addEventListener('click', ({ target }) => {
    const button = target instanceof Element ? target.closest<HTMLElement>('.xb') : null;
    const detail = document.getElementById(button?.getAttribute('aria-controls') ?? '');
    if (!button || !detail) return;
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    detail.hidden = !open;
  });
}

export function initCopy(): void {
  document.addEventListener('click', ({ target }) => {
    const button = target instanceof Element ? target.closest<HTMLElement>('[data-copy]') : null;
    if (!button) return;
    const label = button.dataset['label'] ?? button.innerHTML;
    button.dataset['label'] = label;
    const say = (text: string): void => {
      button.textContent = text;
      setTimeout(() => {
        button.innerHTML = label;
      }, 1500);
    };
    navigator.clipboard.writeText(button.dataset['copy'] ?? '').then(() => { say('Copied'); }, () => { say('Not copied'); });
  });
}
