import axe from 'axe-core';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { preview } from 'vite';
import snapshot from '../../data/desk-snapshot.json' with { type: 'json' };
import { EXAMPLE_TX } from '../../src/web/deposit-model.ts';
import { config } from '../../src/web/testing.ts';
import {
  LEDGER,
  answers,
  cannedRoute,
  chainRoute,
  contractRoute,
  cors,
  creditEvent,
  moneyRoute,
  pressRetry,
  testModeReplies,
  testPaymentRoute,
  type Chain,
  type ContractSays,
  type TestMode,
} from './replies.ts';
import { behaviours } from './behaviours.ts';

interface Run {
  base: string;
  browser: Browser;
  context: BrowserContext;
  problems: string[];
  desk: Page;
  contractSays: ContractSays;
  listen: (page: Page, where: () => string) => void;
  open: (path: string) => Promise<Page>;
  go: (view: string) => Promise<void>;
  box: (selector: string) => Promise<Box>;
}

type Box = Awaited<ReturnType<Locator['boundingBox']>>;
export type TestRun = Run & TestMode;
type PayRun = Run & { pay: Page };
type PhoneRun = PayRun & { kvl: Box | undefined };

const payPath = 'pay.html?id=7&amount=2';

const noWalletNote = (desk: Page): Locator =>
  desk
    .locator('#strays-open .det-wrap [role="status"]', { hasText: 'No wallet found.' })
    .filter({ has: desk.locator('a[href="#sandbox"]', { hasText: 'Try it in Test mode' }) })
    .first();

const start = async (base: string, browser: Browser, problems: string[]): Promise<Run> => {
  const context = await browser.newContext();
  await context.route((url) => !url.href.startsWith(base), cannedRoute(problems));
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // Headless Chromium on Windows clips the real cursor when a page takes pointer lock.
  await context.addInitScript(() => {
    Element.prototype.requestPointerLock = () => Promise.resolve();
  });
  const listen = (page: Page, where: () => string): void => {
    page.on('console', (m) => m.type() === 'error' && problems.push(`${where()}: ${m.text()}`));
    page.on('pageerror', (e) => problems.push(`${where()}: ${e.message}`));
  };
  const open = async (path: string) => {
    const page = await context.newPage();
    listen(page, () => path);
    await page.goto(base + path);
    return page;
  };

  const desk = await open('');
  const go = (view: string): Promise<void> =>
    desk.evaluate((v) => document.querySelector<HTMLElement>(`nav [data-go="${v}"]`)?.click(), view);
  const box = async (selector: string) => desk.locator(selector).first().boundingBox();
  return { base, browser, context, problems, desk, contractSays: 'refuse', listen, open, go, box };
};

const deskHome = async (run: Run): Promise<void> => {
  const { problems, desk, go, box } = run;
  const sidebar = (await desk.locator('.acct').textContent()) ?? '';
  if (!sidebar.includes('Northwind Supply Demo'))
    problems.push('desk: the sidebar does not name the demo shop: ' + sidebar);
  if ((await desk.locator('main').count()) !== 1)
    problems.push('desk: the page has more or fewer than one main landmark.');
  await go('unmatched');
  await go('payments');
  await desk.goBack();
  if (!desk.url().endsWith('#unmatched')) problems.push('desk: Back does not return to the previous view.');
  await desk.locator('#approvals').setInputFiles('test/fixtures/demo/approvals.json');
  await desk.locator('#status', { hasText: 'Updated' }).waitFor({ timeout: 120_000 });
  await desk.locator('#home-body .strip').waitFor({ state: 'attached' });
  const homeText = await desk.locator('#home-body').innerText();
  for (const part of ['Treasury balance', 'In transit', 'Route health'])
    if (!homeText.includes(part)) problems.push(`desk: Home does not show ${part}.`);
  if (
    (await desk.locator('nav, #home-body, #payments-body, #customers-body, [data-view="treasury"]').allInnerTexts())
      .join(' ')
      .toLowerCase()
      .includes('stray')
  )
    problems.push('desk: the interface says stray.');
  await desk.locator('#approvals-status', { hasText: 'Read 3 approval records' }).waitFor({ timeout: 120_000 });
  await desk.locator('.top #wal a', { hasText: 'Install wallet' }).waitFor({ state: 'attached', timeout: 30_000 });
  await desk.evaluate(() => {
    const target = document.querySelector('#strays-open');
    const seen = { count: 0 };
    if (target)
      new MutationObserver((list) => {
        seen.count += list.length;
      }).observe(target, { childList: true, subtree: true });
    Object.assign(window, { openRedraws: seen });
  });
  await desk.waitForFunction(
    () => !(document.querySelector('#home-body')?.textContent ?? '').includes('Reading source networks'),
    undefined,
    { timeout: 120_000 },
  );
  if ((await desk.evaluate(() => (window as unknown as { openRedraws: { count: number } }).openRedraws.count)) > 0)
    problems.push('desk: the open Unmatched list is redrawn when the transit read finishes.');
  await go('home');
  const [strip, grid, connectBox] = await Promise.all([
    box('#home-body .strip'),
    box('#home-body .hgrid'),
    box('.top .tsend'),
  ]);
  if (!strip || !grid || Math.abs(grid.y - (strip.y + strip.height) - 12) > 1)
    problems.push('desk: the Home card rows are not 12 px apart.');
  if (!strip || !connectBox || Math.abs(strip.x + strip.width - (connectBox.x + connectBox.width)) > 1)
    problems.push('desk: the Home cards do not end where the header buttons end.');
  const orange = await desk.locator('.tb').evaluate((el) => getComputedStyle(el).backgroundColor);
  if (orange !== 'rgb(255, 155, 61)') problems.push(`desk: the Testnet banner is ${orange}, not the mock's orange.`);
  const reasons = (await desk.locator('#home-body .pu .um .muted').allInnerTexts()).join(' ');
  if (/never issued|hook/.test(reasons)) problems.push(`desk: the Home reason is not plain: ${reasons}`);
  if ((await desk.locator('#home-body').innerText()).includes('Only the last'))
    problems.push('desk: Home explains how the transit read works.');
  if ((await desk.locator('#routes').innerText()).includes('No recent delivery'))
    problems.push('desk: an idle route says No recent delivery.');
};

const reviewButtons = async (run: Run): Promise<void> => {
  const { problems, desk, go } = run;
  const reviewed = async (n: number): Promise<{ want: string; got: string; focused: boolean; ring: string }> => {
    await go('home');
    const button = desk.locator('#home-body [data-review]').nth(n);
    const want = (await button.getAttribute('data-review')) ?? '';
    await button.press('Enter');
    return desk.evaluate((tx) => {
      const rows = [...document.querySelectorAll<HTMLElement>('#strays-open .row')];
      const index = rows.findIndex((row) => row.hasAttribute('aria-current'));
      const amount = document.querySelector('#strays-open .det-wrap [data-f="amount"]');
      return {
        want: tx,
        got: rows[index]?.dataset['tx'] ?? '',
        focused: document.activeElement === amount,
        ring: amount === null ? '' : getComputedStyle(amount).outlineStyle,
      };
    }, want);
  };
  const reviewCount = await desk.locator('#home-body [data-review]').count();
  if (reviewCount < 2) problems.push('desk: Home shows fewer than two Review buttons to check.');
  for (let n = 0; n < reviewCount; n += 1) {
    const result = await reviewed(n);
    if (result.got !== result.want || !result.focused)
      problems.push(`desk: Review ${String(n)} opens ${result.got} instead of ${result.want}.`);
    if (result.ring !== 'solid')
      problems.push(`desk: the focused amount has a ${result.ring} ring, not the solid one.`);
  }
  await go('unmatched');
  await desk.selectOption('#strays-open select[data-facet="date"]', 'day');
  for (let n = 0; n < reviewCount; n += 1) {
    const result = await reviewed(n);
    if (result.got !== result.want || !result.focused)
      problems.push(`desk: Review ${String(n)} with a Date filter set opens ${result.got} instead of ${result.want}.`);
  }
  await go('unmatched');
  await desk.selectOption('#strays-open select[data-facet="date"]', '');
};

const unmatchedDeposits = async (run: Run): Promise<void> => {
  const { problems, desk } = run;
  const open = (await desk.locator('#strays-open').textContent()) ?? '';
  const done = (await desk.locator('#strays-done').textContent()) ?? '';
  if (open.includes('Approved by'))
    problems.push('desk: an approval was shown for an open deposit the file does not sign.');
  if ((await desk.locator('#strays-done td:nth-child(4) .mono').count()) < 1)
    problems.push('desk: Resolved shows no approver for a settlement an approver signed.');
  const heads = await desk.locator('#strays-done th').allInnerTexts();
  if (heads.join('|') !== 'Amount|Result|ID given|Approved by|When (UTC)|Transaction')
    problems.push(`desk: the Resolved columns are ${heads.join('|')}.`);
  const noWallet = noWalletNote(desk);
  await noWallet.waitFor({ state: 'attached', timeout: 15_000 }).catch(() => {
    problems.push('desk: with no wallet connected an open deposit does not say why it cannot be approved.');
  });
  if (open.includes('No open deposits') || done.includes('Nothing resolved yet'))
    problems.push('desk: the recorded run is not shown.');
  const [title, tabs0] = await Promise.all([
    desk.locator('[data-view="unmatched"] h1').boundingBox(),
    desk.locator('[data-view="unmatched"] .tabs').boundingBox(),
  ]);
  if (!title || !tabs0 || title.y >= tabs0.y) problems.push('desk: the title does not come before the tabs.');
  if ((await desk.locator('#strays-open .row').count()) !== Number(await desk.locator('#count-open').innerText()))
    problems.push('desk: the Open count is not the number of open deposits.');
};

