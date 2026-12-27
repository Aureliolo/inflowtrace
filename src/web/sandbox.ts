import type { Treasury } from '../recovery/types.ts';
import { Networks, rpc } from '@stellar/stellar-sdk';
import sandboxApprover from '../../data/sandbox-approver.json' with { type: 'json' };
import snapshotJson from '../../data/desk-snapshot.json?raw';
import { parseDeposits } from '../recovery/load.ts';
import { moneyText } from '../recovery/format.ts';
import type { StrayItem } from '../desk/html.ts';
import { readBalance } from '../scan/balance.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { LAPSED_HTML, SENT_HOLD_SECONDS, outcomeHtml, releaseSent, type Outcome, type StrayAction } from './actions.ts';
import { holdsVote, limitOf, withApproval } from './approvals.ts';
import { REFUND_LEG_ENDPOINT, SETTLE_ENDPOINT, WEBHOOKS_ENDPOINT, type WebConfig } from './config.ts';
import { keepDesk, savedDesk, type DeskView } from './desk-model.ts';
import { asOfHtml, dayOf } from './payments.ts';
import type { Circle, IrisLookup } from './iris.ts';
import {
  arrivedHtml,
  emptyHtml,
  balanceBreakdown,
  balanceHtml,
  creditedHtml,
  historyHtml,
  legMemory,
  legNote,
  isLate,
  isOpenCard,
  legWaiting,
  loadFacts,
  loadMine,
  saveFacts,
  saveMine,
  matchPending,
  openSandboxStrays,
  sandboxConfig,
  pinAfterSettle,
  pendingHtml,
  readAndTrack,
  refundWatcher,
  noteRefund,
  sandboxOutcome,
  testCards,
  testView,
  exampleOf,
  heldAfterRefunds,
  loadPending,
  savePending,
  settledItems,
  trackSettledRefunds,
  transferClock,
  waitingLine,
  RESOLVED_MORE,
  RESOLVED_SHOWN,
  YOURS,
  waitingRowHtml,
  type Approval,
  type PendingPayment,
  type Pins,
} from './sandbox-model.ts';
import { mountDecisionCard } from './decision-card-mount.ts';
import { holdsCode } from './deposit-model.ts';
import { noDataHtml, offlineHtml, staleNotice } from './desk-model.ts';
import { trySettlement } from './simulate.ts';
import { attackPanelHtml, mountAttacks } from './try-attack.ts';
import { retrying, wait } from './retry.ts';
import { browserGet, byId, redraw, rowsSkeletonHtml, rpcFetch } from './shared.ts';
import { requestSettlement } from './settle.ts';
import { deliveriesHtml, readDeliveries } from './webhooks.ts';
import { mountTestPayment } from './test-payment-mount.ts';
import { icon } from './icons.ts';
import { depositHash } from './stray-rows.ts';
import type { Example } from './home.ts';

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const REREAD_ONCE_MS = 15_000;
const SECOND_TAP_MS = 500;

const RECORDED_RUN = '4b36c1a9f19d1046fe8e017b2019041f8641288935f12cecddb1b4fd66f4558b';

function recordedRunHtml({ treasury }: WebConfig): string {
  const run = parseDeposits(snapshotJson).find((deposit) => deposit.txHash === RECORDED_RUN);
  const settled = run?.chain?.settled;
  if (!run?.hookCustomerId || !settled?.customerId || settled.at === undefined) return '';
  const amount = `${moneyText(run.amount, treasury.minAmount)} USDC`;
  const text = `${amount} for unknown ID ${String(run.hookCustomerId)}, credited to customer ${settled.customerId} on ${dayOf(settled.at)}`;
  return `<p class="hint">Recorded run: <a href="${depositHash(run.txHash)}">${text}</a> (main treasury).</p>`;
}

function spokenOutcome(action: StrayAction, outcome: Outcome): string {
  if (outcome.ok) return `Approved. The ${action.kind === 'refund' ? 'refund is sent' : 'payment is credited'}.`;
  if (outcome.kind === 'recorded') return 'First approval recorded. Press again as the second approver.';
  // A link in a hidden region would still take keyboard focus.
  return outcomeHtml(outcome).replace(/ <a [\s\S]*<\/a>|<\/?span[^>]*>/g, '');
}

