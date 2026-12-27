import { describe, expect, it, vi } from 'vitest';
import { detailId, paymentRows } from './payments.ts';
import { mountSearch, opensSearch, stepOption, suggestHtml, suggestions, type Page } from './search-suggest.ts';
import { FakeElement, config, stray } from './testing.ts';

const T = 20_800 * 86_400;
const rows = paymentRows(
  [stray({ ledgerTime: T, amount: 30_000_000n, hookCustomerId: 99n })],
  config.treasury,
  config.customers,
  undefined,
  T,
);
const pages: Page[] = [
  { label: 'Payments', view: 'payments' },
  { label: 'Find a deposit', href: 'deposit.html' },
];
const find = (query: string) => suggestions(query, { customers: config.customers, rows, pages }, T);
const press = (key: string, more = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...more,
});

describe('instant search answers', () => {
  it('groups customers, payments and pages, and says nothing for an empty box', () => {
    expect(find('  ')).toEqual([]);
    expect(find('43').map((s) => s.group)).toContain('Customers');
    expect(find('99').map((s) => [s.group, s.view])).toContainEqual(['Payments', 'payments']);
    expect(find('99').find((s) => s.group === 'Payments')?.label).toMatch(/^3\.00 USDC, /);
    expect(find('deposit')).toContainEqual({ group: 'Pages', label: 'Find a deposit', href: 'deposit.html' });
  });

  it('names an invoice with its state and customer, open or paid', () => {
    expect(find('INV-4301').find((s) => s.group === 'Invoices')).toEqual({
      group: 'Invoices',
      label: 'INV-4301, Open, Alice Ltd, Customer 43',
      view: 'customers',
      open: '#customers-body tr[data-cid="43"] .xb',
      exact: ['INV-4301', '4301'],
    });
    const paidRows = paymentRows(
      [
        stray(
          { ledgerTime: T, amount: 11_000_220n, hookCustomerId: 999n },
          { kind: 'credit', txHash: 'bb'.repeat(32), customerId: '43' },
        ),
      ],
      config.treasury,
      config.customers,
      undefined,
      T,
    );
    const found = suggestions('inv-4301', { customers: config.customers, rows: paidRows, pages }, T);
    expect(found.map((s) => s.group)).toEqual(['Invoices', 'Payments']);
    expect(found[0]?.label).toBe('INV-4301, Paid, Alice Ltd, Customer 43');
  });

  it('lists the options with listbox roles, marks the active one and escapes the text', () => {
    const html = suggestHtml([{ group: 'Pages', label: '<b>', view: 'home' }], 0);
    expect(html).toContain('role="group" aria-label="Pages"');
    expect(html).toContain('role="option" id="sugg-0" data-i="0" aria-selected="true">&lt;b&gt;</div>');
  });

  it('moves through the options with the arrow keys and wraps', () => {
    expect(stepOption(-1, 'ArrowDown', 3)).toBe(0);
    expect(stepOption(2, 'ArrowDown', 3)).toBe(0);
    expect(stepOption(-1, 'ArrowUp', 3)).toBe(2);
    expect(stepOption(2, 'ArrowUp', 3)).toBe(1);
  });

  it('opens on Ctrl+K anywhere and on a slash only outside a field', () => {
    expect(opensSearch(press('/'), false)).toBe(true);
    expect(opensSearch(press('/'), true)).toBe(false);
    expect(opensSearch(press('k', { ctrlKey: true }), true)).toBe(true);
    expect(opensSearch(press('k'), false)).toBe(false);
    expect(opensSearch(press('k', { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(opensSearch(press('/', { altKey: true }), false)).toBe(false);
    expect(opensSearch(press('/', { shiftKey: true }), false)).toBe(true);
  });

  it('opens the very row the answer named', () => {
    const [row] = rows;
    if (!row) throw new Error('no row');
    expect(find('99').find((s) => s.group === 'Payments')?.open).toBe(
      `#payments-body .xb[aria-controls="${detailId(row)}"]`,
    );
  });
});

describe('the search box', () => {
  class Fake extends FakeElement {
    override hidden = true;
    offsetLeft = 0;
    offsetWidth = 0;
    readonly style: Record<string, string> = {};
    readonly parentElement = null;
    selected = 0;
    blurred = 0;
    private readonly heard = new Map<string, ((event: object) => void)[]>();
    addEventListener = (type: string, listener: (event: object) => void): void => {
      this.heard.set(type, [...(this.heard.get(type) ?? []), listener]);
    };
    fire(type: string, event: object = {}): { prevented: boolean } {
      const state = { prevented: false };
      const full = { target: this, preventDefault: () => void (state.prevented = true), ...event };
      for (const listener of this.heard.get(type) ?? []) listener(full);
      return state;
    }
    setAttribute = (): void => undefined;
    removeAttribute = (): void => undefined;
    closest = (): null => null;
    select = (): void => void (this.selected += 1);
    blur = (): void => {
      this.blurred += 1;
      this.fire('blur');
    };
  }

  function mounted(dialog = false, menu = false, live = () => rows, customers = config.customers) {
    const box = new Fake();
    const list = new Fake();
    const page = Object.assign(new Fake(), {
      querySelector: () => (dialog ? {} : null),
      getElementById: () => null,
    });
    vi.stubGlobal('document', page);
    vi.stubGlobal('Element', Fake);
    const setSearching = vi.fn();
    const submit = vi.fn();
    const show = vi.fn();
    const picks = { status: 'Refunded' };
    const search = mountSearch({
      box: box as unknown as HTMLInputElement,
      list: list as unknown as HTMLElement,
      customers,
      pages,
      picks,
      rows: () => live(),
      now: () => T,
      menuOpen: () => menu,
      setSearching,
      submit,
      show,
    });
    const type = (value: string): void => {
      box.value = value;
      box.fire('input');
    };
    const key = (name: string) => box.fire('keydown', { key: name });
    return { box, list, page, picks, search, setSearching, submit, show, type, key };
  }

  it('chooses an answer with the arrows and Enter, and empties the filters in place for a payment', () => {
    const { box, list, picks, show, type, key } = mounted();
    type('3.00');
    key('ArrowDown');
    expect(key('Enter').prevented).toBe(true);
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ group: 'Payments' }));
    expect(picks).toEqual({ status: '' });
    expect([list.hidden, box.blurred]).toEqual([true, 1]);
  });

  it.each(['base', 'b'])('keeps %s as a search on Enter, also after Escape, since it finds several', (text) => {
    const two = rows.flatMap((row) => [
      { ...row, domain: 6 },
      { ...row, key: 'other', domain: 6 },
    ]);
    const { box, picks, submit, show, type, key } = mounted(false, false, () => two);
    expect(suggestions(text, { customers: config.customers, rows: two, pages }, T).length).toBeGreaterThan(1);
    for (const keys of [['Enter'], ['Escape', 'Enter']]) {
      type(text);
      for (const name of keys) key(name);
    }
    expect(show).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledTimes(2);
    expect([box.value, box.blurred, picks]).toEqual([text, 0, { status: 'Refunded' }]);
  });

  it.each([
    ['the only suggestion', '3.00', 'Payments'],
    ['a pasted hash', rows[0]?.stellarTx ?? rows[0]?.sourceTx ?? '', 'Payments'],
    ['an invoice number', 'inv-4301', 'Invoices'],
    ['a customer ID', '43', 'Customers'],
  ])('takes Enter to %s, also after Escape', (_, text, group) => {
    const { submit, show, type, key } = mounted();
    for (const keys of [['Enter'], ['Escape', 'Enter']]) {
      show.mockClear();
      type(text);
      for (const name of keys) key(name);
      expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ group }));
    }
    expect(submit).not.toHaveBeenCalled();
  });

  const owing = (id: bigint, ...references: string[]) => ({
    id,
    label: `Payer ${String(id)}`,
    knownSenders: [],
    usualAmounts: [],
    openInvoices: references.map((reference) => ({ amount: 1n, reference })),
  });

  it('opens the exact invoice number on Enter, also behind four longer ones', () => {
    const longer = owing(1n, 'INV-14302', 'INV-24302', 'INV-34302', 'INV-43021');
    const { show, type, key } = mounted(false, false, () => rows, [longer, owing(2n, 'INV-4302')]);
    type('4302');
    key('Enter');
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ exact: ['INV-4302', '4302'] }));
  });

  it('opens no invoice on Enter when two carry the typed number', () => {
    const both = [owing(1n, 'INV-4302'), owing(2n, 'RE-4302')];
    const { show, submit, type, key } = mounted(false, false, () => rows, both);
    type('4302');
    key('Enter');
    expect(show).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledOnce();
  });

  it('takes Enter to the customer when both invoices with the typed number are theirs', () => {
    const { show, type, key } = mounted(false, false, () => rows, [owing(1n, 'INV-4302', 'RE-4302')]);
    type('4302');
    key('Enter');
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ group: 'Invoices' }));
  });

  it('says in the list that nothing matches, as an option that cannot be picked', () => {
    const { list, show, type, key } = mounted();
    type('nothing like it');
    expect(list.hidden).toBe(false);
    expect(list.innerHTML).toBe(
      '<div role="option" aria-disabled="true" aria-selected="false">No match on this desk</div>',
    );
    key('ArrowDown');
    expect(show).not.toHaveBeenCalled();
    expect(key('Escape').prevented).toBe(true);
    expect(list.hidden).toBe(true);
  });

  it('closes on Escape, then leaves the searching state on the next one', () => {
    const { list, setSearching, type, key } = mounted();
    type('99');
    expect(list.hidden).toBe(false);
    expect(key('Escape').prevented).toBe(true);
    expect(list.hidden).toBe(true);
    expect(setSearching).not.toHaveBeenCalled();
    key('Escape');
    expect(setSearching).toHaveBeenCalledWith(false);
  });

  it('closes on blur and brings the answers back on focus or an arrow', () => {
    const { box, list, type, key } = mounted();
    type('99');
    box.fire('blur');
    expect(list.hidden).toBe(true);
    box.fire('focus');
    expect(list.hidden).toBe(false);
    key('Escape');
    key('ArrowDown');
    expect(list.hidden).toBe(false);
  });

  it('keeps the highlight on the same answer when a newer payment arrives above it', () => {
    let now = rows;
    const { search, show, type, key } = mounted(false, false, () => now);
    type('99');
    key('ArrowDown');
    const first = now.find((row) => row.customer.includes('99'));
    if (!first) throw new Error('no payment to copy');
    now = [{ ...first, key: 'newer', time: first.time + 1 }, ...now];
    search.refresh();
    key('Enter');
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ open: expect.stringContaining(detailId(first)) as string }),
    );
  });

  it('redraws an open list when new data lands, and leaves a closed one closed', () => {
    const { list, search, type, key } = mounted();
    type('99');
    list.innerHTML = '';
    search.refresh();
    expect(list.innerHTML).toContain('USDC');
    key('Escape');
    search.refresh();
    expect(list.hidden).toBe(true);
  });

  it.each([
    ['/', {}],
    ['k', { ctrlKey: true }],
  ])('takes %s, but not while a dialog or the menu is open', (name, more) => {
    for (const [dialog, menu, taken] of [
      [false, false, true],
      [true, false, false],
      [false, true, false],
    ] as const) {
      const { box, page, setSearching } = mounted(dialog, menu);
      expect(page.fire('keydown', press(name, more)).prevented).toBe(taken);
      expect(box.selected).toBe(taken ? 1 : 0);
      expect(setSearching).toHaveBeenCalledTimes(taken ? 1 : 0);
    }
  });
});