const missingMemos = async (run: Run): Promise<void> => {
  const { problems, desk, go } = run;
  await go('memos');
  await desk.locator('#memo-status', { hasText: 'Done. 3 deposits read' }).waitFor({ timeout: 30_000 });
  const memoText = await desk.locator('[data-view="memos"]').innerText();
  for (const part of ['Possible owner', 'Same test on this account', 'Of 3 deposits. 25.00 XLM'])
    if (!memoText.includes(part)) problems.push(`desk: Missing memos does not show ${part}.`);
  const again = desk.waitForRequest('https://horizon.stellar.org/**', { timeout: 10_000 });
  await desk.locator('#memo-form button[type="submit"]').click();
  await again.catch(() => {
    problems.push('desk: Check account does not read the same account again.');
  });
  const refund = desk.locator('#memo-body .memo-result');
  await desk.locator('#memo-body [data-memo-row]').nth(1).click();
  const beforeCheck = problems.length;
  await desk.locator('[data-memo-check]').click();
  await refund.locator('h3', { hasText: 'No sign against a refund' }).waitFor({ timeout: 30_000 });
  if ((await refund.locator('[data-copy]').count()) !== 4)
    problems.push('desk: a passed refund check does not show four Copy buttons.');
  if ((await refund.innerText()).includes('Copy unsigned transaction'))
    problems.push('desk: a mainnet refund check offers a transaction.');
  // The browser logs the 404 of an unlisted sender itself.
  const unlisted = problems.findIndex((p, i) => i >= beforeCheck && p.includes('status of 404'));
  if (unlisted >= 0) problems.splice(unlisted, 1);
  await desk.locator('[data-memo-check]').first().click();
  await refund
    .getByText('StellarExpert lists the sender as Binance.')
    .waitFor({ timeout: 30_000 })
    .catch(() => {
      problems.push('desk: a listed sender is not named.');
    });
  if ((await refund.getByRole('button', { name: 'Copy question' }).count()) !== 1)
    problems.push('desk: a refused refund does not offer the question.');
};

const narrowDesk = async (run: Run): Promise<void> => {
  const { problems, desk, go } = run;
  await go('home');
  await desk.locator('#home-body [data-per="3d"]').press('Enter');
  if ((await desk.evaluate(() => document.activeElement?.getAttribute('data-per'))) !== '3d')
    problems.push('desk: choosing a period loses the focus.');
  await desk.setViewportSize({ width: 320, height: 844 });
  await go('treasury');
  if (
    await desk.evaluate(() => [...document.querySelectorAll('.tre section')].some((s) => s.scrollWidth > s.clientWidth))
  )
    problems.push('desk: a Treasury table is cut at 320 px wide.');
  await desk.setViewportSize({ width: 390, height: 844 });
  for (const view of ['home', 'unmatched', 'payments', 'customers', 'treasury', 'memos']) {
    await go(view);
    if (
      await desk.evaluate(
        () =>
          document.documentElement.scrollWidth > window.innerWidth ||
          [...document.querySelectorAll('.table-wrap')].some((w) => w.scrollWidth > w.clientWidth),
      )
    )
      problems.push(`desk: the ${view} view scrolls sideways at 390 px wide.`);
  }
  await desk.setViewportSize({ width: 320, height: 844 });
  for (const view of ['payments', 'unmatched', 'customers']) {
    await go(view);
    if (view === 'unmatched') {
      if (await desk.locator('#dc-back').isVisible()) await desk.locator('#dc-back').click();
      await desk.locator('[data-t="done"]').click();
    }
    await desk.locator(`[data-view="${view}"] .xb:visible`).first().click();
    if (
      await desk.evaluate(
        () =>
          document.documentElement.scrollWidth > window.innerWidth ||
          [...document.querySelectorAll('.tbl, .table-wrap')].some((w) => w.scrollWidth > w.clientWidth),
      )
    )
      problems.push(`desk: the ${view} list is cut at 320 px wide.`);
    await desk.locator(`[data-view="${view}"] .xb[aria-expanded="true"]:visible`).first().click();
    if (view === 'unmatched') await desk.locator('[data-t="open"]').click();
  }
  await desk.setViewportSize({ width: 390, height: 844 });
  await desk.evaluate(() => {
    const spacer = document.createElement('div');
    spacer.style.height = '3000px';
    document.querySelector('main')?.append(spacer);
  });
  const clashing = await desk.evaluate(() => {
    const names = new Set(
      [...document.querySelectorAll('[data-view]')].map((section) => section.getAttribute('data-view')),
    );
    return [...document.querySelectorAll('[id]')].map((element) => element.id).filter((id) => names.has(id));
  });
  if (clashing.length > 0)
    problems.push(
      `desk: an element id equals a view name (${clashing.join(', ')}), so the browser scrolls to it on a hash change.`,
    );
};

const viewsOpenAtTop = async (run: Run): Promise<void> => {
  const { problems, desk, go, box } = run;
  const scrolledUnder = async (view: string): Promise<boolean> => {
    await desk.waitForFunction(
      (v) => document.querySelector(`[data-view="${v}"]`)?.hasAttribute('hidden') === false,
      view,
    );
    const title = await box(`[data-view="${view}"] h1`);
    await desk.waitForTimeout(500);
    return (await desk.evaluate(() => window.scrollY)) !== 0 || !title || title.y < 52;
  };
  for (const [from, to] of [
    ['payments', 'sandbox'],
    ['home', 'payments'],
  ] as const) {
    await go(from);
    await desk.evaluate(() => {
      window.scrollTo(0, 300);
    });
    await desk.evaluate((v) => {
      location.hash = v;
    }, to);
    if (await scrolledUnder(to))
      problems.push(`desk: the ${to} view opens scrolled under the header when its address is set from ${from}.`);
  }
  await go('sandbox');
  await desk.evaluate(() => {
    window.scrollTo(0, 300);
  });
  await go('payments');
  await desk.goBack();
  if (await scrolledUnder('sandbox')) problems.push('desk: Back to Test mode opens it scrolled under the header.');
};