function mountPage(app: HTMLElement, config: WebConfig): void {
  app.innerHTML =
    `<section class="panel" id="sandbox-balance" aria-label="Test mode balance">` +
    `<div class="kpi-h">Test mode balance</div><div class="skel" style="width:20%;height:28px;margin-top:6px"></div>` +
    `</section><div class="card" id="sandbox-desk"><div id="sandbox-top">${rowsSkeletonHtml()}</div>` +
    `<div id="sandbox-card" hidden></div><div id="sandbox-rest"></div>` +
    `<div class="sr" role="status" id="sandbox-said"></div></div>${attackPanelHtml()}`;
  mountAttacks(byId('try-attack'), config);
}

function drawBalance(balance: string, readAt: number | undefined, fromSaved: boolean, failed: boolean): void {
  byId('sandbox-balance').hidden = false;
  byId('sandbox-balance').innerHTML =
    `${balance}<div class="kpi-c${fromSaved || failed ? '' : ' off'}">` +
    `${asOfHtml(readAt)}${failed ? '' : ' Updating.'}</div>`;
}

function showNoData(config: WebConfig, top: HTMLElement, cardHost: HTMLElement, rest: HTMLElement): void {
  const html = noDataHtml(navigator.onLine) + recordedRunHtml(config);
  if (top.dataset['html'] === html) return;
  byId('sandbox-balance').hidden = true;
  byId('sandbox-balance').replaceChildren();
  cardHost.hidden = true;
  rest.innerHTML = '';
  top.innerHTML = top.dataset['html'] = html;
}

interface Unanswered {
  unheard: Map<string, { action: StrayAction; signer: string }>;
  sentAt: Map<string, number>;
  pinned: Pins;
  results: Map<string, string>;
}

function releaseAnswered(items: DeskView['items'], readFrom: number, held: Unanswered): void {
  const { unheard, sentAt, pinned, results } = held;
  for (const [tx, { action, signer }] of unheard) {
    const item = items.find((i) => i.deposit.txHash === tx);
    if (!item || !(item.deposit.chain?.settled || holdsVote(item.deposit, action, signer))) continue;
    for (const map of [unheard, sentAt, pinned, results]) map.delete(tx);
  }
  for (const tx of releaseSent(sentAt, readFrom))
    if (pinned.get(tx) === 'sent') {
      pinned.delete(tx);
      results.set(tx, LAPSED_HTML);
    }
}

function askSettlement(treasury: string, deposit: string, action: StrayAction, postQuantum: boolean) {
  return requestSettlement((url, init) => fetch(url, init), SETTLE_ENDPOINT, {
    treasury,
    deposit,
    action: action.kind,
    ...(action.kind === 'credit' && { customerId: String(action.customerId) }),
    ...(postQuantum && { postQuantum }),
  });
}

interface SandboxOptions {
  lookup?: IrisLookup | undefined;
  circle?: Circle;
  sent?: () => void;
  onMine?: (payment: PendingPayment, arrived: boolean) => void;
  recovered?: () => void;
  onExample?: (example: Example, open?: () => void) => void;
}

