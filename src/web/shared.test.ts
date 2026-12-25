import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyHtml, debounce, redraw, rpcFetch } from './shared.ts';

const ask = () => rpcFetch('https://rpc.test', { method: 'POST', headers: {}, body: '{}' });

describe('rpcFetch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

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
  afterEach(() => vi.useRealTimers());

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

describe('redraw', () => {
  class Node {
    hidden: boolean;
    open = false;
    scrollLeft = 0;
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
    matches = (selector: string): boolean =>
      selector.startsWith('.')
        ? (this.getAttribute('class') ?? '').split(' ').includes(selector.slice(1))
        : selector === this.tagName;
  }
  let nodes: Node[] = [];
  const host = {
    set innerHTML(html: string) {
      nodes = [...html.matchAll(/<([a-z]+)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*\/?>/g)].map(
        ([, tag = '', attributes = '']) => new Node(tag, attributes),
      );
    },
    querySelectorAll: (selectors: string) => nodes.filter((n) => selectors.split(', ').some((s) => n.matches(s))),
    contains: (node: Node) => nodes.includes(node),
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

  beforeEach(() => vi.stubGlobal('document', page));
  afterEach(() => {
    vi.unstubAllGlobals();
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

  it('leaves the focus alone when it was outside the list', () => {
    draw(table(row('a')));
    const outside = new Node('input', 'id="top-search"');
    outside.focus();
    draw(table(row('a')));
    expect(page.activeElement).toBe(outside);
  });
});
