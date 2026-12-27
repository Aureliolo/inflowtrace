import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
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

it('heads the 404 page with Inflowtrace and the Testnet badge, not the demo shop', () => {
  const missing = read('./404.html');
  expect(missing).toContain('src="./favicon.svg" alt="" width="28" height="28"><span class="bn">Inflowtrace</span>');
  expect(missing).toMatch(/<span class="badge tm"><svg [^>]*><path d="[^"]+"\/><\/svg>Testnet<\/span>/);
  expect(missing).not.toContain('merchant');
  expect(missing).not.toContain('MERCHANT');
});

it('puts the title and its explanation in one column on a page with nothing else', () => {
  expect(read('./pay.css')).toContain('.co.inv {\n    grid-template-columns: minmax(0, 628px);');
});

it('draws the 404 page in two parts, with the flask of the other pages', () => {
  const missing = read('./404.html');
  expect(missing).toMatch(
    /<section class="left"[^]*<h1[^>]*>Page not found<\/h1>[^]*<main class="right">[^]*Go to the desk/,
  );
  const flask = /id="i-flask"[^>]*>' \+\s*'<path d="([^"]+)"/.exec(read('./icons.ts'))?.[1];
  expect(missing).toContain(`<path d="${flask ?? 'none'}"/></svg>Testnet`);
});

it('names Inflowtrace on the 404 page', () => {
  expect(read('./404.html')).toContain('<p class="muted">Inflowtrace has nothing at this address.</p>');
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
  const title = 'Inflowtrace: Stellar deposits with no customer ID';
  expect(page).toContain(`<title>${title}</title>`);
  for (const tag of ['og:title', 'twitter:title']) expect(page).toContain(`="${tag}" content="${title}"`);
  const description =
    'See which deposits reached a Stellar account without a customer ID, check a refund before you send it, and settle one on testnet.';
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

it('shows the line about the press in the action bar on a phone only', () => {
  const css = read('./styles.css');
  expect(css).toContain('.dc-will {\n  display: none;\n}');
  expect(css).toContain('  .dc-will {\n    display: block;');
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

it('shows the search on Unmatched, as Customers does', () => {
  expect(read('./desk-shell.ts')).toMatch(
    /id="count-done">[^]{0,60}<\/div>\n<div data-search-chip><\/div>\n<div id="desk">/,
  );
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

it.each([
  ['ends the Updated line of Unmatched at the page edge', '#page-more:empty,\n.unm [data-search-chip]:empty {'],
  ['styles the items of both More menus alike', '.menu-pop .pop button,\n.menu-pop .pop label {\n  display: flex;'],
  ['keeps the header More menu on a phone screen', '  #page-more .menu-pop {\n    position: static;'],
  ['levels a Resolved amount with its row', '.resolved .xb {\n  min-height: 24px;\n  margin-block: -2px;'],
  ['gives a Resolved card one left edge on a phone', '.resolved .xb {\n    flex-direction: row-reverse;'],
  ['opens a deposit on a phone without the hint above it', '.unm .chips, .unm > .hint) {'],
  ['draws the Test mode button in the wallet line with no underline', '.res .btn {\n  text-decoration: none;'],
  ['puts the back button of a deposit at the left', 'display: inline-flex;\n    margin-right: auto;'],
  ['pads the Result column like its heading', '.resolved tr.ex td {\n  padding: 0;'],
  [
    'levels a Result badge with the words after it',
    '.resolved td:nth-child(2) .badge {\n  align-items: baseline;\n  line-height: 20px;',
  ],
  ['greys a choice radio that cannot be picked', "input[type='radio']:disabled {\n  border-color: var(--border-2);"],
  ['keeps the pay link reason off its button', '#pay-link-why {\n  margin-bottom: var(--s3);'],
  ['levels labels with their values', ':is(.cust, .tre) .kv {\n  align-items: baseline;'],
  ['levels the Explorer link with its amount on a phone', '.tre .ext {\n    vertical-align: middle;'],
  ['keeps the Payments title and time on one line on a phone', '.titlerow .upd {\n    margin-left: auto;'],
  [
    'puts the Payments buttons on their own line on a phone',
    ".titlerow::after {\n    content: '';\n    flex-basis: 100%;",
  ],
  ['stacks the pay link customers on a phone', '.plink .seg {\n    flex-direction: column;'],
  ['draws the choice radios from the palette', "input[type='radio'] {\n  appearance: none;"],
  ['greys the pay link button until there is a link', ":is(.dc, .plink) .btn[aria-disabled='true'],"],
  ['puts the copy buttons of a customer in one column', '.cust .addr {\n  grid-template-columns: minmax(0, 1fr) auto;'],
  [
    'puts the badge of the Home example beside its owner',
    '.case .who {\n  display: flex;\n  justify-content: flex-start;',
  ],
  ['parts the test deposit note from the Home buttons', '.case .go + p {\n  margin-top: var(--s2);'],
  ['starts the mainnet link with the buttons on a phone', '.case .go > a:not(.btn) {\n    margin-left: 0;'],
  ['levels the Explorer icon with its word', '.tre .ext .ic {\n  align-self: center;'],
  ['levels a treasury copy button with its address', '.tre .addr {\n  align-items: center;'],
  ['ends the two treasury tables together', '.tre > section {\n  align-self: stretch;'],
  ['gives the treasury facts two even columns', '120px minmax(0, 1fr) max-content minmax(0, 1fr);'],
  ['gives the treasury one left edge on a phone', '.tre .det,\n  .tre h2,\n  .tre th,'],
])('%s', (_name, rule) => {
  expect(read('./styles.css')).toContain(rule);
});

it('keeps the header pay link button in place when a customer is open', () => {
  expect(read('./styles.css')).not.toContain('.titlerow [data-paylink]');
});
