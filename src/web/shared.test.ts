import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  copyHtml,
  csvText,
  debounce,
  detailEntry,
  focusHeading,
  initCopy,
  initMenus,
  onLatest,
  redraw,
  rpcFetch,
  untilDrawn,
} from './shared.ts';
import { FakeElement } from './testing.ts';

const ask = () => rpcFetch('https://rpc.test', { method: 'POST', headers: {}, body: '{}' });

afterEach(() => {
  vi.useRealTimers();
});

describe('csvText', () => {
  it('starts with a byte order mark, so that a spreadsheet reads umlauts', () => {
    expect([...new TextEncoder().encode(csvText(['Name'], [['Zürich']]))].slice(0, 3)).toEqual([0xef, 0xbb, 0xbf]);
  });
});

describe('onLatest', () => {
  it('works again when a newer view arrived while it was working', async () => {
    let shown = 'older read';
    const [from, result] = await onLatest(
      () => shown,
      (view) => {
        shown = 'newer read';
        return Promise.resolve(`arranged ${view}`);
      },
    );
    expect([from, result]).toEqual(['newer read', 'arranged newer read']);
  });
});

describe('csvText formulas', () => {
  it('defuses a formula that a semicolon split would open, and leaves other semicolons', () => {
    expect(csvText(['Memo'], [['r;=1+1;@a'], ['a; b']])).toContain("r;'=1+1;'@a\na; b");
  });

  it('defuses a formula on a new line inside a cell', () => {
    expect(csvText(['Memo'], [['x\n=1+2;']])).toContain(`"x\n'=1+2;"`);
  });

  it('defuses a formula behind quotes after a semicolon', () => {
    expect(csvText(['Memo'], [['a;"=1+2;']])).toContain(`"a;""'=1+2;"`);
  });
});

describe('rpcFetch', () => {
  beforeEach(() => vi.useFakeTimers());
  it('asks a refused call once more', async () => {
    const fetchFn = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ status: 200 });
    vi.stubGlobal('fetch', fetchFn);
    const answer = ask();
    await vi.runAllTimersAsync();
    await expect(answer).resolves.toEqual({ status: 200 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not ask again after a call that timed out, so a stalled read ends after one time limit', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    vi.stubGlobal('fetch', fetchFn);
    const failed = expect(ask()).rejects.toThrow('timed out');
    await vi.runAllTimersAsync();
    await failed;
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('has at most six calls open at once', async () => {
    const answers: (() => void)[] = [];
    const fetchFn = vi.fn(
      () =>
        new Promise((resolve) =>
          answers.push(() => {
            resolve({ status: 200 });
          }),
        ),
    );
    vi.stubGlobal('fetch', fetchFn);
    const all = Array.from({ length: 8 }, ask);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFn).toHaveBeenCalledTimes(6);
    while (answers.length > 0) {
      answers.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    }
    await Promise.all(all);
  });
});

describe('debounce', () => {
  beforeEach(() => vi.useFakeTimers());

  it('runs a search once, after the typing pauses', () => {
    const run = vi.fn();
    const typed = debounce(run, 200);
    typed();
    vi.advanceTimersByTime(150);
    typed();
    vi.advanceTimersByTime(150);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('copyHtml', () => {
  it('gives a copy button that copies exactly the text it shows', () => {
    const html = copyHtml('CABC<1>', 'treasury contract ID');
    expect(html).toContain('<span class="mono">CABC&lt;1&gt;</span>');
    expect(html).toContain('data-copy="CABC&lt;1&gt;" aria-label="Copy treasury contract ID"');
  });
});

describe('initCopy', () => {
  beforeEach(() => vi.useFakeTimers());
  const copied = async (): Promise<{ textContent: string }> => {
    const box = { textContent: '' };
    class Button extends FakeElement {
      override dataset = { copy: 'x' };
      closest(): this {
        return this;
      }
    }
    let click: (event: { target: unknown }) => void = () => undefined;
    vi.stubGlobal('Element', Button);
    vi.stubGlobal('document', {
      getElementById: () => box,
      addEventListener: (_type: string, listener: typeof click) => {
        click = listener;
      },
    });
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.resolve() } });
    initCopy();
    click({ target: new Button() });
    await Promise.resolve();
    return box;
  };

  it('says Copied to a screen reader, since the label hides the new button text', async () => {
    expect((await copied()).textContent).toBe('Copied');
  });

  it('leaves a later message in place when the copy label goes back', async () => {
    const box = await copied();
    box.textContent = 'Payment received.';
    vi.advanceTimersByTime(1500);
    expect(box.textContent).toBe('Payment received.');
  });
});

describe('initMenus', () => {
  it('closes an open More menu on a press elsewhere or Escape, not on a press inside', () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const inside = {};
    const summary = { focus: vi.fn() };
    const menu = { open: true, contains: (node: unknown) => node === inside, querySelector: () => summary };
    vi.stubGlobal('document', {
      activeElement: inside,
      querySelectorAll: () => [menu],
      addEventListener: (type: string, listen: (event: unknown) => void) => listeners.set(type, listen),
    });
    initMenus();
    listeners.get('click')?.({ target: inside });
    expect(menu.open).toBe(true);
    listeners.get('click')?.({ target: {} });
    expect(menu.open).toBe(false);
    menu.open = true;
    listeners.get('keydown')?.({ key: 'a' });
    expect(menu.open).toBe(true);
    listeners.get('keydown')?.({ key: 'Escape' });
    expect(menu.open).toBe(false);
    expect(summary.focus).toHaveBeenCalledOnce();
  });
});

describe('untilDrawn', () => {
  let change: () => void;
  let watching: boolean;
  let page: EventTarget;
  let found: boolean;
  let looked: number;
  const look = (): boolean => {
    looked += 1;
    return found;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    [watching, found, looked] = [false, false, 0];
    page = new EventTarget();
    vi.stubGlobal('window', page);
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(run: () => void) {
          change = () => {
            if (watching) run();
          };
        }
        observe(): void {
          watching = true;
        }
        disconnect(): void {
          watching = false;
        }
      },
    );
    untilDrawn({} as Node, look);
  });
  it('looks again on each change until it is drawn', () => {
    change();
    found = true;
    change();
    change();
    expect(looked).toBe(3);
  });

  it.each(['wheel', 'touchmove', 'keydown', 'pointerdown'])('stops waiting on the first %s', (type) => {
    page.dispatchEvent(new Event(type));
    expect(watching).toBe(false);
  });

  it('stops waiting after ten seconds', () => {
    vi.advanceTimersByTime(9999);
    expect(watching).toBe(true);
    vi.advanceTimersByTime(1);
    expect(watching).toBe(false);
  });
});

