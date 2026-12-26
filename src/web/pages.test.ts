import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { merchantName } from '../../vite.config.ts';
import { MERCHANT_NAME } from './config.ts';
import { THEME_SWITCH } from './shared.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

it('has a 404 page that links back to the desk and the pay page from any path depth', () => {
  const page = read('./404.html');
  expect(page.indexOf('<base href="/">')).toBeGreaterThan(-1);
  expect(page.indexOf('<base href="/">')).toBeLessThan(page.indexOf('<link'));
  expect(page).toContain('<title>Page not found | Inflowtrace</title>');
  expect(page).toContain('href="/"');
  expect(page).toContain('href="/pay.html?id=43&amp;amount=2"');
  expect(page).not.toContain('stray desk');
  expect(read('../../vite.config.ts')).toContain('src/web/404.html');
});

it('names the demo shop on the 404 page, with the logo file, a Demo tag and the Testnet badge', () => {
  const missing = merchantName.transformIndexHtml(read('./404.html'));
  expect(missing).toContain(`<span class="bn">${MERCHANT_NAME}</span><span class="badge">Demo</span>`);
  expect(missing).toContain('<span class="badge tm">Testnet</span>');
  expect(missing).toContain('src="./favicon.svg"');
});

it('links an icon that exists in the public folder from every page', () => {
  for (const page of ['./index.html', './pay.html', './deposit.html', './404.html'])
    expect(read(page)).toContain('<link rel="icon" type="image/svg+xml" href="./favicon.svg">');
  expect(read('./public/favicon.svg')).toContain('<svg');
});

it('loads the design tokens in every page and defines light, dark and system themes', () => {
  for (const page of ['./index.html', './pay.html', './deposit.html', './404.html'])
    expect(read(page)).toContain('<link rel="stylesheet" href="./tokens.css">');
  const tokens = read('./tokens.css');
  expect(tokens).toContain('@media (prefers-color-scheme: dark)');
  expect(tokens).toContain(":root:not([data-theme='light'])");
  expect(tokens).toContain(":root[data-theme='dark']");
});

it('styles every page from the one component stylesheet, with no inline style block', () => {
  for (const page of ['./index.html', './pay.html', './deposit.html', './404.html']) {
    expect(read(page)).toContain('<link rel="stylesheet" href="./styles.css">');
    expect(read(page)).not.toContain('<style');
  }
});

it('offers a light, dark and system theme switch', () => {
  expect(THEME_SWITCH.match(/data-theme="(light|dark|system)"/g)).toHaveLength(3);
});

it('has one main landmark on the desk and on the pay page', () => {
  for (const page of ['./index.html', './pay.html']) expect(read(page)).not.toContain('<main');
  expect(read('./desk-shell.ts').match(/<main\b/g)).toHaveLength(1);
  for (const file of ['./pay.ts', './pay-page.ts']) expect(read(file)).not.toContain('<main');
});

it('gives a shared link a preview on both pages, with an image the build emits', () => {
  for (const page of ['./index.html', './pay.html', './deposit.html']) {
    for (const tag of ['og:title', 'og:description', 'og:image', 'twitter:card', 'twitter:title', 'twitter:image'])
      expect(read(page)).toContain(`="${tag}" content="`);
    expect(read(page)).toContain('content="https://inflowtrace.paradisia.ch/desk.png"');
  }
  expect(read('../../vite.config.ts')).toContain("'desk.png'");
});

it('titles and describes the desk page by what it is for', () => {
  const page = read('./index.html');
  const title = 'Inflowtrace: deposits with a missing or wrong customer ID';
  expect(page).toContain(`<title>${title}</title>`);
  for (const tag of ['og:title', 'twitter:title']) expect(page).toContain(`="${tag}" content="${title}"`);
  const description =
    'See which deposits reached a Stellar account without a customer ID, who may own them, and settle one on testnet.';
  for (const tag of ['description', 'og:description', 'twitter:description'])
    expect(page).toContain(`="${tag}" content="${description}"`);
});

it('sends framing and base-uri protection headers with every page', () => {
  const headers = read('./public/_headers');
  expect(headers).toMatch(/^\/\*\n/);
  for (const line of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", 'X-Frame-Options: DENY'])
    expect(headers).toContain(line);
});

it('draws the saved-data chip in the text colour that passes contrast on its grey', () => {
  expect(read('./styles.css')).toMatch(/\.asof \{[^}]*\n {2}color: var\(--text\);/);
});

it('keeps the pay page free of inline styles and hard-coded colours', () => {
  for (const file of ['./pay.ts', './pay-page.ts', './pay-view.ts']) {
    expect(read(file)).not.toContain('style=');
    expect(read(file)).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  }
  expect(read('./pay.html')).toContain('<link rel="stylesheet" href="./pay.css">');
});

it('shortens Send test payment on a phone and keeps the top bar buttons square', () => {
  const css = read('./styles.css');
  expect(css).toContain('  .top .tsend .tl {\n    display: none;\n  }\n\n  .top .tsend {\n    width: 32px;');
  expect(css).not.toContain('#wal:not([hidden])) .tsend');
  expect(css).toContain('.top .btn {\n    flex: none;\n  }');
});

it('offers one Send test payment button on Test mode, in the top bar', () => {
  const desk = read('./desk-shell.ts');
  expect(desk).not.toContain('data-send-test');
  expect(desk.match(/>Send test payment<\/span>/g)).toHaveLength(1);
});

it('keeps Send test payment last in the top bar, so the wallet never moves it', () => {
  const desk = read('./desk-shell.ts');
  expect(desk.indexOf('id="wal"')).toBeLessThan(desk.indexOf('class="btn tsend"'));
  expect(read('./styles.css')).toContain('.top .tsend {\n  order: 2;\n}');
});

it('keeps the phone search button ahead of the app name, which Unmatched drops', () => {
  const desk = read('./desk-shell.ts');
  expect(desk.indexOf('id="search-open"')).toBeLessThan(desk.indexOf('class="brand"'));
});

it('leaves the wallet out of the top bar while the open card offers to connect', () => {
  const css = read('./styles.css');
  expect(css).toContain(
    "body:has([data-tab='open']:not([hidden]) .split:not([hidden]) :is([data-a='connect'], [data-wallet-wait])) #wal {\n  display: none;",
  );
  expect(css).toContain("body:has([data-tab='open']:not([hidden]) .split:not([hidden])[data-m='list']) #wal {");
});

it('gives the three searching places their own icons', () => {
  expect(read('./desk.ts')).toContain("['memos', 'Missing memos', 'memo']");
  expect(read('./desk-shell.ts')).toContain("${icon('down')}Find a deposit");
});

it('keeps the frame on a one-option decision, so it does not read as a link', () => {
  expect(read('./styles.css')).not.toContain('button:only-child');
});

const luminance = (hex: string): number =>
  [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);

it.each(['test', 'live'])('keeps the %s strip readable in every theme', (name) => {
  const tokens = read('./tokens.css');
  const pairs = [...tokens.matchAll(new RegExp(`--${name}: (#\\w{6});\\s+--${name}-ink: (#\\w{6});`, 'g'))];
  expect(pairs).toHaveLength(3);
  for (const [, back = '', ink = ''] of pairs) {
    const [dark = 0, light = 0] = [luminance(back), luminance(ink)].sort((a, b) => a - b);
    expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});