export function mountSandbox(
  app: HTMLElement,
  config: WebConfig,
  {
    lookup,
    circle,
    sent = () => undefined,
    onMine = () => undefined,
    recovered = () => undefined,
    onExample = () => undefined,
  }: SandboxOptions = {},
): ((auto?: boolean) => Promise<void>) | undefined {
  if (!config.deployments.sandbox) return undefined;
  mountPage(app, config);
  const desk = byId('sandbox-desk');
  let clocking: ReturnType<typeof setInterval> | undefined;
  const pinned: Pins = new Map();
  const sentAt = new Map<string, number>();
  const signedAt = new Map<string, number>();
  let pending: PendingPayment[] = loadPending(sessionStorage, nowSeconds(), config.deployments.sandbox.customerIds);
  for (const payment of pending) onMine(payment, false);
  let landed: ReturnType<typeof matchPending> = [];
  let items: DeskView['items'] = [];
  let cards: StrayItem[] | undefined;
  let credited = '';
  let balance = '';
  let counted: { items: DeskView['items']; held: bigint | undefined; ledger: number } = {
    items: [],
    held: undefined,
    ledger: 0,
  };
  let deliveries = '';
  let acting = false;
  let shown: WebConfig = config;
  let treasury: Treasury | undefined;
  let saved: DeskView | undefined;
  let readAt: number | undefined;
  let failed = false;
  let noFunds = false;
  let circleSilent = false;
  let openTx: string | undefined;
  let current: StrayItem | undefined;
  let opened: string | undefined;
  let done: StrayItem[] = [];
  let shownResolved = RESOLVED_SHOWN;
  const mine = loadMine(sessionStorage);
  const facts = loadFacts(sessionStorage);
  const { approved, paidTxs, voteTxs } = facts;
  const unansweredOnce = new Set<string>();
  let shownNextAt = 0;
  const chosen = (): boolean => openTx !== undefined && openTx === opened;
  const settledElsewhere = (card: StrayItem | undefined): boolean =>
    card?.deposit.chain?.settled !== undefined && !approved.has(card.deposit.txHash);
  const keeps = (card: StrayItem | undefined): boolean =>
    chosen() || settledElsewhere(card) || mine.has(card?.deposit.txHash ?? '');
  const results = new Map<string, string>();
  const expanded = new Set<string>();
  const top = byId('sandbox-top');
  const cardHost = byId('sandbox-card');
  const rest = byId('sandbox-rest');

  const known = config.deployments.sandbox.customerIds ?? [];
  const unheard = new Map<string, { action: StrayAction; signer: string }>();

  function tickPending(): void {
    const now = nowSeconds();
    for (const payment of pending) {
      const clock = top.querySelector(`[data-pending="${payment.txHash}"] [data-clock]`);
      if (clock) clock.textContent = transferClock(payment, now);
    }
  }

  function render(): void {
    if (!cards || !treasury) return;
    const table = treasury;
    const now = nowSeconds();
    const missing = circleSilent
      ? offlineHtml('Circle has not answered, so the sending transactions are missing.')
      : '';
    const trouble = failed ? staleNotice(readAt) : missing;
    const note = trouble && `<div class="res warn offline" role="status">${trouble}</div>`;
    if (balance !== '') drawBalance(balance, readAt, saved !== undefined, failed);
    const view = testCards(cards, pinned, openTx, limitOf(shown.deployments));
    const folded = !keeps(view.current) && pending.some((p) => !isLate(p, now));
    current = folded ? undefined : view.current;
    const waiting = folded && view.current ? [view.current, ...view.waiting] : view.waiting;
    openTx = current?.deposit.txHash;
    done = view.done;
    const arrival = arrivedHtml(landed, items, table, shown.customers, pinned, openTx);
    const said = byId('sandbox-said');
    if (said.dataset['html'] !== arrival.said) said.innerHTML = said.dataset['html'] = arrival.said;
    const html =
      note +
      arrival.html +
      pending.map((p) => pendingHtml(p, now, shown.customers)).join('') +
      (openTx !== undefined && mine.has(openTx)
        ? `<div class="res info">${icon('user')}<span>${YOURS}</span></div>`
        : '');
    const focused = (document.activeElement as HTMLElement | null)?.dataset['pending'];
    // A status line inserted again is read out again, so the running clocks do not count as a change.
    const shape = html.replace(/(<span data-clock>)[^<]*/g, '$1');
    const rebuilt = top.dataset['html'] !== shape;
    if (rebuilt) {
      top.innerHTML = html;
      top.dataset['html'] = shape;
    } else tickPending();
    clearInterval(clocking);
    if (pending.length > 0) clocking = setInterval(tickPending, 1000);
    cardHost.hidden = !current;
    for (const [tx, approval] of approved) if (legs.get(tx)?.answer?.kind === 'received') approval.doneAt ??= now;
    saveFacts(sessionStorage, facts);
    let below = '';
    if (current) {
      const tx = current.deposit.txHash;
      const approval = approved.get(tx);
      const leg = legs.get(tx);
      const elsewhere = settledElsewhere(current);
      const finished =
        approval !== undefined &&
        (approval.doneAt !== undefined ||
          (approval.choice.kind === 'refund' && leg !== undefined && !legWaiting(leg, now)));
      const offer = view.waiting.length > 0 && (elsewhere || finished);
      cardHost.dataset['over'] = String(!acting && (finished || (elsewhere && !(leg && legWaiting(leg, now)))));
      card.show({
        ...testView(current, {
          config: shown,
          treasury: table,
          issued: known,
          items,
          saved: saved !== undefined || failed,
          noFunds,
          unanswered: pinned.get(tx) === 'sent',
          approval,
          leg,
          elsewhere: elsewhere ? (unansweredOnce.has(tx) ? 'Settled' : 'Already settled') : undefined,
          now,
          paidTx: paidTxs.get(tx),
          voteTx: voteTxs.get(tx),
        }),
        ...(offer && { next: true as const }),
      });
      const result = results.get(tx);
      below = (result === undefined ? '' : `<div class="res">${result}</div>`) + legNote(current, leg, now);
    }
    redraw(
      rest,
      below +
        (folded ? waitingLine(waiting.length) : '') +
        waiting.map((item) => waitingRowHtml(item, table, acting, mine.has(item.deposit.txHash))).join('') +
        (current || pending.length > 0 ? '' : emptyHtml() + recordedRunHtml(config)) +
        historyHtml(done, {
          treasury: table,
          customers: shown.customers,
          approved,
          legs,
          expanded,
          now,
          shown: shownResolved,
        }) +
        credited +
        deliveries,
    );
    if (rebuilt && focused !== undefined) {
      if (pending.some((p) => p.txHash === focused)) focusPending(focused);
      else if (current) card.focusAmount();
      else focusPending(pending[0]?.txHash ?? '');
    }
    updateSend();
    tellExample(table);
  }

  function tellExample(table: Treasury): void {
    if (failed) onExample({ state: 'failed' });
    if (failed || saved) return;
    const example = exampleOf(cards ?? [], {
      pinned,
      approved,
      config: shown,
      treasury: table,
      issued: known,
      items,
      legs,
      now: nowSeconds(),
    });
    onExample(example, () => {
      if (example.state !== 'waiting') return;
      openTx = opened = example.tx;
      render();
      card.focusAmount();
    });
  }

  function focusPending(tx: string): void {
    top.querySelector<HTMLElement>(`[data-pending="${tx}"]`)?.focus({ preventScroll: true });
  }

  function showNext(): void {
    const waiting = testCards(cards ?? [], pinned, openTx, limitOf(shown.deployments)).waiting.map(
      (c) => c.deposit.txHash,
    );
    openTx = opened = [...mine].reverse().find((tx) => waiting.includes(tx)) ?? waiting[0];
    render();
  }

  const readHooks = (): void => {
    void readDeliveries(browserGet, WEBHOOKS_ENDPOINT).then((hooks) => {
      if (!hooks) return;
      deliveries = deliveriesHtml(hooks);
      render();
    });
  };

  function showBalance(): void {
    const held = heldAfterRefunds(counted.held, counted.items, approved);
    const now = settledItems(counted.items, approved);
    credited = creditedHtml(now, held, shown.customers);
    if (held !== undefined) balance = balanceHtml(held, balanceBreakdown(held, now));
  }

  async function showSaved(): Promise<void> {
    const sandbox = sandboxConfig(config);
    const kept = sandbox && (await savedDesk(localStorage, sandbox));
    if (!sandbox || !kept) return;
    shown = sandbox;
    saved = kept.view;
    readAt = kept.view.savedAt;
    treasury = kept.view.treasury;
    cards = readAndTrack([], kept.view.items, pinned, signedAt, legs, () => undefined, nowSeconds());
    items = kept.view.items;
    counted = { items: kept.view.items, held: kept.held, ledger: 0 };
    showBalance();
    render();
    // A card picked from the saved copy by itself must not count as one the visitor watched.
    openTx = opened;
  }

  let reread = false;
  let settledSinceRead = false;
  const readOnceMore = (behind: boolean): void => {
    if (behind && !reread) setTimeout(() => void refresh(), REREAD_ONCE_MS);
    reread = behind;
  };

  async function readLive(): Promise<boolean> {
    let changed = false;
    try {
      const readFrom = nowSeconds();
      circle?.renew();
      const read = await openSandboxStrays(rpcFetch, config, lookup && { lookup });
      // A node that is behind answers with an older ledger than one already shown.
      if (!read) return !failed;
      if (read.view.latestLedger < counted.ledger) {
        if (!failed) readOnceMore(true);
        return !failed;
      }
      circleSilent = circle?.silent() ?? false;
      shown = read.config;
      releaseAnswered(read.view.items, readFrom, { unheard, sentAt, pinned, results });
      cards = readAndTrack(
        cards ?? [],
        read.view.items,
        pinned,
        signedAt,
        legs,
        watcher.track,
        nowSeconds(),
        shownResolved,
      );
      treasury = read.view.treasury;
      changed = true;
      const matches = matchPending(pending, read.view.deposits, read.view.items);
      pending = matches.filter((m) => m.deposit === undefined).map((m) => m.payment);
      savePending(sessionStorage, pending, nowSeconds());
      items = read.view.items;
      const arrivals = matches.filter((m) => m.deposit !== undefined);
      for (const { payment, deposit } of arrivals) {
        if (deposit) {
          mine.add(deposit.txHash);
          paidTxs.set(deposit.txHash, payment.txHash);
        }
        onMine(payment, true);
      }
      if (arrivals.length > 0) {
        saveMine(sessionStorage, mine);
        landed = arrivals;
        const first = arrivedHtml(arrivals, items, read.view.treasury).fresh.find((tx) =>
          cards?.some((c) => c.deposit.txHash === tx),
        );
        const held = keeps(cards.find((c) => c.deposit.txHash === openTx));
        if (first !== undefined && !held) openTx = first;
      }
      const held = await readBalance(
        rpcFetch,
        TESTNET_RPC,
        read.config.deployments.usdc,
        read.config.deployments.treasury.id,
      );
      saved = undefined;
      if (failed) recovered();
      failed = false;
      readAt = nowSeconds();
      keepDesk(localStorage, read.config, read.view, readAt, held);
      counted = { items: read.view.items, held, ledger: read.view.latestLedger };
      showBalance();
      render();
      reread = false;
      if (settledSinceRead) setTimeout(() => void refresh(), REREAD_ONCE_MS);
      settledSinceRead = false;
      readHooks();
      return true;
    } catch {
      const before = failed;
      failed = true;
      if (cards && treasury) {
        if (!before || changed) render();
        return false;
      }
      showNoData(config, top, cardHost, rest);
      onExample({ state: 'failed' });
      return false;
    }
  }

  const refresh = retrying(readLive);

  async function settle(action: StrayAction, item: StrayItem, postQuantum: boolean): Promise<void> {
    if (acting) return;
    acting = true;
    const tx = item.deposit.txHash;
    const approval: Approval = { choice: action, at: nowSeconds(), postQuantum };
    results.delete(tx);
    approved.set(tx, approval);
    render();
    card.focusAmount();
    const outcome = sandboxOutcome(await askSettlement(shown.deployments.treasury.id, tx, action, postQuantum));
    if (!outcome.ok && outcome.kind === 'recorded') {
      approved.delete(tx);
      if (outcome.signed) voteTxs.set(tx, outcome.signed.hash);
      const approver = postQuantum
        ? { kind: 'pq' as const, id: shown.deployments.pqApprover ?? '' }
        : { kind: 'stellar' as const, id: sandboxApprover.publicKey };
      cards = (cards ?? []).map((c) => (c.deposit.txHash === tx ? withApproval(c, approver, action, approval.at) : c));
    } else {
      cards = pinAfterSettle(cards ?? [], pinned, tx, outcome);
      if (outcome.ok) {
        approval.tx = outcome.hash;
        if (action.kind === 'credit') approval.doneAt = nowSeconds();
        showBalance();
      } else {
        approved.delete(tx);
        if (outcome.kind === 'disabled') {
          noFunds = true;
          setTimeout(() => {
            noFunds = false;
            render();
          }, SENT_HOLD_SECONDS * 1000);
        } else if (!outcome.unanswered || outcome.signed) results.set(tx, outcomeHtml(outcome));
        if (outcome.unanswered) {
          unansweredOnce.add(tx);
          sentAt.set(tx, nowSeconds());
          const signer = postQuantum ? (shown.deployments.pqApprover ?? '') : sandboxApprover.publicKey;
          unheard.set(tx, { action, signer });
          setTimeout(() => void refresh(), (SENT_HOLD_SECONDS + 1) * 1000);
        }
      }
      if (action.kind === 'refund') noteRefund(tx, outcome, signedAt, watcher.track, nowSeconds());
    }
    settledSinceRead ||= outcome.ok || outcome.kind === 'recorded';
    acting = false;
    render();
    byId('sandbox-said').innerHTML = spokenOutcome(action, outcome);
    await refresh();
  }

  const updateSend = mountTestPayment(config.deployments.sandbox, {
    openDeposit: () => cards?.find((s) => isOpenCard(s) && !pinned.has(s.deposit.txHash))?.deposit.txHash,
    acting: () => acting,
    customers: () => shown.customers,
    showDeposit: (tx) => {
      openTx = opened = tx;
      sent();
      render();
      card.focusAmount();
    },
    paid: (payment) => {
      pending = [...pending, payment];
      savePending(sessionStorage, pending, payment.sentAt);
      landed = [];
      onMine(payment, false);
      sent();
      render();
      focusPending(payment.txHash);
      watcher.watch();
    },
    refresh: () => refresh(),
  });

  const watcher = refundWatcher({
    pending: () => pending,
    refresh: () => refresh(),
    fetchFn: (url) => fetch(url),
    endpoint: REFUND_LEG_ENDPOINT,
    now: nowSeconds,
    wait,
    render,
    memory: legMemory(localStorage),
  });
  const { legs } = watcher;
  if (pending.length > 0) watcher.watch();

  const card = mountDecisionCard(cardHost, {
    check: (action, id) => {
      const item = cards?.find((c) => c.deposit.txHash === id);
      if (!item) return Promise.reject(new Error('The deposit is gone.'));
      return trySettlement(
        action,
        item,
        new rpc.Server(TESTNET_RPC),
        shown.deployments.treasury.id,
        sandboxApprover.publicKey,
        Networks.TESTNET,
      );
    },
    approve: (action, postQuantum) => {
      if (!current) return;
      if (Date.now() - shownNextAt < SECOND_TAP_MS) {
        render();
        return;
      }
      opened = current.deposit.txHash;
      void settle(action, current, postQuantum);
    },
    touched: () => {
      openTx = opened = current?.deposit.txHash;
    },
    connect: () => undefined,
    lookAgain: () => void refresh(),
    holdsCode,
  });

  desk.addEventListener('click', ({ target }) => {
    const button = target instanceof Element ? target.closest('button') : null;
    if (target instanceof Element && target.closest('#deliveries > summary')) readHooks();
    if (button?.dataset['trySend'] !== undefined) {
      document.querySelector<HTMLElement>('.tsend')?.click();
      return;
    }
    if (button?.dataset['next'] !== undefined) {
      shownNextAt = Date.now();
      showNext();
      card.focusAmount();
      return;
    }
    const open = button?.dataset['open'];
    if (open !== undefined) {
      openTx = opened = open;
      render();
      card.focusAmount();
      return;
    }
    if (button?.dataset['more'] !== undefined) {
      const next = done[shownResolved]?.deposit.txHash;
      shownResolved += RESOLVED_MORE;
      trackSettledRefunds(done.slice(0, shownResolved), legs, signedAt, watcher.track, nowSeconds(), pinned);
      render();
      desk.querySelector<HTMLElement>(`[data-hist="${next ?? ''}"]`)?.focus();
      return;
    }
    const past = button?.dataset['hist'];
    if (past === undefined) return;
    if (!expanded.delete(past)) expanded.add(past);
    render();
    desk.querySelector<HTMLElement>(`[data-hist="${past}"]`)?.focus();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) watcher.again();
  });
  void showSaved().then(() => refresh());
  return refresh;
}
