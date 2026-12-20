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
  await desk.locator('#status', { hasText: 'Updated' }).waitFor({ timeout: 120_000 });
  await desk.locator('#home .strip').waitFor({ state: 'attached' });
  const homeText = await desk.locator('#home').innerText();
  for (const part of ['Treasury balance', 'In transit', 'Route health']) if (!homeText.includes(part)) problems.push(`desk: Home does not show ${part}.`);
  if ((await desk.locator('nav, #home, #payments, #customers, [data-view="treasury"]').allInnerTexts()).join(' ').toLowerCase().includes('stray')) problems.push('desk: the interface says stray.');
  await desk.locator('#approvals-status', { hasText: 'Read 2 approval records' }).waitFor();
  await desk.evaluate(() => {
    const target = document.querySelector('#strays-open');
    const seen = { count: 0 };
    if (target) new MutationObserver((list) => { seen.count += list.length; }).observe(target, { childList: true, subtree: true });
    Object.assign(window, { openRedraws: seen });
  });
  await desk.waitForFunction(() => !(document.querySelector('#home')?.textContent ?? '').includes('Reading source networks'), undefined, { timeout: 120_000 });
  if ((await desk.evaluate(() => (window as unknown as { openRedraws: { count: number } }).openRedraws.count)) > 0) problems.push('desk: the open Unmatched list is redrawn when the transit read finishes.');
  const text = (await desk.locator('#app').textContent()) ?? '';
  const signedTxs = (JSON.parse(readFileSync('test/fixtures/demo/approvals.json', 'utf8')) as { approvals: { txHash: string }[] }).approvals.map((a) => a.txHash);
  if (((await desk.locator('#strays-open').textContent()) ?? '').includes('Approved by')) problems.push('desk: an approval was shown for an open deposit the file does not sign.');
  const approvers = await desk.locator('#strays-done td[data-label="Approved by"]').evaluateAll((cells) => cells.filter((cell) => cell.textContent !== 'None').length);
  if (approvers > signedTxs.length) problems.push('desk: Resolved names an approver the file does not sign for.');
  const heads = await desk.locator('#strays-done th').allInnerTexts();
  if (heads.join('|') !== 'Amount|Resolution|Customer|Approved by|Approved at (UTC)|Payout tx') problems.push(`desk: the Resolved columns are ${heads.join('|')}.`);
  await desk.locator('#strays-open .why', { hasText: /(Connect|Install) a wallet to approve\./ }).first().waitFor({ state: 'attached', timeout: 15_000 }).catch(() => { problems.push('desk: with no wallet connected an open deposit does not say why it cannot be approved.'); });
  if (text.includes('No paid arrivals.') && text.includes('No open deposits.')) problems.push('desk: the recorded run is not shown.');
  const [title, tabs0] = await Promise.all([desk.locator('[data-view="unmatched"] h1').boundingBox(), desk.locator('[data-view="unmatched"] .tabs').boundingBox()]);
  if (!title || !tabs0 || title.y >= tabs0.y) problems.push('desk: the title does not come before the tabs.');
  if ((await desk.locator('#strays-open .row').count()) !== Number(await desk.locator('#count-open').innerText())) problems.push('desk: the Open count is not the number of open deposits.');
  await desk.setViewportSize({ width: 390, height: 844 });
  for (const view of ['home', 'unmatched', 'payments', 'customers', 'treasury']) {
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
  if ((await desk.getByRole('button', { name: 'Send test payment' }).count()) !== 1) problems.push('desk: there is not exactly one Send test payment button.');
  await desk.getByRole('button', { name: 'Send test payment' }).click();
  await desk.locator('#test-payment-customer').fill('9');
  if (!(await desk.locator('#test-payment-hint').isVisible())) problems.push('desk: an unknown customer in the test payment does not say it lands in Sandbox unmatched.');
  await desk.locator('#test-payment-cancel').click();
  if (await desk.locator('#test-payment-dialog').evaluate((d) => (d as HTMLDialogElement).open)) problems.push('desk: Cancel does not close the test payment dialog.');
  await desk.locator('#sandbox-balance .kpi-c', { hasText: 'Test treasury, separate from the main treasury' }).waitFor({ timeout: 120_000 }).catch(() => { problems.push('desk: Sandbox shows no balance.'); });
  const sandboxGap = await desk.evaluate(() => {
    const cards = [...document.querySelectorAll('#sandbox > *')].map((el) => el.getBoundingClientRect());
    return cards.slice(1).every((box, i) => box.top - (cards[i]?.bottom ?? 0) >= 8);
  });
  if (!sandboxGap) problems.push('desk: the Sandbox cards touch each other.');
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
  const listBox = await desk.locator('#strays-open .list').first().boundingBox();
  const splitBox = await desk.locator('#strays-open .split').first().boundingBox();
  if (!listBox || !splitBox || Math.abs(listBox.height - splitBox.height) > 2) problems.push('desk: the list divider does not run the full height of the Unmatched card.');
  if (!(await detail.locator('p.sentence').isVisible()) || !(await detail.locator('details.dt[open]').first().isVisible())) problems.push('desk: the Unmatched detail does not show the reason sentence and open details.');
  const headGap = await detail.locator('.sec h2').first().evaluate((el) => Number.parseFloat(getComputedStyle(el).marginBottom));
  if (headGap < 8) problems.push('desk: a section heading sits tight against its content.');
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
  if (!/^0x[0-9a-fA-F]{40}$/.exec(await pay.locator('.kvl .fv.a').first().innerText())) problems.push('pay: Base Sepolia shows no deposit address.');
  if (await pay.locator('[role=tab][data-method=scan]').isDisabled()) problems.push('pay: Base does not offer Scan or copy.');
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