describe('redraw', () => {
  class Node {
    hidden: boolean;
    open = false;
    scrollLeft = 0;
    parentElement: { closest: () => Node | undefined; querySelector: (selector: string) => Node | null } | null = null;
    readonly tagName: string;
    private readonly attributes: Map<string, string>;
    constructor(tagName: string, attributes: string) {
      this.tagName = tagName;
      this.attributes = new Map(
        [...attributes.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map(([, name = '', value = '']) => [name, value]),
      );
      this.hidden = this.attributes.has('hidden');
    }
    getAttribute = (name: string): string | null => this.attributes.get(name) ?? null;
    setAttribute = (name: string, value: string): void => void this.attributes.set(name, value);
    focus = (): void => void (page.activeElement = this);
    matches = (selectors: string): boolean =>
      selectors.split(', ').some((selector) => {
        if (selector.startsWith('.')) return (this.getAttribute('class') ?? '').split(' ').includes(selector.slice(1));
        const [, tag = '', name, value] = /^([a-z0-9]*)(?:\[([a-z-]+)(?:="([^"]*)")?\])?$/.exec(selector) ?? [];
        if (tag !== '' && tag !== this.tagName) return false;
        return name === undefined
          ? tag !== ''
          : value === undefined
            ? this.attributes.has(name)
            : this.getAttribute(name) === value;
      });
  }
  let nodes: Node[] = [];
  let pressed = false;
  let left: (() => void) | undefined;
  let released: (() => void) | undefined;
  const host = {
    set innerHTML(html: string) {
      let section: Node | undefined;
      nodes = [...html.matchAll(/<([a-z0-9]+)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*\/?>/g)].map(
        ([, tag = '', attributes = '']) => {
          const node = new Node(tag, attributes);
          const around = section;
          node.parentElement = {
            closest: () => around,
            querySelector: (selector) =>
              selector === 'button:not([disabled])'
                ? (nodes.find((n) => n.tagName === 'button' && n.getAttribute('disabled') === null) ?? null)
                : null,
          };
          if (tag === 'section') section = node;
          return node;
        },
      );
    },
    querySelectorAll: (selectors: string) => nodes.filter((n) => n.matches(selectors)),
    querySelector: (selectors: string) => nodes.find((n) => n.matches(selectors)) ?? null,
    contains: (node: Node) => nodes.includes(node),
    matches: () => pressed,
    addEventListener: (_type: string, listener: () => void) => {
      left = listener;
    },
  };
  const page = {
    activeElement: null as Node | null,
    getElementById: (id: string) => nodes.find((n) => n.getAttribute('id') === id) ?? null,
  };
  const draw = (html: string): void => {
    redraw(host as unknown as Element, html);
  };
  const row = (id: string): string =>
    `<tr><td><button class="xb" type="button" aria-expanded="false" aria-controls="${id}"></button></td></tr>` +
    `<tr class="ex" id="${id}" hidden><td><button data-copy="${id}-address"></button></td></tr>`;
  const table = (rows: string): string => `<div class="table-wrap"><details><summary></summary></details>${rows}</div>`;
  const button = (id: string): Node | undefined => nodes.find((n) => n.getAttribute('aria-controls') === id);
  const element = (tag: string): Node | undefined => nodes.find((n) => n.matches(tag));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('document', page);
    vi.stubGlobal('addEventListener', (_type: string, listener: () => void) => {
      released = listener;
    });
  });
  afterEach(() => {
    pressed = false;
  });

  const by = (name: string, value: string): Node | undefined => nodes.find((n) => n.getAttribute(name) === value);
  const leave = (to: Node | null): void => {
    page.activeElement = to;
    left?.();
    vi.runAllTimers();
  };

  it('knows each control on Home by its data, so a new row never moves the focus to another', () => {
    const review = (tx: string): string => `<button class="btn" type="button" data-review="${tx}"></button>`;
    const bar = (day: string, amount: number): string =>
      `<div class="bk" data-day="${day}" tabindex="0" aria-label="${day}: ${String(amount)} USDC"></div>`;
    const all = (name: string): string => `<section aria-label="${name}"><a href="#x" data-go="x"></a></section>`;
    draw(bar('10 Dec', 1) + review('old') + all('Recent payments'));
    by('data-review', 'old')?.focus();
    draw(bar('10 Dec', 1) + review('new') + review('old') + all('Recent payments'));
    expect(page.activeElement?.getAttribute('data-review')).toBe('old');
    by('data-day', '10 Dec')?.focus();
    draw(bar('9 Dec', 1) + bar('10 Dec', 2) + all('Recent payments'));
    expect(page.activeElement?.getAttribute('data-day')).toBe('10 Dec');
    by('data-go', 'x')?.focus();
    draw(all('Inflow') + all('Recent payments'));
    expect(page.activeElement).toBe(nodes.findLast((n) => n.matches('a')));
  });

  const keepsItsControl = (name: string): void => {
    const at = (value: string): string => `<button type="button" ${name}="${value}"></button>`;
    draw(at('old'));
    by(name, 'old')?.focus();
    draw(at('new') + at('old'));
    expect(page.activeElement?.getAttribute(name)).toBe('old');
  };

  it.each(['data-act', 'data-net', 'data-method'])('keeps the focus on the same %s control', keepsItsControl);

  it.each(['data-open', 'data-hist'])('keeps the focus on its own %s button when a row lands above', keepsItsControl);

  it('puts the focus on the next heading, and keeps it there over a redraw', () => {
    const html = '<section aria-label="Inflow"><h2></h2></section>';
    draw(html);
    focusHeading(host as unknown as Element);
    expect(page.activeElement?.tagName).toBe('h2');
    draw(html);
    expect(page.activeElement).toBe(element('h2'));
    expect(page.activeElement?.getAttribute('tabindex')).toBe('-1');
  });

  it('leaves the chosen tab in the Tab order when the focused one was not', () => {
    const tab = (index: string): string => `<button type="button" data-method="wallet" tabindex="${index}"></button>`;
    draw(tab('-1'));
    by('data-method', 'wallet')?.focus();
    draw(tab('0'));
    expect(page.activeElement?.getAttribute('tabindex')).toBe('0');
  });

  it('waits while a date field or select has the focus, and draws once it is left', () => {
    const field = '<input type="date" data-facet="date" data-end="from">';
    draw(field + '<select data-facet="status"></select>');
    const date = by('data-end', 'from');
    date?.focus();
    draw(field + row('new'));
    expect(button('new')).toBeUndefined();
    expect(page.activeElement).toBe(date);
    leave(element('select') ?? null);
    expect(button('new')).toBeUndefined();
    pressed = true;
    leave(null);
    expect(button('new')).toBeUndefined();
    pressed = false;
    released?.();
    vi.runAllTimers();
    expect(button('new')).toBeDefined();
  });

  it("draws at once for the reader's own choice", () => {
    draw('<select data-facet="status"></select>');
    element('select')?.focus();
    redraw(host as unknown as Element, row('picked'), true);
    expect(button('picked')).toBeDefined();
  });

  it('keeps a payment in transit open when it arrives and its id changes', () => {
    const paid = (id: string, from: string): string => row(id).replace('class="xb"', `class="xb" data-from="${from}"`);
    draw(paid('x-Pending-a', 'a') + paid('x-Pending-b', 'b'));
    button('x-Pending-a')?.setAttribute('aria-expanded', 'true');
    button('x-Pending-a')?.focus();
    draw(paid('x-In-new', 'a') + paid('x-Pending-b', 'b'));
    expect(button('x-In-new')?.getAttribute('aria-expanded')).toBe('true');
    expect(page.getElementById('x-In-new')?.hidden).toBe(false);
    expect(button('x-Pending-b')?.getAttribute('aria-expanded')).toBe('false');
    expect(page.activeElement).toBe(button('x-In-new'));
  });

  it('keeps the opened row, the open answer, the focus and the scroll place when a new row arrives above', () => {
    draw(table(row('a') + row('b')));
    button('b')?.setAttribute('aria-expanded', 'true');
    const detail = page.getElementById('b');
    const answer = element('details');
    const wrap = element('.table-wrap');
    if (!detail || !answer || !wrap) throw new Error('not drawn');
    detail.hidden = false;
    answer.open = true;
    wrap.scrollLeft = 40;
    nodes.find((n) => n.getAttribute('data-copy') === 'b-address')?.focus();

    draw(table(row('new') + row('a') + row('b')));

    expect(button('b')?.getAttribute('aria-expanded')).toBe('true');
    expect(page.getElementById('b')?.hidden).toBe(false);
    expect(page.getElementById('a')?.hidden).toBe(true);
    expect(element('details')?.open).toBe(true);
    expect(element('.table-wrap')?.scrollLeft).toBe(40);
    expect(page.activeElement?.getAttribute('data-copy')).toBe('b-address');
    expect(nodes).toContain(page.activeElement);
  });

  it('keeps a named answer open when a new one is added above it', () => {
    const answer = (id: string): string => `<details id="${id}"></details>`;
    draw(answer('old'));
    const old = by('id', 'old');
    if (old) old.open = true;
    draw(answer('new') + answer('old'));
    expect(by('id', 'old')?.open).toBe(true);
    expect(by('id', 'new')?.open).toBe(false);
  });

  it('moves the focus to Previous when the redrawn Next is disabled', () => {
    const pager = (next: string): string =>
      `<button type="button" data-ppage="0"></button><button type="button" data-ppage="2"${next}></button>`;
    draw(pager(''));
    by('data-ppage', '2')?.focus();
    draw(pager(' disabled'));
    expect(page.activeElement).toBe(by('data-ppage', '0'));
  });

  it('takes no focus it did not hold', () => {
    page.activeElement = null;
    draw(table(row('a')));
    draw(table(row('a')));
    expect(page.activeElement).toBeNull();
  });

  it('leaves the focus alone when it was outside the list', () => {
    draw(table(row('a')));
    const outside = new Node('input', 'id="top-search"');
    outside.focus();
    draw(table(row('a')));
    expect(page.activeElement).toBe(outside);
  });
});

describe('the history entry of a phone detail', () => {
  it('pushes one entry and then replaces it', () => {
    const calls: string[] = [];
    const past = {
      state: null as unknown,
      pushState: (state: unknown) => void (calls.push('push'), (past.state = state)),
      replaceState: (state: unknown) => void (calls.push('replace'), (past.state = state)),
    };
    vi.stubGlobal('history', past);
    const entry = detailEntry('memo');
    expect(entry.open()).toBe(false);
    entry.enter();
    entry.enter();
    expect([entry.open(), calls]).toEqual([true, ['push', 'replace']]);
    expect(detailEntry('stray').open()).toBe(false);
  });
});