const phoneDesk = async (run: Run): Promise<void> => {
  const { problems, desk, go, box } = run;
  const noWallet = noWalletNote(desk);
  await go('home');
  const bar = await box('.top');
  if (!bar || bar.height > 56) problems.push('desk: the phone header is more than one bar.');
  if ((await desk.locator('#side .acct').isVisible()) || (await desk.locator('.top .search').isVisible()))
    problems.push('desk: the phone header still shows the account or the search.');
  await go('unmatched');
  const row = desk.locator('#strays-open .row').first();
  await row.click();
  if (!(await noWallet.isVisible()))
    problems.push('desk: an open deposit shows no reason it cannot be approved at 390 px wide.');
  await desk.goBack();
  if (
    (await desk.locator('#strays-open .split').getAttribute('data-m')) !== 'list' ||
    !desk.url().endsWith('#unmatched')
  )
    problems.push('desk: Back from an open stray does not return to the list.');
  await desk.locator('[data-t="done"]').click();
  if (await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    problems.push('desk: Resolved scrolls sideways at 390 px wide.');
  if (((await desk.locator('#strays-done tbody tr').first().boundingBox())?.height ?? 999) > 110)
    problems.push('desk: a resolved record is not a compact row at 390 px wide.');
  const apart = await desk
    .locator('#strays-done tbody tr')
    .first()
    .evaluate((row) => {
      const middle = (selector: string): number => {
        const box = row.querySelector(selector)?.getBoundingClientRect();
        return box ? box.top + box.height / 2 : Number.NaN;
      };
      return Math.abs(middle('.badge') - middle('.xb .num'));
    });
  if (!(apart <= 1)) problems.push('desk: a resolved result badge is not in line with its amount.');
  await desk.locator('#strays-done .xb').first().click();
  if ((await desk.locator('#strays-done tr.ex:not([hidden]) .dc-said:visible').count()) !== 1)
    problems.push('desk: a resolved record does not expand to its card at 390 px wide.');
  await desk.locator('[data-t="open"]').click();
  await desk.evaluate(() => {
    document
      .getElementById('wallet-status')
      ?.replaceChildren(
        `The Varial account ${'GB6RFYBG'.repeat(7)} is not a listed approver. You can look but not approve.`,
      );
  });
  if (await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    problems.push('desk: a long wallet message scrolls the page sideways at 390 px wide.');
  await desk.evaluate(() => {
    document.getElementById('wallet-status')?.replaceChildren();
  });
};

const phoneMenu = async (run: Run): Promise<void> => {
  const { problems, desk } = run;
  await desk.locator('#menu').click();
  if ((await desk.evaluate(() => document.activeElement?.id)) !== 'menu-close')
    problems.push('desk: the phone menu does not move focus to its close button.');
  for (let i = 0; i < 12; i += 1) {
    await desk.keyboard.press('Tab');
    if (!(await desk.evaluate(() => document.getElementById('side')?.contains(document.activeElement))))
      problems.push('desk: Tab leaves the phone menu.');
  }
  const side = await desk.locator('#side').boundingBox();
  if (!side || side.y > 0 || side.height < 844) problems.push('desk: the phone menu does not cover the page.');
  await desk.keyboard.press('Escape');
  if ((await desk.locator('#menu').getAttribute('aria-expanded')) !== 'false')
    problems.push('desk: Escape does not close the phone menu.');
  await desk.locator('#menu').click();
  await desk.locator('#side nav [data-go="treasury"]').click();
  if ((await desk.evaluate(() => document.activeElement?.id)) !== 'menu')
    problems.push('desk: choosing a view in the phone menu does not return focus to the menu button.');
  if (!(await desk.title()).startsWith('Treasury')) problems.push('desk: the tab title does not name the view.');
  if (await desk.locator('.tsend .tl').isVisible())
    problems.push('desk: the phone header Send test payment button keeps its long label.');
  if (!(await desk.locator('.top .brand').isVisible())) problems.push('desk: the phone header does not name the app.');
  if ((await desk.locator('#side nav a[href^="pay.html"]').getAttribute('href')) !== 'pay.html?id=43&amount=2')
    problems.push('desk: the sidebar Pay page link is not the demo pay page.');
  if ((await desk.locator('#side nav a[href="deposit.html"]').count()) !== 1)
    problems.push('desk: the sidebar does not link to Find a deposit.');
};

const sendTestPayment = async (run: Run): Promise<void> => {
  const { problems, desk, go } = run;
  await go('home');
  let looks = 0;
  await desk.route(
    '**/test-payment',
    testPaymentRoute(() => ({
      customerId: '999',
      ...(looks++ === 0 && { refused: { status: 409, error: 'Two unmatched deposits are open.', retryAfter: 3 } }),
    })),
  );
  await desk.getByRole('banner').getByRole('button', { name: 'Send test payment' }).click();
  if (!desk.url().endsWith('#home')) problems.push('desk: opening Send test payment moves the view behind the dialog.');
  await desk
    .locator('#test-payment-refused', { hasText: 'Two unmatched deposits are open.' })
    .waitFor({ timeout: 5000 })
    .catch(() => {
      problems.push('desk: a full Test mode does not refuse the test payment.');
    });
  if (!(await desk.locator('#test-payment-send').isDisabled()))
    problems.push('desk: Send stays on while Test mode is full.');
  await desk
    .locator('#test-payment-send:enabled')
    .waitFor({ timeout: 10_000 })
    .catch(() => {
      problems.push('desk: Send does not come back after Test mode has room again.');
    });
  if (
    (await desk.locator('#test-payment-customer').inputValue()) !== '999' ||
    !(await desk.locator('#test-payment-amount').innerText()).includes('1.00 USDC')
  )
    problems.push('desk: the test payment does not take the customer ID and amount the Worker offers.');
  await desk.locator('#test-payment-customer').fill('7');
  await desk.locator('#test-payment-send').click();
  await desk.waitForURL(/#sandbox$/, { timeout: 10_000 }).catch(() => {
    problems.push('desk: sending a test payment does not move the desk to Test mode.');
  });
};

const attackPanel = async (run: Run): Promise<void> => {
  const { problems, desk, open, go } = run;
  await go('sandbox');
  if ((await desk.locator('[data-view="sandbox"] > p').count()) > 0)
    problems.push('desk: Test mode has an intro line under its title.');
  if ((await desk.getByRole('banner').getByRole('button', { name: 'Send test payment' }).count()) !== 1)
    problems.push('desk: there is not exactly one Send test payment button.');
  const breaker = await open('#sandbox');
  await breaker.setViewportSize({ width: 390, height: 844 });
  await breaker.route('https://soroban-testnet.stellar.org/**', contractRoute(run));
  const attacks = breaker.locator('#try-attack');
  const pressed = async (button: string, row: number, want: string): Promise<void> => {
    await attacks.locator(button).click();
    await attacks
      .locator('.res')
      .nth(row)
      .filter({ hasText: want })
      .waitFor({ timeout: 10_000 })
      .catch(() => {
        problems.push(`desk: the attack row ${String(row + 1)} does not say ${want}`);
      });
  };
  await pressed('[data-attack="all"]', 3, 'Error #6002.');
  if ((await attacks.locator('.res.ok').count()) !== 4) problems.push('desk: Run all does not show four refusals.');
  if (await breaker.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    problems.push('desk: the attack panel scrolls sideways at 390 px wide.');
  run.contractSays = 'accept';
  await pressed('[data-attack="0"]', 0, 'Accepted.');
  run.contractSays = 'down';
  const errors = problems.length;
  await pressed('[data-attack="1"]', 1, 'could not run');
  // The browser logs the aborted requests itself.
  problems.splice(errors, problems.length - errors, ...problems.slice(errors).filter((p) => p.startsWith('desk: the')));
  await breaker.close();
};

const refusedTestPayment = async (run: Run): Promise<void> => {
  const { problems, desk } = run;
  let asked = 0;
  await desk.route('**/test-payment', (route) =>
    route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({
        customerId: '443',
        ...(asked++ === 0 && {
          refused: {
            status: 429,
            error: 'All visitors share one test payment every 10 minutes, and one was just sent.',
            retryAfter: 3,
          },
        }),
      }),
    }),
  );
  await desk.getByRole('banner').getByRole('button', { name: 'Send test payment' }).click();
  await desk
    .locator('#test-payment-wait', { hasText: 'You can send in under a minute' })
    .waitFor({ timeout: 5000 })
    .catch(() => {
      problems.push('desk: a refused test payment does not show its wait before the press.');
    });
  if (!(await desk.locator('#test-payment-send').isDisabled()))
    problems.push('desk: Send stays on while a test payment would be refused.');
  await desk
    .locator('#test-payment-send:enabled')
    .waitFor({ timeout: 10_000 })
    .catch(() => {
      problems.push('desk: Send does not come back when the wait ends.');
    });
  await desk.locator('#test-payment-customer').fill('abc');
  if (!(await desk.locator('#test-payment-send').isDisabled()))
    problems.push('desk: a customer ID that is not a number can be sent.');
  await desk.locator('#test-payment-customer').fill('9');
  if (!(await desk.locator('#test-payment-hint').isVisible()))
    problems.push('desk: an unknown customer in the test payment does not say it lands in Test mode unmatched.');
  await desk.locator('#test-payment-cancel').click();
  if (await desk.locator('#test-payment-dialog').evaluate((d) => (d as HTMLDialogElement).open))
    problems.push('desk: Cancel does not close the test payment dialog.');
  let answerLate = (): void => undefined;
  const firstCheck = new Promise<void>((resolve) => {
    answerLate = resolve;
  });
  let waiting = 0;
  await desk.route('**/test-payment', async (route) => {
    if (waiting++ > 0)
      return route.fulfill(
        answers(200, {
          customerId: '999',
          refused: {
            status: 429,
            error: 'All visitors share one test payment every 10 minutes, and one was just sent.',
            retryAfter: 600,
          },
        }),
      );
    await firstCheck;
    return route.fulfill(answers(200, { customerId: '999' }));
  });
  await desk.getByRole('banner').getByRole('button', { name: 'Send test payment' }).click();
  if (!(await desk.locator('#test-payment-send').isDisabled()))
    problems.push('desk: Send is on before the check has answered.');
  await desk.locator('#test-payment-cancel').click();
  await desk.getByRole('banner').getByRole('button', { name: 'Send test payment' }).click();
  await desk
    .locator('#test-payment-refused', {
      hasText: 'All visitors share one test payment every 10 minutes, and one was just sent.',
    })
    .waitFor({ timeout: 5000 })
    .catch(() => {
      problems.push('desk: a newer refusal is not shown before the press.');
    });
  const late = desk.waitForResponse('**/test-payment');
  answerLate();
  await late;
  await desk.waitForTimeout(500);
  if (!(await desk.locator('#test-payment-send').isDisabled()))
    problems.push('desk: a late older answer replaces a newer refusal.');
  await desk.locator('#test-payment-cancel').click();
};

const staleTestMode = async (run: TestRun): Promise<void> => {
  const { base, context, problems, openDeposits } = run;
  const stale = await context.newPage();
  await openDeposits(stale);
  await stale.route('**/test-payment', (route) => route.fulfill(answers(200, { customerId: '999' })));
  await stale.goto(base + '#sandbox');
  await stale
    .waitForFunction(
      () =>
        document.querySelector('#sandbox-desk .det.dc') !== null &&
        document.querySelectorAll('#sandbox-desk .row').length === 1,
      undefined,
      {
        timeout: 60_000,
      },
    )
    .catch(() => {
      problems.push('desk: Test mode does not show one open card and one waiting row.');
    });
  await stale.getByRole('banner').getByRole('button', { name: 'Send test payment' }).click();
  await stale
    .locator('#test-payment-send:enabled')
    .waitFor({ timeout: 5000 })
    .catch(() => {
      problems.push("desk: the page's older cards keep Send off after the check says clear.");
    });
  await stale.route('**/test-payment', (route) => route.abort());
  await context.setOffline(true);
  await stale
    .locator('#test-payment-refused', { hasText: 'There is no connection.' })
    .waitFor({ timeout: 5000 })
    .catch(() => {
      problems.push('desk: the dialog does not say at once that there is no connection.');
    });
  if (!(await stale.locator('#test-payment-send').isDisabled()))
    problems.push('desk: Send test payment stays on with no connection.');
  await stale.unroute('**/test-payment');
  await stale.route('**/test-payment', (route) => route.fulfill(answers(200, { customerId: '999' })));
  await context.setOffline(false);
  await stale
    .locator('#test-payment-send:enabled')
    .waitFor({ timeout: 5000 })
    .catch(() => {
      problems.push('desk: the dialog does not recover when the connection returns.');
    });
  await stale.locator('#test-payment-cancel').click();
  await stale.route('**/test-payment', (route) =>
    route.fulfill(
      answers(200, {
        customerId: '999',
        refused: { status: 429, error: 'Each internet connection can send 2 test payments a day.', retryAfter: 600 },
      }),
    ),
  );
  await stale.getByRole('banner').getByRole('button', { name: 'Send test payment' }).click();
  await stale
    .locator('#test-payment-refused', { hasText: 'Each internet connection can send 2' })
    .waitFor({ timeout: 5000 });
  const flows = await stale.locator('#test-payment-refused a').evaluate((link) => {
    const stop = document.createRange();
    if (link.nextSibling) {
      stop.setStart(link.nextSibling, 0);
      stop.setEnd(link.nextSibling, 1);
    }
    const [end, dot] = [[...link.getClientRects()].at(-1), stop.getBoundingClientRect()];
    return end !== undefined && Math.abs(dot.left - end.right) <= 1 && Math.abs(dot.top - end.top) <= 2;
  });
  if (!flows) problems.push('desk: a refusal with a link is split into columns.');
  await stale.close();
};

