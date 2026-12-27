import { escapeHtml } from '../desk/html.ts';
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
  exact?: readonly string[];
}

export type Page = { label: string } & ({ view: string } | { href: string });

const PER_GROUP = 4;
const REFERENCE_MIN = 3;

const names = (s: Suggestion, typed: string): boolean => s.exact?.some((key) => key.toLowerCase() === typed) === true;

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
        exact: [invoice.reference, invoice.reference.replace(/^\D+/, '')],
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
      exact: [String(c.id)],
    }));
  const payments = filterPayments(rows, { ...freshPayments, query }, now)
    .slice(0, PER_GROUP)
    .map((row): Suggestion => ({
      group: 'Payments',
      label: `${row.status === 'Paid out' ? '−' : ''}${shownAmount(row)} USDC, ${row.name ?? row.customer}, ${row.status}, ${dayOf(row.time)}`,
      view: 'payments',
      find: (row.stellarTx ?? row.sourceTx ?? '').slice(0, 16),
      open: `#payments-body .xb[aria-controls="${detailId(row)}"]`,
      exact: [row.stellarTx, row.refundTx, row.sourceTx].filter((hash) => hash !== undefined),
    }));
  const places = pages
    .filter((page) => page.label.toLowerCase().includes(needle))
    .map((page): Suggestion => ({ group: 'Pages', ...page }));
  const invoices = invoiceSuggestions(needle, customers, rows)
    .sort((a, b) => Number(names(b, needle)) - Number(names(a, needle)))
    .slice(0, PER_GROUP);
  return [...people, ...invoices, ...payments, ...places];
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

const NO_MATCH = '<div role="option" aria-disabled="true" aria-selected="false">No match on this desk</div>';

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
  now: () => number;
  menuOpen: () => boolean;
  setSearching: (open: boolean) => void;
  submit: () => void;
  show: (pick: Suggestion) => void;
}

const targetOf = ({ group, view, href, open }: Suggestion): string => [group, view, href, open].join(' ');

export function mountSearch(desk: SearchBox): { refresh: () => void; close: () => void } {
  const { box, list } = desk;
  let found: readonly Suggestion[] = [];
  let asked = '';
  let active = -1;

  function paint(): void {
    const open = asked.trim() !== '';
    list.innerHTML = open && found.length === 0 ? NO_MATCH : suggestHtml(found, active);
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
      if (found.length === 0) answer(box.value);
      const typed = box.value.trim().toLowerCase();
      const named = found.filter((s) => names(s, typed));
      const [first] = named;
      const twins = first?.group === 'Invoices' && named.some((s) => s.group === 'Invoices' && s.open !== first.open);
      const pick = found[active] ?? (found.length === 1 ? found[0] : twins ? undefined : first);
      if (pick) {
        event.preventDefault();
        choose(pick);
        return;
      }
      close();
      desk.submit();
    } else if (key === 'Escape') {
      if (list.hidden) desk.setSearching(false);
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
  };
}
