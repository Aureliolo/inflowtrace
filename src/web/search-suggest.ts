import { escapeHtml } from '../demo/page.ts';
import type { Customer } from '../recovery/types.ts';
import { idQuery } from './filters.ts';
import { dayOf, filterPayments, freshPayments, shownAmount, type PaymentRow } from './payments.ts';
import { customerLabel } from './stray-rows.ts';

export interface Suggestion {
  group: 'Customers' | 'Payments' | 'Pages';
  label: string;
  view?: string;
  href?: string;
  find?: string;
  open?: string;
}

export type Page = { label: string } & ({ view: string } | { href: string });

const PER_GROUP = 4;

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
      open: `#customers-body tr[data-cid="${String(c.id)}"] .xb`,
    }));
  const payments = filterPayments(rows, { ...freshPayments, query }, now)
    .slice(0, PER_GROUP)
    .map((row): Suggestion => ({
      group: 'Payments',
      label: `${row.status === 'Paid out' ? '−' : ''}${shownAmount(row)} USDC, ${row.name ?? row.customer}, ${row.status}, ${dayOf(row.time)}`,
      view: 'payments',
      find: (row.stellarTx ?? row.sourceTx ?? '').slice(0, 16),
      open: '#payments-body .xb',
    }));
  const places = pages
    .filter((page) => page.label.toLowerCase().includes(needle))
    .map((page): Suggestion => ({ group: 'Pages', ...page }));
  return [...people, ...payments, ...places];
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
}

export function opensSearch({ key, ctrlKey, metaKey, altKey }: Press, typing: boolean): boolean {
  if (altKey) return false;
  if (ctrlKey || metaKey) return key.toLowerCase() === 'k';
  return key === '/' && !typing;
}
