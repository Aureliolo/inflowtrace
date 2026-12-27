import { nativeToScVal } from '@stellar/stellar-sdk';
import type { Locator, Page } from 'playwright';
import snapshot from '../../data/desk-snapshot.json' with { type: 'json' };
import { EXAMPLE_TX } from '../../src/web/deposit-model.ts';
import type { TestRun } from './headless.ts';
import { answers, contractRoute, pressRetry, testPaymentRoute } from './replies.ts';

const SOROBAN = 'https://soroban-testnet.stellar.org/**';
const PAYMENT_TX = `0x${'1'.repeat(64)}`;
const SIGNED_TX = 'c'.repeat(64);

const newPage = async ({ context, listen }: TestRun, where: string): Promise<Page> => {
  const page = await context.newPage();
  listen(page, () => where);
  return page;
};

const seen = ({ problems }: TestRun, target: Locator, problem: string): Promise<void> =>
  target.waitFor({ timeout: 60_000 }).catch(() => {
    problems.push(problem);
  });

const testModePage = async (run: TestRun, listed?: () => TestRun['opened']): Promise<Page> => {
  run.contractSays = 'accept';
  const page = await newPage(run, 'desk: Test mode behaviours');
  await page.addInitScript(() => {
    localStorage.clear();
  });
  await run.openDeposits(page, listed);
  await page.route(SOROBAN, contractRoute(run));
  return page;
};

const focused = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const element = document.activeElement;
    return element instanceof HTMLInputElement ? element.value : (element?.getAttribute('data-f') ?? '');
  });

const moreMenu = async (run: TestRun): Promise<void> => {
  const { base, problems } = run;
  const page = await newPage(run, 'desk: More menu');
  await page.goto(base + '#unmatched');
  await page.locator('[data-view="unmatched"] [data-t="done"]').click();
  const menu = page.locator('#page-more details.menu-pop');
  const summary = menu.locator('summary');
  const isOpen = (): Promise<boolean> => menu.evaluate((d) => (d as HTMLDetailsElement).open);
  await summary.click();
  await page.locator('#status').click();
  if (await isOpen()) problems.push('desk: a click outside does not close the More menu.');
  await summary.click();
  await menu.locator('.pop button:visible').first().focus();
  await page.keyboard.press('Escape');
  if (await isOpen()) problems.push('desk: Escape does not close the More menu.');
  if (!(await summary.evaluate((s) => s === document.activeElement)))
    problems.push('desk: Escape on the More menu does not return focus to its button.');
  await page.close();
};

const searchedPickAndArrival = async (run: TestRun): Promise<void> => {
  const { base, problems, opened } = run;
  let arrived = false;
  const page = await testModePage(run, () => (arrived ? opened : opened.slice(1)));
  await page.goto(base + '#sandbox');
  const card = page.locator('#sandbox-card');
  await card.locator('[data-a="unsolo"], [data-f="p-other"]').first().press('Space');
  const search = card.locator('[data-f="q"]');
  const id = await card.locator('[role="option"]').nth(1).getAttribute('data-c');
  await search.press('ArrowDown');
  await search.press('ArrowDown');
  await search.press('Enter');
  const picked = `credit:${id ?? ''}`;
  const checked = card.locator('input[type="radio"]:checked');
  if ((await checked.inputValue()) !== picked)
    problems.push('desk: arrow keys and Enter do not pick the searched customer.');
  if ((await focused(page)) !== picked) problems.push('desk: picking a searched customer loses the focus.');
  arrived = true;
  await pressRetry(page);
  await seen(run, page.locator('#sandbox-desk .row'), 'desk: a new arrival does not join the Test mode queue.');
  if ((await checked.inputValue()) !== picked) problems.push('desk: a new arrival loses the picked customer.');
  if ((await focused(page)) !== picked) problems.push('desk: a new arrival moves the keyboard focus.');
  await page.close();
};