const openTestModeFromHome = async (run: TestRun): Promise<void> => {
  const { base, context, problems, listen, sandbox, at, openDeposits } = run;
  const waiter = await context.newPage();
  listen(waiter, () => 'desk: Open Test mode');
  await waiter.addInitScript(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith('desk-read:')) localStorage.removeItem(key);
  });
  await waiter.setViewportSize({ width: 1440, height: 400 });
  await openDeposits(waiter);
  let drawSandbox: () => void = () => undefined;
  const clicked = new Promise<void>((done) => {
    drawSandbox = done;
  });
  await waiter.route('https://soroban-testnet.stellar.org/**', async (route) => {
    if ((route.request().postData() ?? '').includes(at(sandbox.treasury.id))) await clicked;
    await route.fallback();
  });
  await waiter.goto(base + '#home');
  await waiter.locator('[data-waiting]').click();
  drawSandbox();
  await waiter.locator('#sandbox-desk .det.dc').waitFor({ timeout: 60_000 });
  await waiter
    .waitForFunction(() => window.scrollY > 0, undefined, { timeout: 5000 })
    .catch(() => {
      problems.push('desk: Open Test mode does not scroll to the waiting deposit once it is drawn.');
    });
  await waiter.evaluate(() => {
    location.hash = 'home';
  });
  await waiter.locator('#home-body [data-try-dismiss]').press('Enter');
  if (!(await waiter.evaluate(() => document.querySelector('#home-body')?.contains(document.activeElement) === true)))
    problems.push('desk: dismissing Try it drops the focus.');
  await waiter.evaluate(() => {
    localStorage.removeItem('inflowtrace-try-dismissed');
  });
  await waiter.close();
};

const testModeAndUnmatched = async (run: TestRun): Promise<void> => {
  const { base, context, problems, listen, openDeposits } = run;
  run.contractSays = 'accept';
  const both = await context.newPage();
  listen(both, () => 'desk: Test mode and Unmatched');
  await openDeposits(both);
  await both.route('https://soroban-testnet.stellar.org/**', contractRoute(run));
  await both.goto(base + '#sandbox');
  await both.locator('#sandbox-desk .det.dc input[type=radio]').first().press('Space');
  await both
    .locator('#sandbox-desk .det.dc', { hasText: 'Cannot be undone.' })
    .waitFor({ timeout: 60_000 })
    .catch(() => {
      problems.push('desk: a checked Test mode card does not say it cannot be undone.');
    });
  const chosen = both.locator('#sandbox-desk input[type=radio]:checked');
  const choices = (): Promise<string[]> => chosen.evaluateAll((all) => all.map((r) => (r as HTMLInputElement).value));
  const picked = await choices();
  await both.evaluate(() => {
    location.hash = 'unmatched';
  });
  await both.locator('#strays-open .row', { hasText: 'Needs review' }).first().click();
  await both.locator('#strays-open article input[type=radio]').first().waitFor({ state: 'attached' });
  await both.evaluate(() => {
    location.hash = 'sandbox';
  });
  if (picked.length !== 1 || (await choices()).join() !== picked.join())
    problems.push('desk: a visit to Unmatched loses the choice picked in Test mode.');
  await both.close();
};

const testModePage = async (run: Run): Promise<void> => {
  const { problems, desk } = run;
  await desk
    .locator('#sandbox-balance .kpi-c', { hasText: 'Test treasury, separate from the main treasury' })
    .waitFor({ timeout: 120_000 })
    .catch(() => {
      problems.push('desk: Test mode shows no balance.');
    });
  if (!(await desk.locator('#sandbox-balance .kpi-v').innerText()).includes('12.34'))
    problems.push('desk: Test mode balance is not the chain balance of the sandbox treasury.');
  const sandboxGap = await desk.evaluate(() => {
    const cards = [...document.querySelectorAll('#sandbox-body > *')].map((el) => el.getBoundingClientRect());
    return cards.slice(1).every((box, i) => box.top - (cards[i]?.bottom ?? 0) >= 8);
  });
  if (!sandboxGap) problems.push('desk: Test mode cards touch each other.');
  await desk.evaluate(() => {
    for (const details of document.querySelectorAll<HTMLDetailsElement>('#sandbox-desk details')) details.open = true;
  });
  if ((await desk.locator('#sandbox-desk details pre').count()) === 0)
    problems.push('desk: Test mode shows no webhook delivery.');
  if (
    await desk.evaluate(
      () =>
        document.documentElement.scrollWidth > window.innerWidth ||
        [...document.querySelectorAll('#sandbox-desk pre')].some((pre) => pre.scrollWidth > pre.clientWidth),
    )
  )
    problems.push('desk: webhook Details run past their box at 390 px wide.');
};

const phonePayments = async (run: Run): Promise<void> => {
  const { problems, desk, go } = run;
  await go('payments');
  const heights = await desk
    .locator('#payments-body tbody tr:not(.ex)')
    .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  if (heights.length === 0 || heights.some((height) => height > 90))
    problems.push('desk: a payment is not a compact row at 390 px wide.');
  await desk.setViewportSize({ width: 320, height: 844 });
  if (await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    problems.push('desk: Payments scrolls sideways at 320 px wide.');
  await desk.setViewportSize({ width: 390, height: 844 });
  const wrapped = await desk
    .locator('#payments-body tbody .badge')
    .evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height > 30).map((el) => el.outerHTML));
  if (wrapped.length > 0) problems.push(`desk: a status badge wraps at 390 px wide: ${wrapped[0] ?? ''}`);
  await desk.locator('#payments-body .xb').first().click();
  if (!(await desk.locator('#payments-body tr.ex:not([hidden])').first().isVisible()))
    problems.push('desk: a payment does not expand at 390 px wide.');
  await desk.setViewportSize({ width: 1440, height: 900 });
};

const treasuryAndCustomers = async (run: Run): Promise<void> => {
  const { problems, desk, go } = run;
  await go('treasury');
  const treasury = await desk.locator('[data-view="treasury"]').innerText();
  if (!treasury.includes('Stellar testnet') || treasury.includes('Test SDF'))
    problems.push('desk: the treasury does not say Stellar testnet.');
  await go('customers');
  await desk.locator('#customers-body .xb').first().click();
  const shown = await desk.locator('#customers-body tr.ex:not([hidden]) .addr .mono').nth(1).innerText();
  await desk.locator('#customers-body tr.ex:not([hidden]) [data-copy]').nth(1).click();
  const copied = await desk.evaluate(() => navigator.clipboard.readText());
  if (copied !== shown) problems.push('desk: the copied address is not the address shown.');
  await desk.locator('#top-search').fill('zzzz-no-match');
  await desk.waitForTimeout(500);
  if ((await desk.locator('#customers-body tbody tr:not([hidden])').count()) !== 0)
    problems.push('desk: the top search does not filter customers.');
  if (!(await desk.locator('#customers-body [data-none]').isVisible()))
    problems.push('desk: the customers list says nothing when the search hides every row.');
  if (!(await desk.locator('[data-view="customers"] .fchip').innerText()).includes('zzzz-no-match'))
    problems.push('desk: the search shows no chip on the page it filters.');
  await desk.locator('[data-view="customers"] [data-search-chip] [data-clear-search]').click();
  if (
    (await desk.locator('#top-search').inputValue()) !== '' ||
    (await desk.locator('#customers-body tbody tr:not([hidden])').count()) === 0
  )
    problems.push('desk: the search chip does not clear the search.');
  await desk.locator('#top-search').pressSequentially('bob', { delay: 20 });
  await desk
    .waitForFunction(
      () => {
        const n = document.querySelectorAll('#customers-body tbody tr:not([hidden])').length;
        return n > 0 && n < document.querySelectorAll('#customers-body tbody tr').length;
      },
      undefined,
      { timeout: 3000 },
    )
    .catch(() => {
      problems.push('desk: the search does not update as you type.');
    });
};

const paymentsSearch = async (run: Run): Promise<void> => {
  const { problems, desk, go } = run;
  await go('payments');
  await desk.locator('#top-search').fill('zzzz-no-match');
  const noMatch = desk.locator('#payments-body', { hasText: 'No payments match' });
  await noMatch.waitFor();
  const exporting = desk.locator('#export');
  if ((await exporting.innerText()).trim() !== 'Export 0 rows' || !(await exporting.isDisabled()))
    problems.push('desk: the Export button does not say an empty list would export nothing.');
  await desk.locator('#top-search').fill('');
  await noMatch.waitFor({ state: 'detached' });
  await go('home');
  await go('payments');
  await desk.locator('#payments-body tbody tr:has(.xb)').first().locator('td').nth(2).click();
  if ((await desk.locator('#payments-body .xb[aria-expanded="true"]').count()) === 0)
    problems.push('desk: a click anywhere on a payment row does not open its detail.');
};

const walletButton = async (run: Run): Promise<void> => {
  const { problems, desk, go, box } = run;
  await go('home');
  if (await desk.locator('.top #connect').isVisible())
    problems.push('desk: Connect wallet shows on Home, where no wallet action exists.');
  await desk
    .locator('#home-body .tryit')
    .waitFor({ timeout: 15_000 })
    .catch(() => {
      problems.push('desk: Home shows no Try it panel to a first-time visitor.');
    });
  await desk.locator('#home-body [data-try-dismiss]').click();
  if (
    (await desk.locator('#home-body .tryit').count()) !== 0 ||
    (await desk.evaluate(() => localStorage.getItem('inflowtrace-try-dismissed'))) === null
  )
    problems.push('desk: dismissing Try it does not keep it dismissed.');
  await go('sandbox');
  if (await desk.locator('.top #connect').isVisible())
    problems.push('desk: Connect wallet shows in Test mode, where no wallet is needed.');
  await go('unmatched');
  const install = desk.locator('#strays-open .det-wrap a', { hasText: 'Install wallet' });
  await install.waitFor({ state: 'visible', timeout: 30_000 });
  if (await desk.locator('.top #connect').isVisible())
    problems.push('desk: Unmatched offers the wallet on the card and again in the header.');
  if ((await install.getAttribute('href')) !== 'https://varialwallet.com')
    problems.push('desk: Install wallet does not link to Varial.');
  await desk.locator('#top-search').fill('zzzz-no-match');
  await desk
    .locator('.top #connect')
    .waitFor({ timeout: 5000 })
    .catch(() => {
      problems.push('desk: a search with no match leaves no way to connect a wallet.');
    });
  await desk.locator('#top-search').fill('');
  const before = await Promise.all([box('.top .search'), box('.top')]);
  await desk.evaluate(() => {
    document
      .getElementById('wallet-status')
      ?.replaceChildren('Varial (formerly Freighter) was not found in this browser. You can look but not approve.');
  });
  const after = await Promise.all([box('.top .search'), box('.top'), box('#wallet-status')]);
  if (
    before[0]?.width !== after[0]?.width ||
    before[1]?.height !== after[1]?.height ||
    after[2] === null ||
    (await desk.locator('.top #wallet-status').count()) !== 0
  )
    problems.push('desk: a wallet message moves the header instead of showing as a toast.');
  await desk.evaluate(() => {
    document.getElementById('wallet-status')?.replaceChildren();
  });
};

