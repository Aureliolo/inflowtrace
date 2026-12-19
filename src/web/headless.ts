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
  await desk.locator('#home .todo').waitFor({ state: 'attached' });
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
  for (const view of ['strays', 'payments']) {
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

  const payPath = 'pay.html?id=7&amount=2';
  const pay = await open(payPath);
  await pay.locator('.tabs [data-net]').first().waitFor();
  const pageTitle = await pay.title();
  if (pageTitle !== 'Pay Northwind Supply') problems.push('pay: the title is "' + pageTitle + '".');
  if ((await pay.locator('main').count()) !== 1) problems.push('pay: the page has more or fewer than one main landmark.');
  if ((await pay.locator('.big').innerText()).replace(/\s+/g, ' ') !== '2.00USDC') problems.push('pay: the link amount is not shown as 2.00 USDC.');
  if (!/^0x[0-9a-fA-F]{40}$/.exec(await pay.locator('.kvl .fv.a').first().innerText())) problems.push('pay: Ethereum Sepolia shows no deposit address.');
  if (!(await pay.locator('.qr svg').isVisible())) problems.push('pay: the QR code is not shown on a desktop.');
  if (!(await pay.locator('.live', { hasText: 'Waiting for payment' }).isVisible())) problems.push('pay: the page does not say it is waiting for payment.');
  if (await pay.locator('a[href="./"]').count()) problems.push('pay: the pay page links back to the desk.');
  await pay.locator('[data-net="base-sepolia"]').click();
  if (!(await pay.getByText('Base Sepolia has no deposit address yet. Use Connect wallet.').isVisible())) problems.push('pay: Base shows no reason before any click.');
  if (!(await pay.locator('[role=tab][data-method=scan]').isDisabled())) problems.push('pay: Base still offers Scan or copy.');
  await pay.locator('[data-net="stellar"]').click();
  const w = (await pay.locator('.kvl .fv.a').first().innerText()).trim();
  if (!w.startsWith('W') || w.length < 50) problems.push('pay: Stellar shows no W address.');
  await pay.locator('[data-method=wallet]').first().click();
  await pay.locator('button.pay').click();
  if (!(await pay.locator('.res.bad', { hasText: 'Freighter' }).waitFor({ timeout: 5000 }).then(() => true, () => false))) problems.push('pay: Stellar without Freighter says nothing.');
  await pay.locator('[data-net="ethereum-sepolia"]').click();
  await pay.locator('button.pay').click();
  if (!(await pay.locator('.res.bad', { hasText: 'No wallet found.' }).waitFor({ timeout: 5000 }).then(() => true, () => false))) problems.push('pay: Connect wallet with no wallet says nothing.');
  await pay.locator('.res.bad a[data-method=scan]').click();
  await pay.locator('[data-copy]').first().click();
  if (!(await pay.locator('[data-copy] span', { hasText: 'Copied' }).first().waitFor({ timeout: 5000 }).then(() => true, () => false))) problems.push('pay: Copy does not say Copied.');
  for (const bad of ['pay.html', 'pay.html?id=7', 'pay.html?id=7&amount=0.5', 'pay.html?id=999&amount=1', 'pay.html?id=7&amount=abc']) {
    const refused = await open(bad);
    await refused.locator('.co.inv').waitFor();
    if (!(await refused.getByText('This link is not valid').isVisible()) || (await refused.locator('.left, [data-net], .big').count())) problems.push('pay: the link ' + bad + ' shows more than the one message.');
  }
  await pay.setViewportSize({ width: 390, height: 844 });
  await pay.reload();
  await pay.locator('.tabs [data-net]').first().waitFor();
  if (await pay.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) problems.push('pay: the page scrolls sideways at 390 px wide.');
  const [big, kvl, connect] = await Promise.all(['.big', '.kvl', '.pay.ph'].map((s) => pay.locator(s).first().boundingBox()));
  if (!big || !kvl || !connect || !(big.y < connect.y)) problems.push('pay: at 390 x 844 the amount does not come first.');
  if (!(await pay.locator('.pay.ph', { hasText: 'Open in wallet' }).isVisible()) || (await pay.locator('.pay.dk').isVisible())) problems.push('pay: on a phone the main action is not Open in wallet.');
  if (await pay.locator('.qr').isVisible()) problems.push('pay: the QR is open on a phone.');
  if (!kvl || kvl.y > 844) problems.push('pay: the address is below the fold at 390 x 844.');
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