const phoneNetworkFocus = async (run: TestRun): Promise<void> => {
  const { base, problems } = run;
  const page = await newPage(run, 'pay: network picker focus');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + 'pay.html?id=7&amount=2');
  const summary = page.locator('.netd summary');
  await summary.press('Enter');
  const other = page.locator('.nets [data-net][aria-pressed="false"]').first();
  const network = (await other.getAttribute('data-net')) ?? '';
  await other.press('Enter');
  await seen(
    run,
    page.locator(`.netd:not([open]):has([data-net="${network}"][aria-pressed="true"])`),
    'pay: picking a network on a phone does not fold the picker.',
  );
  if (!(await page.evaluate(() => document.activeElement?.matches('.netd summary') === true)))
    problems.push('pay: picking a network on a phone loses the keyboard focus.');
  await page.close();
};

const refundKeptAfterReload = async (run: TestRun): Promise<void> => {
  const { base } = run;
  const page = await testModePage(run);
  await page.route('**/settle', (route) => route.fulfill(answers(200, { ok: true, hash: SIGNED_TX })));
  await page.route('**/refund-leg**', (route) => route.fulfill(answers(200, {})));
  await page.goto(base + '#sandbox');
  const card = page.locator('#sandbox-card');
  const refund = card.locator('input[value="refund"]');
  const approve = card.locator('[data-a="approve"]:not([aria-disabled="true"])', { hasText: 'Approve refund' });
  await card.locator('[data-a="approve"]').waitFor();
  if ((await refund.count()) > 0) await refund.press('Space');
  await approve.click();
  await page.waitForFunction(
    (hash) => (sessionStorage.getItem('inflowtrace.test-facts') ?? '').includes(hash),
    SIGNED_TX,
  );
  await page.reload();
  await seen(
    run,
    card.locator(`a[data-f="tx"][href$="${SIGNED_TX}"]`),
    'desk: a reload after an approval forgets its transaction.',
  );
  await page.close();
};

const travellingPaymentAfterReload = async (run: TestRun): Promise<void> => {
  const { base } = run;
  const page = await testModePage(run);
  await page.route(
    '**/test-payment',
    testPaymentRoute(() => ({ customerId: '999' })),
  );
  await page.goto(base + '#sandbox');
  await page.getByRole('banner').getByRole('button', { name: 'Send test payment' }).click();
  await page.locator('#test-payment-send:enabled').waitFor({ timeout: 60_000 });
  await page.locator('#test-payment-customer').fill('7');
  await page.locator('#test-payment-send').click();
  const notice = page.locator(`#sandbox-top [data-pending="${PAYMENT_TX}"]`);
  await notice.waitFor();
  await page.reload();
  await seen(run, notice, 'desk: a reload drops the notice of a travelling payment.');
  await page.close();
};

const noSidewaysScroll = async ({ problems }: TestRun, page: Page, name: string): Promise<void> => {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
      problems.push(`${name} scrolls sideways at 320 px wide in ${colorScheme}.`);
  }
};

const doubleTapAndNarrowPages = async (run: TestRun): Promise<void> => {
  const { base, problems, opened } = run;
  const value = nativeToScVal(20_000_000n, { type: 'i128' }).toXdr('base64');
  const page = await testModePage(run, () => opened.map((event) => ({ ...event, value })));
  let approved = 0;
  await page.route(SOROBAN, (route) => (approved ? new Promise<void>(() => undefined) : route.fallback()));
  await page.route('**/settle', async (route) => {
    approved += 1;
    await page.waitForTimeout(500);
    await route.fulfill(
      answers(200, {
        ok: false,
        kind: 'recorded',
        message: 'The approval is recorded.',
        signed: { hash: SIGNED_TX, url: `https://stellar.expert/explorer/testnet/tx/${SIGNED_TX}` },
      }),
    );
  });
  await page.goto(base + '#sandbox');
  const card = page.locator('#sandbox-card');
  await card.locator('[data-f="amount"]', { hasText: '2.00' }).waitFor({ timeout: 60_000 });
  await card.locator('[data-a="unsolo"], [data-f="p-other"]').first().press('Space');
  await card.locator('[role="option"][data-c="7"]').click();
  await card.locator('[data-a="approve"]:not([aria-disabled="true"])', { hasText: 'Approve credit' }).dblclick();
  await seen(run, card.getByText('1 of 2 approvals').first(), 'desk: a first approval does not show 1 of 2 approvals.');
  if (approved !== 1) problems.push(`desk: a double tap on Approve credit sends ${String(approved)} requests.`);
  await page.setViewportSize({ width: 320, height: 844 });
  for (const view of ['sandbox', 'home', 'unmatched', 'memos']) {
    await page.evaluate((hash) => {
      location.hash = hash;
    }, view);
    await page.locator(`[data-view="${view}"]`).waitFor();
    if (view === 'memos') await page.locator('#memo-status', { hasText: 'Done.' }).waitFor({ timeout: 30_000 });
    await noSidewaysScroll(run, page, `desk: the ${view} view`);
  }
  for (const path of ['pay.html?id=7&amount=2', `deposit.html?tx=${EXAMPLE_TX}`]) {
    const other = await newPage(run, path);
    await other.setViewportSize({ width: 320, height: 844 });
    await other.goto(base + path);
    if (path.startsWith('pay.html')) await other.locator('#main [data-net]').first().waitFor({ state: 'attached' });
    else await other.getByRole('heading', { name: 'Not found yet' }).waitFor();
    await noSidewaysScroll(run, other, path);
    await other.close();
  }
  await page.close();
};