const unmatchedCard = async (run: Run): Promise<void> => {
  const { problems, desk, go } = run;
  await go('unmatched');
  await desk.setViewportSize({ width: 1440, height: 900 });
  await desk.locator('#strays-open .row').first().click();
  const detail = desk.locator('#strays-open article');
  const banner = detail.locator('[role="status"]');
  const [head, why] = await Promise.all([detail.locator('.det-h').boundingBox(), banner.boundingBox()]);
  if (!head || !why || why.y < head.y + head.height)
    problems.push('desk: the reason it cannot be approved is not under the deposit header.');
  if (!(await banner.innerText()).startsWith('No wallet found.'))
    problems.push('desk: with no wallet installed the card does not say so.');
  if ((await detail.locator('button[data-a="connect"]', { hasText: /^Connect to approve$/ }).count()) !== 1)
    problems.push('desk: with no wallet installed the card does not offer Connect to approve.');
  if ((await detail.locator('#approvals').count()) !== 1 || (await detail.locator('details.dc-from').count()) !== 1)
    problems.push('desk: Import approval file or the From disclosure is missing.');
  if (
    /stray/i.test((await desk.locator('[data-view="unmatched"]').innerText()) + (await desk.locator('nav').innerText()))
  )
    problems.push('desk: the word Stray is shown.');
  const listBox = await desk.locator('#strays-open .list').first().boundingBox();
  const splitBox = await desk.locator('#strays-open .split').first().boundingBox();
  if (!listBox || !splitBox || Math.abs(listBox.height - splitBox.height) > 2)
    problems.push('desk: the list divider does not run the full height of the Unmatched card.');
  if (!(await detail.locator('.dc-why').isVisible()) || (await detail.locator('details[open]').count()) > 0)
    problems.push('desk: the Unmatched card does not show the reason and closed details.');
  await go('home');
  if ((await desk.locator('#desk [data-a="approve"]').count()) > 0)
    problems.push('desk: settle buttons are shown without a wallet.');
  console.log(`desk: ${await desk.locator('#status').innerText()}`);
};

const firstVisit = async (run: Run): Promise<void> => {
  const { problems, open } = run;
  const first = await open('');
  await first.locator('.strip').waitFor();
  if ((await first.locator('.pitch').count()) !== 0) problems.push('desk: Home shows a banner above the balance.');
  await first.close();
};

const savedData = async (run: Run): Promise<void> => {
  const { base, context, problems } = run;
  const slow = await context.newPage();
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await slow.route(
    (url) => !url.href.startsWith(base),
    async (route) => {
      await held;
      await route.abort();
    },
  );
  await slow.addInitScript(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith('desk-read:')) localStorage.removeItem(key);
  });
  await slow.goto(base);
  await slow.locator('#updated', { hasText: 'Updating' }).waitFor({ state: 'attached' });
  await slow.locator('#home-body .strip').waitFor({ state: 'attached' });
  for (const id of ['#payments-body', '#customers-body', '#treasury-body', '#strays-open'])
    if ((await slow.locator(`${id} .skel`).count()) > 0)
      problems.push(`desk: ${id} shows skeleton rows while saved data is at hand.`);
  if ((await slow.locator('#sandbox-desk .skel').count()) === 0)
    problems.push('desk: Test mode shows no skeleton rows while it has no saved data.');
  if ((await slow.locator('#updated').innerText()).startsWith('Updated'))
    problems.push('desk: saved data is shown as just updated.');
  if ((await slow.locator('#strays-open [data-a="approve"]').count()) > 0)
    problems.push('desk: a money action is offered from saved data.');
  await slow.waitForTimeout(3000);
  if ((await slow.locator('#home-body').innerText()).includes('No deposits yet'))
    problems.push('desk: a Test mode read draws an empty Home before the main read lands.');
  await slow.evaluate(() => {
    location.hash = '#unmatched';
  });
  await slow.evaluate(() => {
    location.hash = '#payments';
  });
  if ((await slow.locator('#payments-body').innerText()).includes('No payments yet'))
    problems.push('desk: leaving a view during the first load replaces the saved payments with zeros.');
  await slow.evaluate(() => {
    location.hash = '#home';
  });
  release();
  await slow
    .locator('[data-view="home"] .offline', { hasText: 'Last saved data' })
    .waitFor({ state: 'attached', timeout: 60_000 });
  if ((await slow.locator('#updated').innerText()) !== '')
    problems.push('desk: a failed read is told in the title row as well as in the notice.');
  for (const view of ['home', 'unmatched', 'payments', 'customers']) {
    const notice = slow.locator(`[data-view="${view}"] .offline`);
    if (
      !/^The live read failed\. Last saved data from \d+ \w+\./.test((await notice.textContent()) ?? '') ||
      (await notice.locator('[data-retry]').count()) !== 1
    )
      problems.push(`desk: the ${view} view does not say it shows saved data with a Retry.`);
  }
  if (await slow.locator('.tsend').isDisabled())
    problems.push('desk: a failed read of the main treasury switches off Send test payment.');
  if (/loading/i.test(await slow.locator('#status').innerText()))
    problems.push('desk: Unmatched still says it is loading after the live read failed.');
  await slow
    .locator('#sandbox-desk [data-retry]')
    .waitFor({ state: 'attached', timeout: 60_000 })
    .catch(() => {
      problems.push('desk: a failed Test mode read offers no Retry.');
    });
  if ((await slow.locator('#sandbox-body .skel').count()) > 0)
    problems.push('desk: a failed Test mode read leaves a skeleton.');
  await slow.evaluate(() => {
    location.hash = '#sandbox';
  });
  if (await slow.locator('#sandbox-balance').isVisible())
    problems.push('desk: a failed Test mode read with no saved data draws an empty balance card.');
  await slow.evaluate(() => {
    location.hash = '#home';
  });
  await slow.locator('[data-view="home"]').waitFor({ state: 'visible' });
  if ((await slow.locator('#routes, #home-body [aria-label="In transit"]').count()) > 0)
    problems.push('desk: Home keeps cards that only the failed live read can fill.');
  if ((await slow.locator('[data-view="unmatched"] :text("Last saved data")').count()) !== 1)
    problems.push('desk: Unmatched does not show the saved data notice exactly once.');
  const trying = await slow.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-retry]')];
    buttons.find((b) => b.closest('[data-view="home"]'))?.click();
    return { count: buttons.length, all: buttons.every((b) => b.disabled && b.textContent === 'Retrying') };
  });
  if (trying.count < 5 || !trying.all) problems.push('desk: Retry does not show that it is trying on every view.');
  await slow
    .locator('[data-view="home"] [data-retry]:not([disabled])')
    .waitFor({ timeout: 60_000 })
    .catch(() => {
      problems.push('desk: Retry never comes back after a failed read.');
    });
  await slow.unrouteAll({ behavior: 'ignoreErrors' });
  await slow.locator('[data-view="home"] [data-retry]').click();
  await slow
    .locator('#updated', { hasText: 'Updated' })
    .waitFor({ timeout: 60_000 })
    .catch(() => {
      problems.push('desk: Retry does not read the testnet again.');
    });
  if ((await slow.locator('[data-offline]:not(:empty), #sandbox-desk .offline').count()) > 0)
    problems.push('desk: the offline notice stays after a Retry read the testnet.');
  await slow.route(
    (url) => !url.href.startsWith(base),
    (route) => route.abort(),
  );
  await pressRetry(slow);
  await slow
    .locator('#sandbox-desk .offline', { hasText: 'Last saved data' })
    .waitFor({ state: 'attached', timeout: 60_000 })
    .catch(() => {
      problems.push('desk: a Test mode read that fails after a live load shows no stale notice.');
    });
  if (
    (await slow.locator('#sandbox-desk').innerText()).includes('no saved data') ||
    (await slow.locator('#sandbox-balance .kpi-c').count()) === 0
  )
    problems.push(
      'desk: a Test mode read that fails after a live load drops the last balance or says there is no saved data.',
    );
  await slow
    .locator('[data-view="payments"] .offline', { hasText: 'The live read failed' })
    .waitFor({ state: 'attached', timeout: 60_000 })
    .catch(() => {
      problems.push('desk: a read that fails after a live load shows no offline notice.');
    });
  if (!(await slow.locator('#payments-body .recon').textContent())?.includes('Could not read payments in transit'))
    problems.push('desk: Payments keeps its live reconciliation line after a read fails.');
  if (
    (await slow.locator('[data-view="home"] .offline [data-retry]').count()) !== 1 ||
    (await slow.locator('#routes').count()) > 0
  )
    problems.push('desk: a read that fails after a live load shows no Retry or keeps route health.');
  await slow.close();
};

const phoneVisits = async (run: Run): Promise<void> => {
  const { base, browser, problems } = run;
  const phoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const phone = await phoneContext.newPage();
  await phone.goto(base + '#home');
  await phone.locator('#home-body .skel, #home-body .strip').first().waitFor();
  await phone.waitForTimeout(1000);
  if ((await phone.evaluate(() => window.scrollY)) !== 0)
    problems.push('desk: at 390 x 844 the desk does not open at the top of Home.');
  await phone.locator('#search-open').click();
  if (!(await phone.locator('#top-search').isVisible()))
    problems.push('desk: the phone search button does not open the search.');
  await phone.locator('#top-search').fill('bob');
  await phone.locator('#top-search').press('Enter');
  await phone
    .locator('#menu')
    .click({ timeout: 2000 })
    .catch(() => {
      problems.push('desk: on a phone a search term leaves the search covering the Menu.');
    });
  await phone.close();

  const stalled = await phoneContext.newPage();
  await stalled.route(
    (url) => !url.href.startsWith(base),
    () => new Promise<void>(() => undefined),
  );
  await stalled.goto(base);
  await stalled
    .locator('#updated', { hasText: 'Updating' })
    .waitFor({ state: 'attached', timeout: 2000 })
    .catch(() => {
      problems.push('desk: a stalled live read does not show saved data at once.');
    });
  await stalled
    .locator('[data-view="home"] .offline', { hasText: 'Last saved data' })
    .waitFor({ state: 'attached', timeout: 15_000 })
    .catch(() => {
      problems.push('desk: a stalled live read does not end as failed within 15 s.');
    });
  if ((await stalled.locator('#updated').innerText()) !== '')
    problems.push('desk: a stalled live read is told in the title row as well as in the notice.');
  await stalled
    .waitForFunction(() => document.querySelectorAll('#home-body .skel').length === 0, undefined, { timeout: 10_000 })
    .catch(() => {
      problems.push('desk: a stalled source-chain read leaves skeletons on Home.');
    });
  await phoneContext.close();
};

