import { expect, it } from 'vitest';
import { ICONS, type IconName } from './icons.ts';

const NAMES: Record<IconName, true> = { home: true, alert: true, check: true, x: true, down: true, wallet: true, flask: true, ext: true, up: true, refresh: true, card: true, lock: true, chev: true, gear: true, menu: true, search: true, clock: true, return: true, copy: true, back: true };

it('draws a symbol for every icon name and names no icon the sprite lacks', () => {
  for (const name of Object.keys(NAMES)) expect(ICONS).toContain(`id="i-${name}"`);
  expect([...ICONS.matchAll(/symbol id="i-(\w+)"/g)].map((m) => m[1]).sort()).toEqual(Object.keys(NAMES).sort());
});
