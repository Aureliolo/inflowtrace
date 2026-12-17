import { STYLE } from '../demo/page.ts';
import type { RpcFetch } from '../scan/rpc.ts';

const EXTRA = `
nav{display:flex;gap:16px;margin-bottom:16px;font-weight:600}
form{display:grid;gap:12px;max-width:520px;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:16px}
label{display:grid;gap:4px;font-size:.9rem}
input,select,button{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:6px}
button{background:var(--ink);color:#fff;cursor:pointer}
button.secondary{background:var(--card);color:var(--ink)}
button:disabled{opacity:.5;cursor:not-allowed}
.refused{color:var(--review);font-weight:600}
.accepted{color:var(--credit);font-weight:600}
.steps{list-style:none;padding:0;margin:12px 0;display:grid;gap:8px}
.step{background:var(--card);border:1px solid var(--line);border-left:6px solid var(--line);border-radius:8px;padding:10px 14px}
.step.done{border-left-color:var(--credit)}
.step.active{border-left-color:var(--refund)}
.step.failed{border-left-color:var(--review)}
.step.skipped{color:var(--muted)}
`;

export const NAV = '<nav><a href="./">Desk</a><a href="pay.html">Pay</a></nav>';

export function mountStyle(): void {
  const style = document.createElement('style');
  style.textContent = STYLE + EXTRA;
  document.head.append(style);
}

export const byId = (id: string): HTMLElement => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The page has no #${id}.`);
  return element;
};

/** An element that must be of one kind, such as an input or a button. */
export function control<T extends HTMLElement>(id: string, kind: new () => T): T {
  const element = byId(id);
  if (!(element instanceof kind)) throw new Error(`#${id} is not a ${kind.name}.`);
  return element;
}

export const browserFetch: RpcFetch = (url, init) => fetch(url, init);