const keptRead = async (run: Run): Promise<void> => {
  const { base, context, problems } = run;
  const reopened = await context.newPage();
  reopened.on('dialog', (dialog) => void dialog.accept());
  await reopened.route(
    (url) => !url.href.startsWith(base),
    () => new Promise<void>(() => undefined),
  );
  await reopened.goto(base + '#unmatched');
  await reopened
    .locator('[data-view="unmatched"] .offline', { hasText: 'Saved data from' })
    .waitFor({ state: 'attached', timeout: 5000 })
    .catch(() => {
      problems.push('desk: a kept read is not shown at once.');
    });
  if ((await reopened.locator('#strays-open [data-a="approve"]').count()) > 0)
    problems.push('desk: a money action is offered from a kept read.');
  await reopened
    .locator('#sandbox-balance .kpi-v')
    .waitFor({ state: 'attached', timeout: 5000 })
    .catch(() => {
      problems.push('desk: a kept Test mode read is not shown.');
    });
  if ((await reopened.locator('#sandbox-balance .asof').count()) !== 1)
    problems.push('desk: the kept Test mode balance has no saved mark.');
  await reopened.evaluate(() => {
    location.hash = '#payments';
  });
  const [exported] = await Promise.all([reopened.waitForEvent('download'), reopened.locator('#export').click()]);
  if (exported.suggestedFilename() !== 'payments-saved.csv')
    problems.push(`desk: a CSV of saved data is named ${exported.suggestedFilename()}.`);
  await reopened.close();
};

const missingDepositLink = async (run: Run): Promise<void> => {
  const { base, context, problems } = run;
  const dead = await context.newPage();
  await dead.goto(`${base}#unmatched/${'d'.repeat(64)}`);
  await dead.locator('#status', { hasText: 'Updated' }).waitFor({ timeout: 120_000 });
  const age = dead.locator('#strays-open select[data-facet="date"]');
  await age.selectOption('day');
  if ((await age.inputValue()) !== 'day') problems.push('desk: a link to a missing deposit blocks the filters.');
  await dead.locator('details.menu-pop summary:visible').first().click();
  const [strays] = await Promise.all([dead.waitForEvent('download'), dead.locator('#export-strays:visible').click()]);
  if (strays.suggestedFilename() !== 'unmatched.csv')
    problems.push(`desk: a CSV of unmatched deposits is named ${strays.suggestedFilename()}.`);
  await dead.close();
};

const settledDepositLink = async (run: Run): Promise<void> => {
  const { base, context, problems } = run;
  const refunded = snapshot.find((d) => d.chain.settled?.kind === 'refund')?.txHash ?? '';
  const unsettled = snapshot.map((d) =>
    d.txHash === refunded ? { ...d, chain: { ...d.chain, settled: undefined } } : d,
  );
  const linked = await context.newPage();
  await linked.addInitScript(
    ([key, deposits]) => {
      const readAt = Math.floor(Date.now() / 1000) - 600;
      localStorage.setItem(key, JSON.stringify({ readAt, fromLedger: 1, latestLedger: 2, intro: [], deposits }));
    },
    [`desk-read:${config.deployments.treasury.id}`, JSON.stringify(unsettled)] as const,
  );
  const liveRead = Promise.withResolvers<undefined>();
  await linked.route(
    (url) => !url.href.startsWith(base),
    async (route) => {
      await liveRead.promise;
      await route.fallback();
    },
  );
  await linked.goto(`${base}#unmatched/${refunded}`);
  await linked.locator(`#strays-open .row[aria-current][data-tx="${refunded}"]`).waitFor({ timeout: 30_000 });
  liveRead.resolve(undefined);
  await linked.locator('#status', { hasText: 'Updated' }).waitFor({ timeout: 120_000 });
  if ((await linked.locator(`#strays-done:not([hidden]) tr[data-tx="${refunded}"]`).count()) !== 1)
    problems.push('desk: a linked deposit settled since the saved data is not shown.');
  await linked.close();
};

const viewAllPayments = async (run: Run): Promise<void> => {
  const { base, context, problems } = run;
  const scrolled = await context.newPage();
  await scrolled.setViewportSize({ width: 390, height: 844 });
  await scrolled.goto(base);
  await scrolled.locator('#home-body .strip').waitFor({ timeout: 120_000 });
  await scrolled.evaluate(() => {
    window.scrollTo(0, 400);
  });
  await scrolled.locator('#home-body a[data-go="payments"]', { hasText: 'View all' }).click();
  const paymentsTitle = await scrolled.locator('[data-view="payments"] h1').boundingBox();
  if (!paymentsTitle || paymentsTitle.y < 0 || paymentsTitle.y > 200)
    problems.push('desk: after View all the Payments title is not on screen.');
  await scrolled.close();
};

const headerWhileWalletLoads = async (run: Run): Promise<void> => {
  const { base, context, problems } = run;
  const steady = await context.newPage();
  await steady.goto(`${base}#unmatched`);
  const headerAt = async () => {
    const [wallet, send] = await Promise.all(
      ['#connect', '.top .tsend'].map((selector) => steady.locator(selector).boundingBox()),
    );
    return JSON.stringify([wallet?.width, send?.x]);
  };
  await steady.locator('[data-t="done"]').click();
  await steady.locator('.top #connect').waitFor({ timeout: 30_000 });
  const early = await headerAt();
  await steady.locator('.top #wal a', { hasText: 'Install wallet' }).waitFor({ timeout: 30_000 });
  if (early !== (await headerAt()))
    problems.push('desk: the header Send test payment or wallet button moves while Varial is detected.');
  await steady.close();
};

const unknownFragment = async (run: Run): Promise<void> => {
  const { problems, open } = run;
  const skipped = await open('#main');
  if ((await skipped.locator('[data-view]:not([hidden])').count()) !== 1)
    problems.push('desk: an unknown fragment does not show exactly the home view.');
};

const findDeposit = async (run: Run): Promise<void> => {
  const { problems, open } = run;
  const lookup = await open(`deposit.html?tx=${EXAMPLE_TX}`);
  await lookup.getByRole('heading', { name: 'Not found yet' }).waitFor();
  if ((await lookup.locator('main').count()) !== 1)
    problems.push('deposit: the page has more or fewer than one main landmark.');
  if ((await lookup.locator('#tx').inputValue()) !== EXAMPLE_TX)
    problems.push('deposit: the field does not hold the hash from the address.');
  await lookup.locator('#tx').press('Enter');
  await lookup.getByRole('heading', { name: 'Not found yet' }).waitFor();
  if ((await lookup.evaluate(() => document.activeElement?.id)) !== 'tx')
    problems.push('deposit: Find by Enter drops the focus.');
  await lookup.setViewportSize({ width: 390, height: 844 });
  if (await lookup.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    problems.push('deposit: the page scrolls sideways on a phone.');
  await lookup.close();
};

const payPage = async (run: Run): Promise<PayRun> => {
  const { problems, open } = run;
  const pay = await open(payPath);
  await pay.locator('.nets [data-net]').first().waitFor();
  const pageTitle = await pay.title();
  if (pageTitle !== 'Pay Northwind Supply') problems.push('pay: the title is "' + pageTitle + '".');
  if ((await pay.locator('main').count()) !== 1)
    problems.push('pay: the page has more or fewer than one main landmark.');
  if ((await pay.locator('.big').innerText()).replace(/\s+/g, ' ') !== '2.00USDC')
    problems.push('pay: the link amount is not shown as 2.00 USDC.');
  if (!/^0x[0-9a-fA-F]{40}$/.exec(await pay.locator('.kvl .fv.a').first().innerText()))
    problems.push('pay: Ethereum Sepolia shows no deposit address.');
  if (!(await pay.locator('.qr svg').isVisible())) problems.push('pay: the QR code is not shown on a desktop.');
  if (!(await pay.locator('.live', { hasText: 'Waiting for payment' }).isVisible()))
    problems.push('pay: the page does not say it is waiting for payment.');
  if ((await pay.locator('.lfoot a[href="./"]').count()) !== 1)
    problems.push('pay: the footer has no way back to the demo desk.');
  const lines = await pay
    .locator('.kvl .fv.a span')
    .evaluateAll((spans) =>
      Object.values(Object.groupBy(spans, (s) => String(Math.round(s.getBoundingClientRect().top)))).map(
        (line) => line?.length ?? 0,
      ),
    );
  if (lines.length !== 2 || Math.max(...lines) - Math.min(...lines) > 1)
    problems.push(`pay: the address does not break into two even lines (${lines.join(', ')}).`);
  await pay.locator('[data-net="base-sepolia"]').click();
  if (!/^0x[0-9a-fA-F]{40}$/.exec(await pay.locator('.kvl .fv.a').first().innerText()))
    problems.push('pay: Base Sepolia shows no deposit address.');
  if (await pay.locator('[role=tab][data-method=scan]').isDisabled())
    problems.push('pay: Base does not offer Scan or copy.');
  await pay.locator('.more summary').click();
  const edges = await pay
    .locator('.more .cp')
    .evaluateAll((buttons) => buttons.map((b) => Math.round(b.getBoundingClientRect().right)));
  if (edges.length < 2 || new Set(edges).size !== 1)
    problems.push(`pay: the Details copy buttons are not in one column (${edges.join(', ')}).`);
  await pay.locator('[data-net="stellar"]').click();
  await pay.locator('[role=tab][data-method=scan]').click();
  const w = (await pay.locator('.kvl .fv.a').first().innerText()).trim();
  if (!w.startsWith('W') || w.length < 50) problems.push('pay: Stellar shows no W address.');
  await pay.locator('[data-method=wallet]').first().click();
  await pay.locator('button.pay').click();
  if (
    !(await pay
      .locator('.res.info', { hasText: 'No wallet found.' })
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false,
      )) ||
    (await pay.locator('button.pay').count()) > 0 ||
    !(await pay.locator('a', { hasText: 'Install Varial' }).first().isVisible())
  )
    problems.push('pay: Stellar without Varial does not show the no-wallet state with an Install Varial link.');
  await pay.locator('[data-net="ethereum-sepolia"]').click();
  await pay.locator('[data-method=wallet]').first().click();
  await pay.locator('button.pay').click();
  if (
    !(await pay
      .locator('.res.info', { hasText: 'No wallet found.' })
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false,
      ))
  )
    problems.push('pay: Connect wallet with no wallet says nothing.');
  await pay.locator('.res.info a[data-method=scan]').click();
  const copy = pay.locator('button[data-copy]').first();
  const copyWidth = (await copy.boundingBox())?.width;
  await copy.click();
  if (
    !(await pay
      .locator('[data-copy] span', { hasText: 'Copied' })
      .first()
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false,
      ))
  )
    problems.push('pay: Copy does not say Copied.');
  if (copyWidth === undefined || Math.abs(copyWidth - ((await copy.boundingBox())?.width ?? 0)) > 0.5)
    problems.push('pay: the Copy button changes width when it says Copied.');
  return Object.assign(run, { pay });
};

