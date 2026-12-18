import { chromium } from 'playwright';
import { preview } from 'vite';

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
const base = server.resolvedUrls?.local[0];
const browser = await chromium.launch({ headless: true });
const problems: string[] = [];
try {
  if (!base) throw new Error('The preview server gave no address.');
  const context = await browser.newContext();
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
  await go('strays');
  const row = desk.locator('#strays-open .row').first();
  await row.click();
  if (!(await desk.locator('#strays-open .why', { hasText: 'Connect Freighter to settle.' }).first().isVisible())) problems.push('desk: an open stray shows no Connect Freighter banner at 390 px wide.');
  await desk.goBack();
  if ((await desk.locator('#strays-open .split').getAttribute('data-m')) !== 'list' || !desk.url().endsWith('#strays')) problems.push('desk: Back from an open stray does not return to the list.');
  await desk.locator('#menu').click();
  const side = await desk.locator('#side').boundingBox();
  if (!side || side.y > 0 || side.height < 844) problems.push('desk: the phone menu does not cover the page.');
  await desk.keyboard.press('Escape');
  if ((await desk.locator('#menu').getAttribute('aria-expanded')) !== 'false') problems.push('desk: Escape does not close the phone menu.');
  await go('sandbox');
  if (!(await desk.locator('#test-payment-slot button', { hasText: 'Send test payment' }).isVisible())) problems.push('desk: the test payment button is not shown.');
  await go('home');
  await desk.locator('#connect').click();
  await desk.locator('.top #wallet-status', { hasText: 'Freighter was not found' }).waitFor({ state: 'visible', timeout: 30_000 });
  if ((await desk.locator('.top #wallet-status a[data-go="sandbox"]').count()) !== 1 || (await desk.locator('#wallet-status').innerText()).includes('command line')) problems.push('desk: the no-Freighter answer does not end with the Sandbox link.');
  await go('strays');
  await desk.setViewportSize({ width: 1440, height: 900 });
  if ((await desk.locator('.acts #approvals').count()) !== 0 || (await desk.locator('details.more #approvals').count()) !== 1 || (await desk.locator('details.more a[data-go="sandbox"]').count()) !== 1) problems.push('desk: Import approvals is not inside the suggestions disclosure with the Sandbox link.');
  await desk.locator('#search').fill('zzzz-no-match');
  const [tabs, none] = await Promise.all([desk.locator('.tabs').boundingBox(), desk.locator('#strays-nomatch').boundingBox()]);
  if (!tabs || !none || none.y < tabs.y + tabs.height) problems.push('desk: the empty search message is not under the tabs.');
  if ((await desk.locator('#count-open').innerText()) !== '0') problems.push('desk: the tab count ignores the search.');
  await desk.locator('#search').fill('');
  await go('home');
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
