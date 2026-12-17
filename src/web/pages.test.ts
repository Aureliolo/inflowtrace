import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

it('has a 404 page that links back to the desk and the pay page from any path depth', () => {
  const page = read('./404.html');
  expect(page).toContain('<title>Page not found');
  expect(page).toContain('href="/"');
  expect(page).toContain('href="/pay.html"');
  expect(read('../../vite.config.ts')).toContain('src/web/404.html');
});

it('names the page the way the desk heading does', () => {
  expect(read('./index.html')).toContain('<title>Inflowtrace stray desk</title>');
});