const refusedPayLinks = async (run: Run): Promise<void> => {
  const { problems, open } = run;
  for (const bad of [
    'pay.html?id=7',
    'pay.html?id=7&amount=0.5',
    'pay.html?id=999&amount=1',
    'pay.html?id=7&amount=abc',
  ]) {
    const refused = await open(bad);
    await refused.locator('.co.inv').waitFor();
    if (
      !(await refused.locator('#app').getByText('This payment link does not work').isVisible()) ||
      (await refused.locator('[data-net], .big').count())
    )
      problems.push('pay: the link ' + bad + ' shows more than the one message.');
    if (!(await refused.locator('.stat .muted').innerText()).endsWith('Ask Northwind Supply for a new one.'))
      problems.push('pay: the link ' + bad + ' does not say who to ask.');
    const side = await refused.locator('.co .left').boundingBox();
    const card = await refused.locator('.co .right').boundingBox();
    if (!side || !card || card.x < side.x + side.width)
      problems.push('pay: the link ' + bad + ' is not in two parts on a wide screen.');
  }
};

const otherPages = async (run: PayRun): Promise<void> => {
  const { base, context, problems, open, pay } = run;
  const missing = await open('404.html');
  if (
    !(await missing.locator('.co.inv .bn', { hasText: 'Northwind Supply' }).isVisible()) ||
    !(await missing.getByRole('link', { name: 'Go to the desk' }).isVisible())
  )
    problems.push('404: the page lacks the brand or the way to the desk.');
  const bare = await open('pay.html');
  await bare.locator('.co.inv').waitFor();
  if (
    !(await bare.locator('#app').getByText('Demo business checkout').isVisible()) ||
    !(await bare.getByRole('link', { name: 'Back to the desk' }).isVisible())
  )
    problems.push('pay: the bare pay page is not the demo checkout with a link to the desk.');
  const [fresh] = await Promise.all([
    context.waitForEvent('page'),
    pay.evaluate((u) => window.open(u, '_blank', 'noopener'), base + 'pay.html?id=7'),
  ]);
  await fresh.locator('.co.inv').waitFor();
  if ((await fresh.locator('[data-back]').count()) > 0)
    problems.push('pay: a link opened in a fresh tab offers Go back with no page to go back to.');
  await fresh.close();
};

