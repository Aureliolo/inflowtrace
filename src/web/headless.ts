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
  await go('unmatched');
  await go('payments');
  await desk.goBack();
  if (!desk.url().endsWith('#unmatched')) problems.push('desk: Back does not return to the previous view.');
  await desk.locator('#approvals').setInputFiles('test/fixtures/demo/approvals.json');
  await desk.locator('#status', { hasText: 'Read ledgers' }).waitFor({ timeout: 120_000 });
  await desk.locator('#home .todo').waitFor({ state: 'attached' });
  await desk.locator('#approvals-status', { hasText: 'Read 2 approval records' }).waitFor();
  const text = (await desk.locator('#app').textContent()) ?? '';
  const signedTxs = (JSON.parse(readFileSync('test/fixtures/demo/approvals.json', 'utf8')) as { approvals: { txHash: string }[] }).approvals.map((a) => a.txHash);
  if (((await desk.locator('#strays-open').textContent()) ?? '').includes('Approved by')) problems.push('desk: an approval was shown for an open deposit the file does not sign.');
  const approvers = await desk.locator('#strays-done td[data-label="Approved by"]').evaluateAll((cells) => cells.filter((cell) => cell.textContent !== 'None').length);
  if (approvers > signedTxs.length) problems.push('desk: Resolved names an approver the file does not sign for.');
  const heads = await desk.locator('#strays-done th').allInnerTexts();
  if (heads.join('|') !== 'Amount|Resolution|Memo customer|Approved by|Approved at (UTC)|Payout tx') problems.push(`desk: the Resolved columns are ${heads.join('|')}.`);
  await desk.locator('#strays-open .why', { hasText: /(Connect|Install) a wallet to approve\./ }).first().waitFor({ state: 'attached', timeout: 15_000 }).catch(() => { problems.push('desk: with no wallet connected an open deposit does not say why it cannot be approved.'); });
  if (text.includes('No paid arrivals.') && text.includes('No open deposits.')) problems.push('desk: the recorded run is not shown.');
  const [title, tabs0] = await Promise.all([desk.locator('[data-view="unmatched"] h1').boundingBox(), desk.locator('[data-view="unmatched"] .tabs').boundingBox()]);
  if (!title || !tabs0 || title.y >= tabs0.y) problems.push('desk: the title does not come before the tabs.');
  if ((await desk.locator('#strays-open .row').count()) !== Number(await desk.locator('#count-open').innerText())) problems.push('desk: the Open count is not the number of open deposits.');
  await desk.setViewportSize({ width: 390, height: 844 });
  for (const view of ['unmatched', 'payments']) {
    await go(view);
    if (await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth || [...document.querySelectorAll('.table-wrap')].some((w) => w.scrollWidth > w.clientWidth))) problems.push(`desk: the ${view} view scrolls sideways at 390 px wide.`);
  }
  await go('unmatched');
  const row = desk.locator('#strays-open .row').first();
  await row.click();
  if (!(await desk.locator('#strays-open .why', { hasText: /(Connect|Install) a wallet to approve\./ }).first().isVisible())) problems.push('desk: an open deposit shows no reason it cannot be approved at 390 px wide.');
  await desk.goBack();
  if ((await desk.locator('#strays-open .split').getAttribute('data-m')) !== 'list' || !desk.url().endsWith('#unmatched')) problems.push('desk: Back from an open stray does not return to the list.');
  await desk.locator('[data-t="done"]').click();
  if (await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) problems.push('desk: Resolved scrolls sideways at 390 px wide.');
  if ((await desk.locator('#strays-done td.hide-sm').first().isVisible()) || !(await desk.locator('#strays-done .show-sm').first().isVisible())) problems.push('desk: Resolved does not fold its columns into one line at 390 px wide.');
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
  if (!(await desk.locator('#test-payment-open').isVisible())) problems.push('desk: the test payment button is not shown.');
  await desk.locator('#test-payment-open').click();
  await desk.locator('#test-payment-customer').fill('9');
  if (!(await desk.locator('#test-payment-hint').isVisible())) problems.push('desk: an unknown customer in the test payment does not say it lands in Sandbox unmatched.');
  await desk.locator('#test-payment-cancel').click();
  if (await desk.locator('#test-payment-dialog').evaluate((d) => (d as HTMLDialogElement).open)) problems.push('desk: Cancel does not close the test payment dialog.');
  await desk.locator('#sandbox-balance .kpi-c', { hasText: 'Test treasury, separate from the main treasury' }).waitFor({ timeout: 120_000 }).catch(() => { problems.push('desk: Sandbox shows no balance.'); });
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
  await go('unmatched');
  await desk.setViewportSize({ width: 1440, height: 900 });
  await desk.locator('#strays-open .row').first().click();
  const detail = desk.locator('#strays-open article:not([hidden])');
  const banner = detail.locator('.why').first();
  const [head, why, hint, approve] = await Promise.all([detail.locator('.det-h').boundingBox(), banner.boundingBox(), detail.locator('.actcol .hint').boundingBox(), detail.locator('.actcol .pri').boundingBox()]);
  if (!head || !why || why.y < head.y + head.height) problems.push('desk: the reason it cannot be approved is not directly under the deposit header.');
  if (!hint || !approve || hint.y < approve.y + approve.height) problems.push('desk: the irreversible warning is not under the approve button.');
  if ((await detail.locator('.actcol .hint').innerText()) !== 'Settles on Stellar. Cannot be undone.') problems.push('desk: the irreversible warning has other words.');
  if (!(await banner.innerText()).startsWith('Install a wallet to approve.')) problems.push('desk: with no wallet installed the reason does not say Install a wallet.');
  if ((await desk.locator('.titlerow #approvals').count()) !== 1 || (await desk.locator('details.dt').count()) < 1) problems.push('desk: Import signed approval or the Details disclosure is missing.');
  if (/stray/i.test((await desk.locator('[data-view="unmatched"]').innerText()) + (await desk.locator('nav').innerText()))) problems.push('desk: the word Stray is shown.');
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
