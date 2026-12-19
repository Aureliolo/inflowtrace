import { readFileSync } from 'node:fs';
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
  await desk.locator('#home .strip').waitFor({ state: 'attached' });
  const homeText = await desk.locator('#home').innerText();
  for (const part of ['Treasury balance', 'In transit', 'Route health']) if (!homeText.includes(part)) problems.push(`desk: Home does not show ${part}.`);
  if ((await desk.locator('nav, #home, #payments, #customers, [data-view="treasury"]').allInnerTexts()).join(' ').toLowerCase().includes('stray')) problems.push('desk: the interface says stray.');
  await desk.locator('#approvals-status', { hasText: 'Read 2 approval records' }).waitFor();
  const text = (await desk.locator('#app').textContent()) ?? '';
  const signedTxs = (JSON.parse(readFileSync('test/fixtures/demo/approvals.json', 'utf8')) as { approvals: { txHash: string }[] }).approvals.map((a) => a.txHash);
  if (((await desk.locator('#strays-open').textContent()) ?? '').includes('Approved by')) problems.push('desk: an approval was shown for a stray the file does not sign.');
  const approvedDone = await desk.locator('#strays-done article').evaluateAll((articles) => articles.filter((a) => a.textContent.includes('Approved by')).map((a) => a.getAttribute('data-tx') ?? ''));
  if (approvedDone.some((tx) => !signedTxs.includes(tx))) problems.push('desk: a settled stray names an approver the file does not sign for it.');
  await desk.locator('#strays-open .why', { hasText: 'Install Freighter to settle.' }).first().waitFor({ state: 'attached', timeout: 15_000 }).catch(() => { problems.push('desk: with no Freighter installed an open stray does not say Install Freighter before Connect is pressed.'); });
  if (text.includes('No paid arrivals.') && text.includes('No strays.')) problems.push('desk: the recorded run is not shown.');
  const [title, refresh] = await Promise.all([desk.locator('[data-view="strays"] h1').boundingBox(), desk.locator('#refresh').boundingBox()]);
  if (!title || !refresh || title.y >= refresh.y) problems.push('desk: the title does not come before the controls.');
  await desk.setViewportSize({ width: 390, height: 844 });
  for (const view of ['home', 'strays', 'payments', 'customers', 'treasury']) {
    await go(view);
    if (await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth || [...document.querySelectorAll('.table-wrap')].some((w) => w.scrollWidth > w.clientWidth))) problems.push(`desk: the ${view} view scrolls sideways at 390 px wide.`);
  }
  await go('strays');
  const row = desk.locator('#strays-open .row').first();
  await row.click();
  if (!(await desk.locator('#strays-open .why', { hasText: 'Install Freighter to settle.' }).first().isVisible())) problems.push('desk: an open stray shows no Install Freighter banner at 390 px wide.');
  await desk.goBack();
  if ((await desk.locator('#strays-open .split').getAttribute('data-m')) !== 'list' || !desk.url().endsWith('#strays')) problems.push('desk: Back from an open stray does not return to the list.');
  await desk.locator('#strays-open .row').first().click();
  await desk.locator('[data-t="done"]').click();
  await desk.locator('#strays-done .row').first().click();
  await desk.locator('#strays-done article:not([hidden]) [data-back]').click();
  await desk.waitForFunction(() => document.querySelector('#strays-done .split')?.getAttribute('data-m') === 'list', undefined, { timeout: 5000 }).catch(() => { problems.push('desk: Back to the list does not return to the list at 390 px wide.'); });
  await desk.locator('[data-t="open"]').click();
  await desk.evaluate(() => { document.getElementById('wallet-status')?.replaceChildren(`The Freighter account ${'GB6RFYBG'.repeat(7)} is not a listed approver. This desk only reads.`); });
  if (await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) problems.push('desk: a long wallet message scrolls the page sideways at 390 px wide.');
  await desk.evaluate(() => { document.getElementById('wallet-status')?.replaceChildren(); });
  await desk.locator('#menu').click();
  if ((await desk.evaluate(() => document.activeElement?.id)) !== 'menu-close') problems.push('desk: the phone menu does not move focus to its close button.');
  for (let i = 0; i < 12; i += 1) {
    await desk.keyboard.press('Tab');
    if (!(await desk.evaluate(() => document.getElementById('side')?.contains(document.activeElement)))) problems.push('desk: Tab leaves the phone menu.');
  }
  const side = await desk.locator('#side').boundingBox();
  if (!side || side.y > 0 || side.height < 844) problems.push('desk: the phone menu does not cover the page.');
  await desk.keyboard.press('Escape');
  if ((await desk.locator('#menu').getAttribute('aria-expanded')) !== 'false') problems.push('desk: Escape does not close the phone menu.');
  await go('sandbox');
  if (!(await desk.locator('#test-payment-slot button', { hasText: 'Send test payment' }).isVisible())) problems.push('desk: the test payment button is not shown.');
  await go('payments');
  const heights = await desk.locator('#payments tbody tr:not(.ex)').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  if (heights.length === 0 || heights.some((height) => height > 90)) problems.push('desk: a payment is not a compact row at 390 px wide.');
  const wrapped = await desk.locator('#payments tbody .badge').evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height > 30).map((el) => el.outerHTML));
  if (wrapped.length > 0) problems.push(`desk: a status badge wraps at 390 px wide: ${wrapped[0] ?? ''}`);
  await desk.locator('#payments .xb').first().click();
  if (!(await desk.locator('#payments tr.ex:not([hidden])').first().isVisible())) problems.push('desk: a payment does not expand at 390 px wide.');
  await desk.setViewportSize({ width: 1440, height: 900 });
  await go('treasury');
  const treasury = (await desk.locator('[data-view="treasury"]').innerText());
  if (!treasury.includes('Stellar testnet') || treasury.includes('Test SDF')) problems.push('desk: the treasury does not say Stellar testnet.');
  await go('customers');
  await desk.locator('#customers .xb').first().click();
  const shown = await desk.locator('#customers tr.ex:not([hidden]) .addr .mono').nth(1).innerText();
  await desk.locator('#customers tr.ex:not([hidden]) [data-copy]').nth(1).click();
  const copied = await desk.evaluate(() => navigator.clipboard.readText());
  if (copied !== shown) problems.push('desk: the copied address is not the address shown.');
  await desk.locator('#top-search').fill('zzzz-no-match');
  if ((await desk.locator('#customers tbody tr:not([hidden])').count()) !== 0) problems.push('desk: the top search does not filter customers.');
  await desk.locator('#top-search').fill('');
  await go('home');
  await desk.locator('#connect').click();
  await desk.locator('.top #wallet-status', { hasText: 'Freighter was not found' }).waitFor({ state: 'visible', timeout: 30_000 });
  if ((await desk.locator('.top #wallet-status a[data-go="sandbox"]').count()) !== 1 || (await desk.locator('#wallet-status').innerText()).includes('command line')) problems.push('desk: the no-Freighter answer does not end with the Sandbox link.');
  await go('strays');
  await desk.setViewportSize({ width: 1440, height: 900 });
  const banner = desk.locator('#strays-open article:not([hidden]) .why').first();
  const [head, why, lead] = await Promise.all([desk.locator('#strays-open article:not([hidden]) .det-h').first().boundingBox(), banner.boundingBox(), desk.locator('#strays-open article:not([hidden]) .lead').first().boundingBox()]);
  if (!head || !why || !lead || why.y < head.y + head.height || why.y > lead.y) problems.push('desk: the settle banner is not directly under the stray header.');
  if (!(await banner.innerText()).startsWith('Install Freighter to settle.') || (await banner.locator('a[data-go="sandbox"]').count()) !== 1) problems.push('desk: with no wallet the banner does not say Install Freighter and link the Sandbox.');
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
  await pay.locator('#verdict .accepted').waitFor({ state: 'attached' });
  if ((await pay.locator('#guard .accepted').count()) > 0) problems.push('pay: the payer is shown the guard accepting the payment.');
  await pay.locator('#amount').fill('0.5');
  await pay.locator('#guard .refused').waitFor();
  console.log(`pay: ${await pay.locator('#guard').innerText()}`);
  await pay.locator('#amount').fill('-5');
  if ((await pay.locator('#big').innerText()) !== 'Amount must be above zero') problems.push('pay: a negative amount does not say it must be above zero.');
  await pay.locator('#amount').fill('abc');
  if ((await pay.locator('#big').innerText()) !== 'Enter an amount') problems.push('pay: a bad amount does not ask for an amount.');
  if (await pay.locator('#submit').isVisible()) problems.push('pay: Pay is shown before a wallet is connected.');
  const linked = await open('pay.html?id=7&amount=2.345');
  if ((await linked.locator('#big').innerText()) !== '2.35' || (await linked.locator('#big').getAttribute('title')) !== '2.345') problems.push('pay: the link amount is not shown to two decimals with the exact value.');
  if ((await linked.locator('input[type=text]').count()) > 0 || (await linked.locator('#customer').inputValue()) !== '7') problems.push('pay: a link with a customer and an amount still shows fields.');
  if ((await linked.locator('a[href="./"]').count()) > 0) problems.push('pay: the pay page links back to the desk.');
  const idOnly = await open('pay.html?id=7');
  if ((await idOnly.locator('#customer').getAttribute('type')) !== 'hidden' || (await idOnly.locator('#amount').getAttribute('type')) !== 'text') problems.push('pay: a link with only an id leaves the customer editable.');
  const below = await open('pay.html?id=7&amount=0.5');
  if (!(await below.locator('#link-refused').isVisible()) || (await below.locator('#guard').isVisible())) problems.push('pay: a link the guard refuses is not shown as refused alone.');
  if ((await below.locator('#big').isVisible()) || (await below.locator('#sum').isVisible())) problems.push('pay: a refused link still shows the summary.');
  const padded = await open('pay.html?id=07&amount=1');
  if (await padded.locator('#link-refused').isVisible()) problems.push('pay: id=07 is refused though id=7 is not.');
  if ((await padded.locator('#for').innerText()) !== 'Customer 7') problems.push('pay: id=07 is not shown as Customer 7.');
  const unknown = await open('pay.html?id=999&amount=1');
  if (!(await unknown.locator('#link-refused', { hasText: 'This link cannot take payments. Ask the merchant for a new one.' }).isVisible())) problems.push('pay: an unknown customer link is not refused.');
  if ((await unknown.locator('#pay').isVisible()) || (await unknown.locator('#guard').isVisible())) problems.push('pay: a bad link shows more than the refusal.');
  const panel = await unknown.locator('#main').boundingBox();
  if (!panel || panel.y + panel.height < (unknown.viewportSize()?.height ?? 0)) problems.push('pay: the payment panel stops short of the window bottom.');
  await linked.setViewportSize({ width: 390, height: 844 });
  const [big, sum, connect] = await Promise.all(['#big', '#sum', '#connect'].map((id) => linked.locator(id).boundingBox()));
  if (!(await linked.locator('#sum').evaluate((d) => (d as HTMLDetailsElement).open))) problems.push('pay: the summary is collapsed at 390 x 844.');
  if (!big || !sum || !connect || !(big.y < sum.y && sum.y < connect.y)) problems.push('pay: at 390 x 844 the summary is not between the amount and the wallet step.');
  const chain = await linked.locator('#chain').boundingBox();
  if (!connect || !chain || connect.y > chain.y) problems.push('pay: at 390 x 844 the wallet step comes after the payment details.');
  if (!connect || connect.y + connect.height > 844) problems.push('pay: the wallet step is below the fold at 390 x 844.');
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
