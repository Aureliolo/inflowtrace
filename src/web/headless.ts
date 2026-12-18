import { chromium } from 'playwright';
import { preview } from 'vite';

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
const base = server.resolvedUrls?.local[0];
const browser = await chromium.launch({ headless: true });
const problems: string[] = [];
try {
  if (!base) throw new Error('The preview server gave no address.');
  const context = await browser.newContext();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // Headless Chromium on Windows clips the real cursor when a page takes pointer lock.
  await context.addInitScript(() => {
    Element.prototype.requestPointerLock = () => Promise.resolve();
  });
  const open = async (path: string) => {
    const page = await context.newPage();
    page.on('console', (m) => m.type() === 'error' && problems.push(`${path}: ${m.text()}`));
    page.on('pageerror', (e) => problems.push(`${path}: ${e.message}`));
    await page.goto(base + path);
    return page;
  };

  const desk = await open('');
  const go = (view: string): Promise<void> => desk.evaluate((v) => document.querySelector<HTMLElement>(`nav [data-go="${v}"]`)?.click(), view);
  if ((await desk.locator('main').count()) !== 1) problems.push('desk: the page has more or fewer than one main landmark.');
  await go('strays');
  await go('payments');
  await desk.goBack();
  if (!desk.url().endsWith('#strays')) problems.push('desk: Back does not return to the previous view.');
  await desk.locator('#approvals').setInputFiles('test/fixtures/demo/approvals.json');
  await desk.locator('#status', { hasText: 'Read ledgers' }).waitFor({ timeout: 120_000 });
  await desk.locator('#home .todo').waitFor({ state: 'attached' });
  await desk.locator('#approvals-status', { hasText: 'Read 2 approval records' }).waitFor();
  const text = (await desk.locator('#app').textContent()) ?? '';
  if (text.includes('Approved by')) problems.push('desk: an approval was shown for a stray the file does not sign.');
  if (text.includes('No paid arrivals.') && text.includes('No strays.')) problems.push('desk: the recorded run is not shown.');
  const [title, refresh] = await Promise.all([desk.locator('[data-view="strays"] h1').boundingBox(), desk.locator('#refresh').boundingBox()]);
  if (!title || !refresh || title.y >= refresh.y) problems.push('desk: the title does not come before the controls.');
  await desk.setViewportSize({ width: 390, height: 844 });
  for (const view of ['strays', 'payments']) {
    await go(view);
    if (await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth || [...document.querySelectorAll('.table-wrap')].some((w) => w.scrollWidth > w.clientWidth))) problems.push(`desk: the ${view} view scrolls sideways at 390 px wide.`);
  }
  await go('sandbox');
  if (!(await desk.locator('#test-payment-slot button', { hasText: 'Send test payment' }).isVisible())) problems.push('desk: the test payment button is not shown.');
  await go('payments');
  const heights = await desk.locator('#payments tbody tr').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  if (heights.length === 0 || heights.some((height) => height > 140)) problems.push('desk: a payment is not a compact card at 390 px wide.');
  if (await desk.locator('#payments tbody tr .badge, #payments tbody tr td[data-label=Status] *').evaluateAll((els) => els.some((el) => el.getBoundingClientRect().height > 30))) problems.push('desk: a status badge wraps at 390 px wide.');
  await desk.setViewportSize({ width: 1440, height: 900 });
  await go('treasury');
  const treasury = (await desk.locator('[data-view="treasury"]').innerText());
  if (!treasury.includes('Stellar testnet') || treasury.includes('Test SDF')) problems.push('desk: the treasury does not say Stellar testnet.');
  await desk.locator('[data-copy]', { hasText: 'Copy pay link' }).first().click();
  await desk.locator('[data-copy]', { hasText: 'Copied' }).waitFor({ timeout: 5000 });
  const copied = await desk.evaluate(() => navigator.clipboard.readText());
  if (!/pay\.html\?id=\d+&amount=$/.test(copied)) problems.push(`desk: the pay link copied is "${copied}".`);
  await go('home');
  await desk.locator('#connect').click();
  await desk.locator('#wallet-status', { hasText: 'Freighter was not found' }).waitFor({ state: 'visible', timeout: 30_000 });
  if ((await desk.locator('#desk [data-action]').count()) > 0) problems.push('desk: settle buttons are shown without a wallet.');
  console.log(`desk: ${await desk.locator('#status').innerText()} ${await desk.locator('#relayer').innerText()}`);

  const skipped = await open('#main');
  if ((await skipped.locator('[data-view]:not([hidden])').count()) !== 1) problems.push('desk: an unknown fragment does not show exactly the home view.');

  const pay = await open('pay.html');
  await pay.locator('#guard .accepted').waitFor();
  await pay.locator('#amount').fill('0.5');
  await pay.locator('#guard .refused').waitFor();
  console.log(`pay: ${await pay.locator('#guard').innerText()}`);
  const linked = await open('pay.html?id=7&amount=2.5');
  if ((await linked.locator('#big').innerText()) !== '2.50' || (await linked.locator('#customer').inputValue()) !== '7') problems.push('pay: the link did not fill the form.');
  const unknown = await open('pay.html?id=999');
  if (!(await unknown.locator('#link-refused', { hasText: 'This link cannot take payments' }).isVisible())) problems.push('pay: an unknown customer link is not refused.');
  if (!(await unknown.locator('#wallet.bad, #wallet.res.bad').isVisible())) problems.push('pay: the no-wallet error box is not shown.');
  if (!(await unknown.locator('#submit').isDisabled()) || !(await unknown.locator('#why').innerText())) problems.push('pay: Pay does not say why it is disabled.');
  const panel = await unknown.locator('#main').boundingBox();
  if (!panel || panel.y + panel.height < (unknown.viewportSize()?.height ?? 0)) problems.push('pay: the payment panel stops short of the window bottom.');
  await pay.setViewportSize({ width: 390, height: 844 });
  const button = await pay.locator('#submit').boundingBox();
  if (!(await pay.locator('#sum').evaluate((d) => (d as HTMLDetailsElement).open))) problems.push('pay: the summary is collapsed at 390 x 844.');
  if (!button || button.y + button.height > 844) problems.push('pay: the Pay button is below the fold at 390 x 844.');
} catch (error) {
  problems.push(error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
  await server.close();
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else console.log('Both pages loaded with no console error.');
