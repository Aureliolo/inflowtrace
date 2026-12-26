import { expect, it } from 'vitest';
import { ICONS, type IconName } from './icons.ts';

const NAMES: Record<IconName, true> = {
  home: true,
  alert: true,
  check: true,
  x: true,
  cross: true,
  down: true,
  wallet: true,
  flask: true,
  ext: true,
  link: true,
  up: true,
  refresh: true,
  card: true,
  lock: true,
  chev: true,
  gear: true,
  menu: true,
  memo: true,
  search: true,
  return: true,
  back: true,
  copy: true,
  qr: true,
  info: true,
  clock: true,
  plus: true,
  out: true,
  vault: true,
  user: true,
};

it('draws a symbol for every icon name and names no icon the sprite lacks', () => {
  for (const name of Object.keys(NAMES)) expect(ICONS).toContain(`id="i-${name}"`);
  expect([...ICONS.matchAll(/symbol id="i-(\w+)"/g)].map((m) => m[1]).sort()).toEqual(Object.keys(NAMES).sort());
});
