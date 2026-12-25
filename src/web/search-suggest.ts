import { escapeHtml } from '../demo/page.ts';
import type { Customer } from '../recovery/types.ts';
import { idQuery, type Picks } from './filters.ts';
import {
  customerInvoices,
  detailId,
  dayOf,
  filterPayments,
  freshPayments,
  shownAmount,
  type PaymentRow,
} from './payments.ts';
import { customerLabel } from './stray-rows.ts';

export interface Suggestion {
  group: 'Customers' | 'Invoices' | 'Payments' | 'Pages';
  label: string;
  view?: string;
  href?: string;
  find?: string;
  open?: string;
}

export type Page = { label: string } & ({ view: string } | { href: string });

const PER_GROUP = 4;
const REFERENCE_MIN = 3;

const customerRow = (id: bigint): string => `#customers-body tr[data-cid="${String(id)}"] .xb`;

function invoiceSuggestions(needle: string, customers: readonly Customer[], rows: readonly PaymentRow[]): Suggestion[] {
  if (needle.length < REFERENCE_MIN) return [];
  return customers.flatMap((c) => {
    const { open, settled } = customerInvoices(c, rows);
    return [
      ...open.map((invoice) => ({ invoice, state: 'Open' })),
      ...settled.map(({ invoice }) => ({ invoice, state: 'Paid' })),
    ]
      .filter(({ invoice }) => invoice.reference.toLowerCase().includes(needle))
      .map(({ invoice, state }): Suggestion => ({
        group: 'Invoices',
        label: `${invoice.reference}, ${state}, ${customerLabel(c.id, customers)}`,
        view: 'customers',
        open: customerRow(c.id),
      }));
  });
}

export function suggestions(
  query: string,
  { customers, rows, pages }: { customers: readonly Customer[]; rows: readonly PaymentRow[]; pages: readonly Page[] },
  now: number,
): Suggestion[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [];
  const id = idQuery(needle);
  const people = customers
    .filter((c) =>
      id === undefined ? customerLabel(c.id, customers).toLowerCase().includes(needle) : String(c.id) === id,
    )
    .slice(0, PER_GROUP)
    .map((c): Suggestion => ({
      group: 'Customers',
      label: customerLabel(c.id, customers),
      view: 'customers',
      open: customerRow(c.id),
    }));
  const payments = filterPayments(rows, { ...freshPayments, query }, now)
    .slice(0, PER_GROUP)
    .map((row): Suggestion => ({
      group: 'Payments',
      label: `${row.status === 'Paid out' ? '−' : ''}${shownAmount(row)} USDC, ${row.name ?? row.customer}, ${row.status}, ${dayOf(row.time)}`,
      view: 'payments',
      find: (row.stellarTx ?? row.sourceTx ?? '').slice(0, 16),
      open: `#payments-body .xb[aria-controls="${detailId(row)}"]`,
    }));
  const places = pages
    .filter((page) => page.label.toLowerCase().includes(needle))
    .map((page): Suggestion => ({ group: 'Pages', ...page }));
  const invoices = invoiceSuggestions(needle, customers, rows).slice(0, PER_GROUP);
  return [...people, ...invoices, ...payments, ...places];
}

export function enterTarget(
  found: readonly Suggestion[],
  query: string,
  view: string,
  rows: readonly PaymentRow[],
): Suggestion | 'payments' | undefined {
  const needle = query.trim().toLowerCase();
  const invoice = found.find((s) => s.group === 'Invoices' && s.label.toLowerCase().startsWith(`${needle},`));
  if (invoice) return invoice;
  if (view === 'customers' && found.some((s) => s.group === 'Customers')) return undefined;
  if (!found.some((s) => s.group === 'Payments')) return found[0];
  const unmatched = (): boolean =>
    filterPayments(rows, { ...freshPayments, query }, 0).some((row) => row.status === 'Unmatched');
  return view === 'unmatched' && unmatched() ? undefined : 'payments';
}

export function suggestHtml(found: readonly Suggestion[], active: number): string {
  return [...new Set(found.map((s) => s.group))]
    .map(
      (group) =>
        `<div role="group" aria-label="${group}"><div class="sugg-h" aria-hidden="true">${group}</div>` +
        found
          .map((s, i) =>
            s.group === group
              ? `<div role="option" id="sugg-${String(i)}" data-i="${String(i)}" aria-selected="${String(i === active)}">` +
                `${escapeHtml(s.label)}</div>`
              : '',
          )
          .join('') +
        `</div>`,
    )
    .join('');
}