const searchExportAndHome = async (run: TestRun): Promise<void> => {
  const { base, problems } = run;
  const settled = snapshot.find((d) => d.chain.settled?.kind === 'credit')?.txHash ?? '';
  const page = await newPage(run, 'desk: search and export');
  await page.goto(base);
  const search = page.locator('#top-search');
  const rows = page.locator('#payments-body .xb');
  await search.fill(settled);
  await search.press('Enter');
  await seen(run, rows.first(), 'desk: the search does not find a settled deposit.');
  if ((await rows.count()) !== 1) problems.push('desk: the search for one deposit does not leave one row.');
  await page.locator('[data-view="payments"] [data-clear-search]').click();
  if ((await search.inputValue()) !== '') problems.push('desk: clearing the search leaves its text.');
  const [csv] = await Promise.all([page.waitForEvent('download'), page.locator('#export').click()]);
  if (!csv.suggestedFilename().startsWith('payments'))
    problems.push(`desk: a CSV of payments is named ${csv.suggestedFilename()}.`);
  await page.locator('nav [data-go="home"]:visible').first().click();
  await seen(run, page.locator('[data-view="home"]'), 'desk: Home does not open after an export.');
  await page.close();
};

const narrowTooltips = async (run: TestRun): Promise<void> => {
  const { base, problems } = run;
  const page = await newPage(run, 'desk: chart tooltip');
  await page.setViewportSize({ width: 320, height: 844 });
  await page.clock.setFixedTime(new Date((Math.max(...snapshot.map((d) => d.ledgerTime)) + 60) * 1000));
  await page.goto(base);
  const bars = page.locator('#home-body section[aria-label="Inflow"]:not(.stale) .bars .bk');
  await bars.first().waitFor();
  const bar = bars.last();
  await bar.hover();
  const inside = await bar.evaluate((element) => {
    const tip = getComputedStyle(element, '::after');
    const left = element.getBoundingClientRect().left + parseFloat(tip.left) + new DOMMatrix(tip.transform).m41;
    const width = parseFloat(tip.width) + parseFloat(tip.paddingLeft) + parseFloat(tip.paddingRight);
    return left >= 0 && left + width <= window.innerWidth;
  });
  if (!inside) problems.push('desk: the chart tooltip at the right edge leaves a 320 px window.');
  await page.close();
};

export const behaviours = async (run: TestRun): Promise<void> => {
  for (const journey of [
    moreMenu,
    searchedPickAndArrival,
    phoneNetworkFocus,
    refundKeptAfterReload,
    travellingPaymentAfterReload,
    doubleTapAndNarrowPages,
    searchExportAndHome,
    narrowTooltips,
  ])
    await journey(run).catch((error: unknown) => {
      run.problems.push(`${journey.name}: ${error instanceof Error ? error.message : String(error)}`);
    });
};
