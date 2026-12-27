import type { Customer } from '../recovery/types.ts';
import type { DeskViews } from './desk-shell.ts';
import { idQuery, searchChipHtml } from './filters.ts';
import { filterLine, type PaymentRow, type PaymentsState } from './payments.ts';
import { mountSearch, suggestions, type Page, type Suggestion } from './search-suggest.ts';
import { byId, control, debounce } from './shared.ts';

const SEARCH_MS = 200;
let beyondCustomers = false;

export function applySearch(): number {
  const raw = control('top-search', HTMLInputElement).value;
  for (const slot of document.querySelectorAll('[data-search-chip]')) slot.innerHTML = searchChipHtml(raw);
  const query = raw.trim().toLowerCase();
  const id = idQuery(query);
  let shown = 0;
  for (const row of document.querySelectorAll<HTMLElement>('#customers-body tbody tr[data-search]')) {
    const match =
      id === undefined ? (row.dataset['search'] ?? '').toLowerCase().includes(query) : row.dataset['cid'] === id;
    if (match) shown += 1;
    const detail = row.nextElementSibling;
    row.hidden = !match;
    if (detail instanceof HTMLElement)
      detail.hidden = !match || row.querySelector('.xb')?.getAttribute('aria-expanded') !== 'true';
  }
  const none = document.querySelector<HTMLElement>('#customers-body [data-none]');
  if (none) none.hidden = shown !== 0;
  const said = none?.querySelector('b');
  if (said) said.textContent = `No customers match${beyondCustomers ? ', but the search box lists other results' : ''}`;
  return shown;
}

interface DeskSearchHost {
  views: DeskViews;
  customers: readonly Customer[];
  paying: PaymentsState;
  phone: MediaQueryList;
  rows: () => readonly PaymentRow[];
  now: () => number;
  view: () => string;
  go: (next: string, push: boolean) => void;
  showPayments: () => void;
  showUnmatched: () => void;
  followSelection: () => void;
  focusTitle: () => void;
}

export function mountDeskSearch(host: DeskSearchHost) {
  const searchBox = control('top-search', HTMLInputElement);
  const topBar = byId('search-open').closest('.top');
  const setSearching = (open: boolean): void => {
    topBar?.classList.toggle('searching', open);
    byId('search-open').setAttribute('aria-expanded', String(open));
    byId('search-open').setAttribute('aria-label', open ? 'Close search' : 'Search');
    if (open) searchBox.focus();
  };
  let applied = '';
  function refilter(): void {
    applied = searchBox.value;
    const data = { customers: host.customers, rows: host.rows(), pages: [] };
    const listed = suggestions(applied, data, host.now());
    beyondCustomers = listed.some((s) => s.group !== 'Customers');
    host.paying.elsewhere = listed.some((s) => s.group !== 'Payments');
    const customers = applySearch();
    host.paying.page = 0;
    host.showPayments();
    host.showUnmatched();
    host.followSelection();
    if (host.view() === 'payments') sayPayments();
    else byId('filtered').textContent = host.view() === 'customers' ? customersLine(customers) : '';
  }
  const customersLine = (count: number): string =>
    count === 0 ? 'No customers match' : `${String(count)} ${count === 1 ? 'customer' : 'customers'}`;
  function sayPayments(): void {
    byId('filtered').textContent = filterLine(host.rows(), host.paying, host.now());
  }
  function clearSearch(): void {
    search.close();
    setSearching(false);
    if (searchBox.value === '') return;
    searchBox.value = '';
    refilter();
  }
  const PAGES: readonly Page[] = [
    ...host.views.map(([id, label]) => ({ label, view: id })),
    { label: 'Find a deposit', href: 'deposit.html' },
  ];
  function showPick(pick: Pick<Suggestion, 'href' | 'view' | 'find' | 'open'>): void {
    if (pick.href !== undefined) {
      location.assign(pick.href);
      return;
    }
    searchBox.value = pick.find ?? '';
    host.go(pick.view ?? '', true);
    refilter();
    if (pick.open === undefined) {
      host.focusTitle();
      return;
    }
    const row = document.querySelector<HTMLElement>(pick.open);
    if (row?.getAttribute('aria-expanded') === 'false') row.click();
    row?.focus();
  }
  const search = mountSearch({
    box: searchBox,
    list: byId('top-suggest'),
    customers: host.customers,
    pages: PAGES,
    picks: host.paying.picks,
    rows: host.rows,
    now: host.now,
    menuOpen: () => byId('side').classList.contains('open'),
    setSearching,
    submit: () => {
      if (searchBox.value.trim() !== '' && !['payments', 'customers', 'unmatched'].includes(host.view()))
        host.go('payments', true);
      refilter();
      setSearching(false);
    },
    show: showPick,
  });
  const typed = debounce(() => {
    if (searchBox.value !== applied) refilter();
  }, SEARCH_MS);
  searchBox.addEventListener('input', typed);
  byId('search-open').addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  byId('search-open').addEventListener('click', () => {
    const open = !(topBar?.classList.contains('searching') ?? false);
    if (!open) searchBox.blur();
    setSearching(open);
  });
  document.addEventListener('click', (event) => {
    const { target } = event;
    if (!(target instanceof Element)) return;
    const found = target.closest<HTMLElement>('[data-find]');
    if (found) {
      event.preventDefault();
      showPick({ view: 'payments', find: found.dataset['find'] ?? '' });
    }
    if (!target.closest('[data-clear-search]')) return;
    clearSearch();
    if (host.phone.matches) host.focusTitle();
    else searchBox.focus();
  });
  return {
    clear: clearSearch,
    refresh: (): void => {
      search.refresh();
    },
    sayPayments,
  };
}