export function stepOption(active: number, key: 'ArrowDown' | 'ArrowUp', count: number): number {
  if (key === 'ArrowDown') return (active + 1) % count;
  return active <= 0 ? count - 1 : active - 1;
}

interface Press {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export function opensSearch({ key, ctrlKey, metaKey, altKey, shiftKey }: Press, typing: boolean): boolean {
  if (altKey) return false;
  if (ctrlKey || metaKey) return !shiftKey && key.toLowerCase() === 'k';
  // Swiss and German keyboards type "/" with Shift.
  return key === '/' && !typing;
}

interface SearchBox {
  box: HTMLInputElement;
  list: HTMLElement;
  customers: readonly Customer[];
  pages: readonly Page[];
  picks: Picks;
  rows: () => readonly PaymentRow[];
  view: () => string;
  now: () => number;
  menuOpen: () => boolean;
  setSearching: (open: boolean) => void;
  submit: (to?: 'payments') => void;
  show: (pick: Suggestion) => void;
}

const targetOf = ({ group, view, href, open }: Suggestion): string => [group, view, href, open].join(' ');

export function mountSearch(desk: SearchBox): { refresh: () => void; close: () => void; pagesOnly: () => boolean } {
  const { box, list } = desk;
  let found: readonly Suggestion[] = [];
  let asked = '';
  let active = -1;

  function paint(): void {
    const open = found.length > 0;
    list.innerHTML = suggestHtml(found, active);
    list.hidden = !open;
    box.setAttribute('aria-expanded', String(open));
    const field = box.parentElement;
    if (field) {
      list.style.left = `${String(field.offsetLeft)}px`;
      list.style.width = `${String(field.offsetWidth)}px`;
    }
    if (active < 0) box.removeAttribute('aria-activedescendant');
    else box.setAttribute('aria-activedescendant', `sugg-${String(active)}`);
    document.getElementById(`sugg-${String(active)}`)?.scrollIntoView({ block: 'nearest' });
  }
  function answer(query: string, keep?: Suggestion): void {
    asked = query;
    const data = { customers: desk.customers, rows: desk.rows(), pages: desk.pages };
    found = suggestions(query, data, desk.now());
    active = keep === undefined ? -1 : found.findIndex((s) => targetOf(s) === targetOf(keep));
    paint();
  }
  const close = (): void => {
    answer('');
  };
  function choose(pick: Suggestion): void {
    close();
    box.blur();
    desk.setSearching(false);
    if (pick.find !== undefined) for (const key of Object.keys(desk.picks)) desk.picks[key] = '';
    desk.show(pick);
  }

  box.addEventListener('input', () => {
    answer(box.value);
  });
  box.addEventListener('focus', () => {
    answer(box.value);
  });
  box.addEventListener('blur', () => {
    close();
    if (box.value === '') desk.setSearching(false);
  });
  box.addEventListener('keydown', (event) => {
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (found.length === 0) answer(box.value);
      if (found.length === 0) return;
      event.preventDefault();
      active = stepOption(active, key, found.length);
      paint();
    } else if (key === 'Enter') {
      const target = found[active] ?? enterTarget(found, box.value, desk.view(), desk.rows());
      if (typeof target === 'object') {
        event.preventDefault();
        choose(target);
        return;
      }
      close();
      desk.submit(target);
    } else if (key === 'Escape') {
      if (found.length === 0) desk.setSearching(false);
      else {
        event.preventDefault();
        close();
      }
    }
  });
  list.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  list.addEventListener('click', ({ target }) => {
    const option = target instanceof Element ? target.closest<HTMLElement>('[data-i]') : null;
    const pick = found[Number(option?.dataset['i'] ?? -1)];
    if (pick) choose(pick);
  });
  document.addEventListener('keydown', (event) => {
    const typing =
      event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]') !== null;
    if (desk.menuOpen() || document.querySelector('dialog[open]') || !opensSearch(event, typing)) return;
    event.preventDefault();
    desk.setSearching(true);
    box.select();
  });

  return {
    refresh: () => {
      if (asked !== '') answer(asked, found[active]);
    },
    close,
    pagesOnly: () => found.length > 0 && found.every((s) => s.group === 'Pages'),
  };
}