const phonePayPage = async (run: PayRun): Promise<PhoneRun> => {
  const { problems, pay } = run;
  await pay.setViewportSize({ width: 390, height: 844 });
  await pay.reload();
  await pay.locator('.netd summary').waitFor();
  if (await pay.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    problems.push('pay: the page scrolls sideways at 390 px wide.');
  const [big, kvl] = await Promise.all(['.big', '.kvl'].map((s) => pay.locator(s).first().boundingBox()));
  if (!big || !kvl || !(big.y < kvl.y)) problems.push('pay: at 390 x 844 the amount does not come first.');
  if (await pay.locator('#app').getByText('Open in wallet').count())
    problems.push('pay: the extra Open in wallet button is back.');
  await pay.locator('.netd summary').click();
  await pay.locator('[data-net="stellar"]').click();
  await pay.locator('[role=tab][data-method=scan]').click();
  const unbroken = await pay
    .locator('.kvl .fv.a')
    .first()
    .evaluate((el) => {
      const rects = [...el.getClientRects()].map((r) => ({ right: r.right, width: r.width }));
      return {
        text: el.textContent,
        children: el.children.length,
        overflow: el.scrollWidth > el.clientWidth,
        wrapped: rects.length > 1 || el.getBoundingClientRect().height > 30,
        right: Math.max(...rects.map((r) => r.right)),
      };
    });
  if (!unbroken.text.startsWith('W') || unbroken.overflow || unbroken.right > 390 || !unbroken.wrapped)
    problems.push('pay: the Stellar address is not one string wrapping inside 390 px.');
  await pay.locator('.kvl .fv.a').first().click({ clickCount: 3 });
  const selected = await pay.evaluate(() => String(getSelection()));
  if (selected !== (await pay.locator('.kvl .fv.a').first().innerText()) || selected.includes('\n'))
    problems.push('pay: a triple click on the Stellar address does not select just the address.');
  return Object.assign(run, { kvl });
};

const paySessions = async (run: PhoneRun): Promise<void> => {
  const { problems, pay, kvl } = run;
  const seat = (at: number, extra = {}) =>
    pay.evaluate(
      ([age, more]) => {
        const key = Object.keys(localStorage).find((n) => n.startsWith('inflowtrace-pay:'));
        if (key === undefined) return false;
        localStorage.setItem(
          key,
          JSON.stringify({
            ledger: 1,
            openedAt: Date.now(),
            held: '0',
            base: '0',
            network: 'ethereum-sepolia',
            sent: { tx: '0xabc123', network: 'ethereum-sepolia', units: '20000000', at: Date.now() - age, ...more },
          }),
        );
        return true;
      },
      [at, extra] as const,
    );
  const chain: Chain = { receipt: 'none', count: 5, asked: 0, lastAt: 0 };
  await pay.route('**/*', chainRoute(chain));
  const within = async (condition: () => boolean | Promise<boolean>, ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    while (!(await condition())) {
      if (Date.now() >= end) return false;
      await pay.waitForTimeout(100);
    }
    return true;
  };
  const settle = async (shown?: () => Promise<boolean>): Promise<{ asked: boolean; shown: boolean }> => {
    chain.asked = 0;
    await pay.reload();
    await pay.waitForFunction(() => document.querySelector('.stat, .nets') !== null);
    const asked = await within(() => chain.asked > 0 && Date.now() - chain.lastAt > 700, 20_000);
    return { asked, shown: shown ? await within(shown, 5000) : true };
  };
  const stillSent = async (): Promise<boolean> =>
    (await pay.locator('#app').getByText('Do not pay again').isVisible()) &&
    (await pay.locator('.nets [data-net]').count()) === 0;
  let lostText = '';
  const lostShown = async (): Promise<boolean> =>
    (await pay.locator('#app').getByText(lostText).isVisible()) && (await pay.locator('.netd summary').isVisible());
  const unfoundShown = async (): Promise<boolean> =>
    (await pay.locator('#app').getByText('We cannot find this payment').first().isVisible()) &&
    (await pay.locator('#app').getByText('Check your wallet before paying again.').isVisible()) &&
    (await pay.locator('.nets [data-net]').count()) === 0;
  const min = 60_000;
  const cases: [string, 'none' | 'success' | 'failed' | 'down', number, number, object, 'sent' | 'unfound' | 'lost'][] =
    [
      ['a slow burn with no receipt', 'none', 5, 11 * min, {}, 'sent'],
      ['a burn with no receipt and a failed RPC read', 'down', 5, 11 * min, {}, 'sent'],
      ['a burn that mined as failed', 'failed', 5, 1000, {}, 'lost'],
      ['a burn whose nonce moved on, read for the first time', 'none', 6, 1000, {}, 'sent'],
      [
        'a burn whose nonce moved on, read again a minute later',
        'none',
        6,
        5 * min,
        { suspectAt: Date.now() - 61_000 },
        'unfound',
      ],
      [
        'a burn that was unfound and then mined',
        'success',
        6,
        5 * min,
        { suspectAt: Date.now() - 61_000, unfoundAt: Date.now() - 30_000 },
        'sent',
      ],
      [
        'a burn that stayed unfound for ten minutes',
        'none',
        6,
        30 * min,
        { suspectAt: Date.now() - 12 * min, unfoundAt: Date.now() - 11 * min, from: '0x' + '2'.repeat(40), nonce: 5 },
        'lost',
      ],
    ];
  if (!(await seat(0))) problems.push('pay: no stored session to seed.');
  for (const [name, receipt, count, age, extra, expected] of cases) {
    chain.receipt = receipt;
    chain.count = count;
    await seat(age, extra);
    lostText = receipt === 'failed' ? 'No USDC left your wallet.' : 'We could not find your payment.';
    const result = await settle(expected === 'lost' ? lostShown : expected === 'unfound' ? unfoundShown : stillSent);
    if (!result.asked) problems.push('pay: ' + name + ' never asked the chain.');
    if (!result.shown) problems.push('pay: ' + name + ' does not end as ' + expected + '.');
  }
  chain.receipt = 'none';
  chain.count = 5;
  await seat(11 * 60_000);
  await settle();
  if (!(await within(() => pay.locator('#app').getByText('Expected by').isVisible(), 5000)))
    problems.push('pay: a slow burn does not say when to expect it.');
  chain.receipt = 'success';
  await settle();
  if (
    !(await within(
      () =>
        pay.evaluate(() =>
          Object.keys(localStorage).some(
            (key) =>
              key.startsWith('inflowtrace-pay:') && (localStorage.getItem(key) ?? '').includes('"confirmed":true'),
          ),
        ),
      10_000,
    ))
  )
    problems.push('pay: a burn with a successful receipt is not marked confirmed.');
  chain.receipt = 'failed';
  chain.count = 9;
  const kept = async (): Promise<boolean> =>
    (await pay.locator('.nets [data-net]').count()) === 0 &&
    (await pay.locator('.stat').count()) > 0 &&
    /Do not pay again|Payment complete|Payment received/.test(await pay.locator('.stat').innerText());
  if (!(await settle(kept)).shown) problems.push('pay: a burn once seen to succeed is cleared by a later failed read.');
  chain.receipt = 'down';
  await seat(0);
  await pay.evaluate(() => {
    const key = Object.keys(localStorage).find((n) => n.startsWith('inflowtrace-pay:'));
    if (key === undefined) return;
    const record = JSON.parse(localStorage.getItem(key) ?? '{}') as { sent?: { at?: number } };
    delete record.sent?.at;
    localStorage.setItem(key, JSON.stringify(record));
  });
  await pay.reload();
  if (
    !(await pay
      .locator('#app')
      .getByText('Do not pay again')
      .waitFor({ timeout: 15_000 })
      .then(
        () => true,
        () => false,
      ))
  )
    problems.push('pay: a saved send from an earlier build with no send time is dropped.');
  if (await pay.locator('.qr').isVisible()) problems.push('pay: the QR is open on a phone.');
  if (!kvl || kvl.y > 844) problems.push('pay: the address is below the fold at 390 x 844.');

  await pay.close();
};

const accessibility = async (run: TestRun): Promise<void> => {
  const { base, context, problems, listen, openDeposits } = run;
  const audit = await context.newPage();
  listen(audit, () => audit.url().slice(base.length));
  await openDeposits(audit);
  const money = { held: 0n, events: [] as object[] };
  await audit.route('**/*', moneyRoute(run, money));
  const credit = creditEvent(run);
  const found = new Set<string>();
  const unsure = new Set<string>();
  const checkAccess = async (where: string, page = audit): Promise<void> => {
    await page.addScriptTag({ content: axe.source });
    const { violations, incomplete } = await page.evaluate(async () => {
      const result = await (window as unknown as { axe: typeof axe }).axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      });
      const lines = (found: typeof result.violations): string[] =>
        found.flatMap((v) => v.nodes.map((n) => `${v.id} at ${n.target.join(' ')}: ${n.failureSummary ?? ''}`));
      return { violations: lines(result.violations), incomplete: lines(result.incomplete) };
    });
    for (const violation of violations) {
      if (!found.has(violation)) problems.push(`a11y ${where}: ${violation.replace(/\s+/g, ' ')}`);
      found.add(violation);
    }
    for (const doubt of incomplete) {
      if (!unsure.has(doubt)) console.log(`a11y incomplete ${where}: ${doubt.replace(/\s+/g, ' ')}`);
      unsure.add(doubt);
    }
  };
  const checkPayStates = async (where: string): Promise<void> => {
    const stored = (): boolean => Object.keys(localStorage).some((n) => n.startsWith('inflowtrace-pay:'));
    const sent = { tx: '0xabc123', network: 'ethereum-sepolia', units: '20000000' };
    const states: [string, string, bigint, object[], object?][] = [
      ['sent', 'Payment sent', 0n, [], { sent: { ...sent, at: Date.now() } }],
      ['underpaid', '1.00 of 2.00 USDC arrived', 1_000_000n, []],
      ['paid', 'Payment complete', 0n, [credit]],
    ];
    for (const [name, title, held, events, extra] of states) {
      Object.assign(money, { held: 0n, events: [] });
      // An open pay page writes its session back, so the record is planted from the desk.
      await audit.goto(base);
      await audit.evaluate(() => {
        for (const key of Object.keys(localStorage))
          if (key.startsWith('inflowtrace-pay:')) localStorage.removeItem(key);
      });
      await audit.goto(base + payPath);
      await audit.waitForFunction(stored);
      await audit.goto(base);
      await audit.evaluate(
        (record) => {
          const key = Object.keys(localStorage).find((n) => n.startsWith('inflowtrace-pay:'));
          if (key !== undefined) localStorage.setItem(key, record);
        },
        JSON.stringify({
          ledger: LEDGER - 10,
          openedAt: Date.now(),
          held: '0',
          base: '0',
          network: 'ethereum-sepolia',
          ...extra,
        }),
      );
      Object.assign(money, { held, events });
      await audit.goto(base + payPath);
      await audit
        .locator('.stat h2', { hasText: title })
        .waitFor({ timeout: 30_000 })
        .catch(() => {
          problems.push(`a11y ${where}: the pay page never shows the ${name} state.`);
        });
      await checkAccess(`pay ${name} ${where}`);
    }
    Object.assign(money, { held: 0n, events: [] });
  };
  const offline = await context.newPage();
  await offline.route(
    (url) => !url.href.startsWith(base),
    (route) => route.abort(),
  );
  const audited = [
    '#home',
    '#unmatched',
    '#payments',
    '#customers',
    '#sandbox',
    '#treasury',
    '#memos',
    'deposit.html',
    `deposit.html?tx=${EXAMPLE_TX}`,
    'pay.html?id=43&amount=2',
    'pay.html?id=999&amount=1',
    '404.html',
  ];
  for (const colorScheme of ['light', 'dark'] as const) {
    for (const width of [1280, 390]) {
      await audit.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await audit.setViewportSize({ width, height: 844 });
      await offline.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await offline.setViewportSize({ width, height: 844 });
      await offline.goto(`${base}#customers`);
      await offline.reload();
      await offline.locator('[data-view="customers"] .asof').waitFor({ timeout: 120_000 });
      await checkAccess(`#customers read failed ${colorScheme} ${String(width)}`, offline);
      for (const path of audited) {
        const where = `${path} ${colorScheme} ${String(width)}`;
        await audit.goto(base + path);
        await audit.reload();
        if (path.startsWith('#')) {
          await audit.locator(`[data-view="${path.slice(1)}"] h1`).waitFor();
          await audit.locator('#status', { hasText: 'Updated' }).waitFor({ state: 'attached', timeout: 120_000 });
        }
        if (path === '#sandbox') await audit.locator('#sandbox-desk .det').first().waitFor({ state: 'attached' });
        if (path === 'deposit.html') await audit.locator('form.find').first().waitFor();
        if (path.startsWith('deposit.html?')) await audit.getByRole('heading', { name: 'Not found yet' }).waitFor();
        if (path.startsWith('pay.html?id=43'))
          await audit.locator('#main [data-net]').first().waitFor({ state: 'attached' });
        if (path.startsWith('pay.html?id=999') || path === '404.html') await audit.locator('.co.inv').waitFor();
        await checkAccess(where);
        if (path === '#memos') {
          await audit.locator('#memo-body [data-memo-row]').nth(1).click();
          await audit.locator('[data-memo-check]').click();
          await audit.locator('#memo-body h3', { hasText: 'Do not refund yet' }).waitFor({ timeout: 30_000 });
          await checkAccess(`${where} refund check`);
        }
        if (path === '#unmatched') {
          await audit.locator('[data-t="done"]').click();
          await checkAccess(`${where} resolved`);
        }
        if (path === '#payments' || path === '#customers') {
          await audit.locator(`${path}-body .xb`).first().click();
          await checkAccess(`${where} open row`);
        }
        if (path === '#home' && width === 390) {
          await audit.locator('#menu').click();
          await checkAccess(`${where} menu`);
          await audit.keyboard.press('Escape');
        }
        if (path.startsWith('pay.html?id=43')) {
          const networks = audit.locator('.netd summary');
          if (await networks.isVisible()) await networks.click();
          await audit.locator('[data-net="stellar"]').click();
          await checkAccess(`${where} Stellar`);
          await audit.locator('[data-method=wallet]').first().click();
          await audit.locator('button.pay').waitFor();
          await checkAccess(`${where} wallet tab`);
        }
      }
      await checkPayStates(`${colorScheme} ${String(width)}`);
    }
  }
};

const journeys = async (run: Run): Promise<void> => {
  await deskHome(run);
  await reviewButtons(run);
  await unmatchedDeposits(run);
  await missingMemos(run);
  await narrowDesk(run);
  await viewsOpenAtTop(run);
  await phoneDesk(run);
  await phoneMenu(run);
  await sendTestPayment(run);
  await attackPanel(run);
  await refusedTestPayment(run);
  const testing = Object.assign(run, testModeReplies());
  await staleTestMode(testing);
  await openTestModeFromHome(testing);
  await testModeAndUnmatched(testing);
  await testModePage(run);
  await phonePayments(run);
  await treasuryAndCustomers(run);
  await paymentsSearch(run);
  await walletButton(run);
  await unmatchedCard(run);
  await firstVisit(run);
  await savedData(run);
  await phoneVisits(run);
  await keptRead(run);
  await missingDepositLink(run);
  await settledDepositLink(run);
  await viewAllPayments(run);
  await headerWhileWalletLoads(run);
  await unknownFragment(run);
  await findDeposit(run);
  const paying = await payPage(run);
  await refusedPayLinks(run);
  await otherPages(paying);
  const phone = await phonePayPage(paying);
  await paySessions(phone);
  await accessibility(testing);
  await behaviours(testing);
};

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
const base = server.resolvedUrls?.local[0];
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const problems: string[] = [];
try {
  if (!base) throw new Error('The preview server gave no address.');
  await journeys(await start(base, browser, problems));
} catch (error) {
  problems.push(error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
  await server.close();
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else console.log('All pages loaded with no console error.');
