import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { THEME_SWITCH } from './shared.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

it('has a 404 page that links back to the desk and the pay page from any path depth', () => {
  const page = read('./404.html');
  expect(page.indexOf('<base href="/">')).toBeGreaterThan(-1);
  expect(page.indexOf('<base href="/">')).toBeLessThan(page.indexOf('<link'));
  expect(page).toContain('<title>Page not found');
  expect(page).toContain('href="/"');
  expect(page).toContain('href="/pay.html"');
  expect(read('../../vite.config.ts')).toContain('src/web/404.html');
});

it('loads the design tokens in every page and defines light, dark and system themes', () => {
  for (const page of ['./index.html', './pay.html', './404.html']) expect(read(page)).toContain('<link rel="stylesheet" href="./tokens.css">');
  const tokens = read('./tokens.css');
  expect(tokens).toContain('@media (prefers-color-scheme: dark)');
  expect(tokens).toContain(":root:not([data-theme='light'])");
  expect(tokens).toContain(":root[data-theme='dark']");
});

it('styles every page from the one component stylesheet, with no inline style block', () => {
  for (const page of ['./index.html', './pay.html', './404.html']) {
    expect(read(page)).toContain('<link rel="stylesheet" href="./styles.css">');
    expect(read(page)).not.toContain('<style');
  }
});

it('offers a light, dark and system theme switch', () => {
  expect(THEME_SWITCH.match(/data-theme="(light|dark|system)"/g)).toHaveLength(3);
});

it('has one main landmark on the desk and on the pay page', () => {
  for (const page of ['./index.html', './pay.html']) expect(read(page)).not.toContain('<main');
  expect(read('./desk.ts').match(/<main\b/g)).toHaveLength(1);
  expect(read('./pay.ts').match(/<main\b/g)).toHaveLength(1);
});

it('titles the desk page as the stray desk', () => {
  expect(read('./index.html')).toContain('<title>Inflowtrace stray desk</title>');
});

it('sends framing and base-uri protection headers with every page', () => {
  const headers = read('./public/_headers');
  expect(headers).toMatch(/^\/\*\n/);
  for (const line of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", 'X-Frame-Options: DENY']) expect(headers).toContain(line);
});

it('keeps the pay page free of inline styles and hard-coded colours', () => {
  const pay = read('./pay.ts');
  expect(pay).not.toContain('style=');
  expect(pay).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  expect(pay).toContain('<details class="sum" id="sum" open>');
  expect(pay).not.toContain('class="backb"');
  expect(pay).toContain('Connected ${escapeHtml(shortAddress(address))}');
});
