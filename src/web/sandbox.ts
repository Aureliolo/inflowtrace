import type { Treasury } from '../recovery/types.ts';
import { Networks, rpc } from '@stellar/stellar-sdk';
import sandboxApprover from '../../data/sandbox-approver.json' with { type: 'json' };
import { escapeHtml, type StrayItem } from '../demo/page.ts';
import sandboxPqKey from '../../data/sandbox-pq-approver.json' with { type: 'json' };
import { pqApproverMatches } from '../refund/pq.ts';
import { readBalance } from '../scan/balance.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { LAPSED_HTML, SENT_HOLD_SECONDS, releaseSent, type StrayAction } from './actions.ts';
import {
  REFUND_LEG_ENDPOINT,
  RELAY_ENDPOINT,
  SETTLE_ENDPOINT,
  TEST_PAYMENT_ENDPOINT,
  WEBHOOKS_ENDPOINT,
  type WebConfig,
} from './config.ts';
import { keepDesk, savedDesk, savedNote, type DeskView } from './desk-model.ts';
import { asOfHtml } from './payments.ts';
import type { IrisLookup } from './iris.ts';
import {
  arrivedHtml,
  emptyHtml,
  balanceBreakdown,
  balanceHtml,
  sandboxBodyHtml,
  sandboxCardsHtml,
  creditedHtml,
  isLate,
  legMemory,
  isOpenCard,
  hasOpenWork,
  matchPending,
  pickedChoice,
  uncheckedPicks,
  openSandboxStrays,
  sandboxConfig,
  sentNoteHtml,
  pinAfterSettle,
  pendingHtml,
  readAndTrack,
  refundWatcher,
  noteRefund,
  sandboxOutcome,
  sandboxPanel,
  sandboxResult,
  type PendingPayment,
  type Pins,
} from './sandbox-model.ts';
import { offlineHtml, staleNotice } from './desk-model.ts';
import { simulationHtml, trialRuns, trySettlement } from './simulate.ts';
import { attackPanelHtml, mountAttacks } from './try-attack.ts';
import { browserGet, byId, control, rowsSkeletonHtml, rpcFetch } from './shared.ts';
import { requestSettlement } from './settle.ts';
import { deliveriesHtml, readDeliveries } from './webhooks.ts';
import {
  answerTestPayment,
  checkTestPayment,
  holdAfter,
  pokeRelay,
  testAmount,
  testCountdown,
  testCustomer,
  testPaymentDialog,
  testPaymentHint,
  testPaymentHtml,
  sendNote,
  testRefusal,
  type Check,
} from './test-payment.ts';

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export function mountSandbox(
  app: HTMLElement,
  config: WebConfig,
  lookup?: IrisLookup,
  sent: () => void = () => undefined,
  onMine: (payment: PendingPayment, arrived: boolean) => void = () => undefined,
): (() => Promise<void>) | undefined {
  if (!config.deployments.sandbox) return undefined;
  app.innerHTML =
    `<section class="panel" id="sandbox-balance" aria-label="Test mode balance">` +
    `<div class="kpi-h">Test mode balance</div><div class="skel" style="width:20%;height:28px;margin-top:6px"></div>` +
    `</section><div class="card" id="sandbox-desk">${rowsSkeletonHtml()}</div>${attackPanelHtml()}`;
  mountAttacks(byId('try-attack'), config);
  document.body.insertAdjacentHTML('beforeend', testPaymentDialog());
  const desk = byId('sandbox-desk');
  const dialog = control('test-payment-dialog', HTMLDialogElement);
  const customer = control('test-payment-customer', HTMLInputElement);
  const send = control('test-payment-send', HTMLButtonElement);
  const hint = byId('test-payment-hint');
  let availability: Check | undefined;
  let freeAt: number | undefined;
  let checks = 0;
  let ticking: ReturnType<typeof setInterval> | undefined;
  let typed = false;
  const actions = new Map<string, { action: StrayAction; item: StrayItem }>();
  const results = new Map<string, string>();
  const chosen = new Map<string, string>();
  const trials = new Map<string, string>();
  const runs = trialRuns();
  const fresh = new Set<string>();
  const pinned: Pins = new Map();
  const sentAt = new Map<string, number>();
  const signedAt = new Map<string, number>();
  let pending: PendingPayment[] = [];
  let sentNote = '';
  let landed: ReturnType<typeof matchPending> = [];
  let items: DeskView['items'] = [];
  let cards: StrayItem[] | undefined;
  let credited = '';
  let balance = '';
  let deliveries = '';
  let acting = false;
  let sending = false;
  let heldUntil = 0;
  let shown: WebConfig = config;
  let treasury: Treasury | undefined;
  let saved: DeskView | undefined;
  let readAt: number | undefined;
  let failed = false;

  const register =
    (item: StrayItem) =>
    (action: StrayAction): string => {
      const id = String(actions.size);
      actions.set(id, { action, item });
      return id;
    };

  const known = config.deployments.sandbox.customerIds ?? [];
  const choice = (): bigint | undefined => testCustomer(customer.value, known);

  function updateSend(): void {
    const held = Date.now() < heldUntil;
    const id = choice();
    const stray = id !== undefined && !known.includes(String(id));
    const refusal = testRefusal(availability?.refused, stray, false);
    const note = sendNote(
      availability,
      held,
      stray,
      cards?.some((s) => isOpenCard(s) && !pinned.has(s.deposit.txHash)) ?? false,
    );
    const refused = byId('test-payment-refused');
    if (refused.dataset['html'] !== note) refused.innerHTML = refused.dataset['html'] = note;
    byId('test-payment-wait').textContent =
      !held && refusal !== '' && freeAt !== undefined && availability?.refused?.status === 429
        ? testCountdown(Math.max(0, Math.ceil((freeAt - Date.now()) / 1000)))
        : '';
    byId('test-payment-amount').textContent = testAmount(id);
    hint.textContent = !held && refusal === '' ? testPaymentHint(id, stray) : '';
    send.disabled = sending || held || availability === undefined || id === undefined || refusal !== '';
  }

  function render(): void {
    if (!cards || !treasury) return;
    actions.clear();
    const table = treasury;
    const waiting =
      arrivedHtml(landed, items, table, shown.customers, pinned).html +
      sentNoteHtml(sentNote, pending, nowSeconds()) +
      pending.map((p) => pendingHtml(p, isLate(p, nowSeconds()), shown.customers)).join('');
    const open = hasOpenWork(pending.length, cards, pinned);
    const empty = open ? '' : emptyHtml();
    const note = failed
      ? `<div class="res warn offline" role="status">${staleNotice(readAt)}</div>`
      : saved
        ? `<div class="res info" role="status">${savedNote(saved)}</div>`
        : '';
    if (balance !== '') {
      byId('sandbox-balance').hidden = false;
      byId('sandbox-balance').innerHTML =
        balance + (saved || failed ? `<div class="kpi-c">${asOfHtml(readAt)}</div>` : '');
    }
    desk.innerHTML =
      note +
      sandboxBodyHtml(
        waiting,
        empty,
        sandboxCardsHtml(cards, pinned, (item) =>
          sandboxPanel(
            item,
            table,
            register(item),
            results,
            pinned.has(item.deposit.txHash),
            acting,
            legs.get(item.deposit.txHash),
            nowSeconds(),
            {
              customers: shown.customers,
              chosen,
              trials,
              fresh: fresh.has(item.deposit.txHash),
              saved: saved !== undefined,
              postQuantum: pqApproverMatches(shown.deployments.pqApprover, sandboxPqKey.publicKey),
            },
          ),
        ),
        credited + deliveries,
      );
    updateSend();
    if (!saved) for (const pick of uncheckedPicks(cards, pinned, trials, chosen, shown.customers)) void tryIt(pick);
  }

  function say(tx: string, html: string): void {
    results.set(tx, html);
    for (const element of desk.querySelectorAll('.res[data-tx]'))
      if (element instanceof HTMLElement && element.dataset['tx'] === tx) element.innerHTML = html;
  }

  function showBalance(view: DeskView, held: bigint | undefined): void {
    credited = creditedHtml(view.items, held, shown.customers);
    if (held !== undefined) balance = balanceHtml(held, balanceBreakdown(held, view.items));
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
    showBalance(kept.view, kept.held);
    render();
  }

  async function refresh(keepPinned = false): Promise<void> {
    try {
      const readFrom = nowSeconds();
      const read = await openSandboxStrays(rpcFetch, config, lookup && { lookup });
      if (!read) return;
      shown = read.config;
      if (!keepPinned) pinned.clear();
      for (const tx of releaseSent(sentAt, readFrom))
        if (pinned.get(tx) === 'sent') {
          pinned.delete(tx);
          say(tx, LAPSED_HTML);
        }
      cards = readAndTrack(cards ?? [], read.view.items, pinned, signedAt, legs, watcher.track, nowSeconds());
      treasury = read.view.treasury;
      const matches = matchPending(pending, read.view.deposits);
      pending = matches.filter((m) => m.deposit === undefined).map((m) => m.payment);
      items = read.view.items;
      const arrivals = matches.filter((m) => m.deposit !== undefined);
      for (const { payment } of arrivals) onMine(payment, true);
      if (arrivals.length > 0) {
        landed = arrivals;
        for (const tx of arrivedHtml(arrivals, items, read.view.treasury).fresh) fresh.add(tx);
      }
      const held = await readBalance(
        rpcFetch,
        TESTNET_RPC,
        read.config.deployments.usdc,
        read.config.deployments.treasury.id,
      );
      saved = undefined;
      failed = false;
      readAt = nowSeconds();
      keepDesk(localStorage, read.config, read.view, readAt, held);
      showBalance(read.view, held);
      render();
      void readDeliveries(browserGet, WEBHOOKS_ENDPOINT).then((hooks) => {
        if (!hooks) return;
        deliveries = deliveriesHtml(hooks);
        render();
      });
    } catch {
      failed = true;
      if (cards && treasury) {
        render();
        return;
      }
      byId('sandbox-balance').hidden = true;
      byId('sandbox-balance').replaceChildren();
      desk.innerHTML = `<div class="res warn offline" role="status">${offlineHtml('The live read failed, and Test mode has no saved data to show.')}</div>`;
    }
  }

  async function settle(
    { action, item }: { action: StrayAction; item: StrayItem },
    postQuantum: boolean,
  ): Promise<void> {
    if (acting) return;
    acting = true;
    const tx = item.deposit.txHash;
    say(tx, 'Signing and sending. This takes a few seconds.');
    for (const button of desk.querySelectorAll('button')) button.disabled = true;
    const outcome = sandboxOutcome(
      await requestSettlement((url, init) => fetch(url, init), SETTLE_ENDPOINT, {
        treasury: shown.deployments.treasury.id,
        deposit: tx,
        action: action.kind,
        ...(action.kind === 'credit' && { customerId: String(action.customerId) }),
        ...(postQuantum && { postQuantum }),
      }),
    );
    say(tx, sandboxResult(action, outcome, shown.customers, postQuantum));
    if (action.kind === 'refund') noteRefund(tx, outcome, signedAt, watcher.track, nowSeconds());
    trials.delete(tx);
    cards = pinAfterSettle(cards ?? [], pinned, tx, outcome);
    if (!outcome.ok && outcome.unanswered) {
      sentAt.set(tx, nowSeconds());
      setTimeout(() => void refresh(true), (SENT_HOLD_SECONDS + 1) * 1000);
    }
    render();
    await refresh(true);
    acting = false;
    render();
  }

  function checkAgain(): void {
    freeAt = undefined;
    updateSend();
    const turn = ++checks;
    void checkTestPayment(browserGet, TEST_PAYMENT_ENDPOINT).then((answer) => {
      if (turn !== checks) return;
      availability = answer;
      const wait = answer.refused?.retryAfter;
      freeAt = wait === undefined ? undefined : Date.now() + wait * 1000;
      if (answer.customerId !== undefined && !typed) customer.value = answer.customerId;
      updateSend();
    });
  }

  for (const open of document.querySelectorAll('.tsend')) {
    open.addEventListener('click', () => {
      if (!sending) byId('test-payment-result').textContent = '';
      dialog.showModal();
      availability = undefined;
      checkAgain();
      clearInterval(ticking);
      ticking = setInterval(() => {
        if (freeAt !== undefined && Date.now() >= freeAt) checkAgain();
        else updateSend();
      }, 1000);
    });
  }
  dialog.addEventListener('close', () => {
    clearInterval(ticking);
  });
  byId('test-payment-refused').addEventListener('click', ({ target }) => {
    if (target instanceof HTMLAnchorElement) dialog.close();
  });
  byId('test-payment-cancel').addEventListener('click', () => {
    dialog.close();
  });
  customer.addEventListener('input', () => {
    typed = true;
    updateSend();
  });
  byId('test-payment-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (send.disabled) return;
    const answer = byId('test-payment-result');
    sending = true;
    updateSend();
    answer.textContent = 'Sending. This takes up to a minute.';
    void answerTestPayment((url, init) => fetch(url, init), TEST_PAYMENT_ENDPOINT, choice()).then((result) => {
      sending = false;
      const hold = holdAfter(result, Date.now());
      if (hold !== undefined) {
        heldUntil = hold;
        setTimeout(updateSend, hold - Date.now());
      }
      if (!result.ok) answer.innerHTML = testPaymentHtml(result);
      if (result.ok) {
        const payment: PendingPayment = {
          txHash: result.txHash,
          customerId: result.customerId,
          outcome: result.outcome,
          amount: result.amount,
          sentAt: nowSeconds(),
        };
        pending = [...pending, payment];
        sentNote = testPaymentHtml(result);
        landed = [];
        fresh.clear();
        dialog.close();
        answer.textContent = '';
        onMine(payment, false);
        sent();
        render();
        watcher.watch();
        void pokeRelay(
          (url, init) => fetch(url, init),
          RELAY_ENDPOINT,
          result.txHash,
          (ms) =>
            new Promise((resolve) => {
              setTimeout(resolve, ms);
            }),
        ).then((done) => (done ? refresh(true) : undefined));
      }
      updateSend();
    });
  });

  const watcher = refundWatcher({
    pending: () => pending,
    refresh: () => refresh(true),
    fetchFn: (url) => fetch(url),
    endpoint: REFUND_LEG_ENDPOINT,
    now: nowSeconds,
    wait: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    render,
    memory: legMemory(localStorage),
  });
  const { legs } = watcher;

  async function tryIt({ action, item }: { action: StrayAction; item: StrayItem }): Promise<void> {
    if (saved) return;
    const tx = item.deposit.txHash;
    const latest = runs.start(tx);
    showTrial(tx, 'Checking on the testnet. Nothing is sent.');
    let html: string;
    try {
      html = simulationHtml(
        await trySettlement(
          action,
          item,
          new rpc.Server(TESTNET_RPC),
          shown.deployments.treasury.id,
          sandboxApprover.publicKey,
          Networks.TESTNET,
        ),
      );
    } catch (error) {
      html = `<span class="bad">The check could not run: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
    }
    if (latest()) showTrial(tx, html);
  }

  function showTrial(tx: string, html: string): void {
    trials.set(tx, html);
    for (const element of desk.querySelectorAll<HTMLElement>('.trial'))
      if (element.dataset['tx'] === tx) element.innerHTML = html;
  }

  desk.addEventListener('click', ({ target }) => {
    const button = target instanceof Element ? target.closest('button') : null;
    if (!button) return;
    const pick = button.dataset['pick'];
    if (pick !== undefined) {
      chosen.set(pick, button.dataset['key'] ?? '');
      trials.delete(pick);
      runs.start(pick);
      render();
      const item = cards?.find((c) => c.deposit.txHash === pick);
      const picked = item && pickedChoice(item, chosen, shown.customers);
      if (item && picked) void tryIt({ action: picked.action, item });
      return;
    }
    const entry = actions.get(button.dataset['sandbox'] ?? '');
    if (entry) void settle(entry, button.dataset['pq'] !== undefined);
  });
  void showSaved().then(() => refresh());
  return () => refresh(true);
}
