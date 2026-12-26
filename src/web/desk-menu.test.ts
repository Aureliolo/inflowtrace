import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountDeskMenu } from './desk-menu.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

function mount() {
  const listeners = new Map<string, (event: unknown) => void>();
  const control = () => ({ offsetParent: {}, focus: vi.fn() });
  const items = [control(), control()];
  const classes = new Set<string>();
  const side = {
    classList: {
      contains: (name: string) => classes.has(name),
      toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
    },
    querySelectorAll: () => items,
    contains: (node: unknown) => items.includes(node as (typeof items)[number]),
  };
  const button = () => ({ focus: vi.fn(), setAttribute: vi.fn(), addEventListener: vi.fn() });
  const elements: Record<string, unknown> = { side, menu: button(), 'menu-close': button() };
  const page = {
    activeElement: null as unknown,
    getElementById: (id: string) => elements[id],
    querySelector: () => null,
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
  vi.stubGlobal('document', page);
  const setMenu = mountDeskMenu({ addEventListener: vi.fn() } as unknown as MediaQueryList);
  const press = (key: string, shiftKey = false) => {
    const event = { key, shiftKey, preventDefault: vi.fn() };
    listeners.get('keydown')?.(event);
    return event;
  };
  return { setMenu, press, page, items, classes };
}

describe('the phone menu', () => {
  it('keeps Tab inside the open menu', () => {
    const { setMenu, press, page, items } = mount();
    setMenu(true);
    page.activeElement = items[1];
    expect(press('Tab').preventDefault).toHaveBeenCalled();
    expect(items[0]?.focus).toHaveBeenCalled();
    page.activeElement = items[0];
    press('Tab', true);
    expect(items[1]?.focus).toHaveBeenCalled();
  });

  it('closes on Escape', () => {
    const { setMenu, press, classes } = mount();
    setMenu(true);
    press('Escape');
    expect(classes.has('open')).toBe(false);
  });
});
