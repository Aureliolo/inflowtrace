import type { Treasury } from '../recovery/types.ts';
import { Keypair, Networks, rpc } from '@stellar/stellar-sdk';
import secretJson from '../../docs/sandbox-approver.json?raw';
import { type StrayItem } from '../demo/page.ts';
import { createSettler } from '../refund/stellar.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { icon } from './icons.ts';
import { perform, type StrayAction } from './actions.ts';
import { REFUND_LEG_ENDPOINT, TEST_PAYMENT_ENDPOINT, type WebConfig } from './config.ts';
import type { IrisLookup } from './iris.ts';
import { EMPTY_SANDBOX, balanceHtml, isLate, openSandboxStrays, sentNoteHtml, sandboxBalance, pinAfterSettle, pendingHtml, readCards, refundWatcher, trackSettledRefunds, noteRefund, sandboxOutcome, sandboxPanel, sandboxResult, stillPending, type PendingPayment, type Pins } from './sandbox-model.ts';
import { offlineHtml, staleNotice } from './desk-model.ts';
import { browserFetch, byId, control, rowsSkeletonHtml } from './shared.ts';
import { answerTestPayment, testCustomer, testPaymentBlock, testPaymentDialog, testPaymentHtml } from './test-payment.ts';

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export function mountSandbox(app: HTMLElement, config: WebConfig, lookup?: IrisLookup): (() => Promise<void>) | undefined {
  if (!config.deployments.sandbox) return undefined;
  const signer = Keypair.fromSecret((JSON.parse(secretJson) as { secret: string }).secret);
  app.innerHTML = `<section class="panel" id="sandbox-balance" aria-label="Sandbox balance"><div class="kpi-h">Sandbox balance</div><div class="skel" style="width:20%;height:28px;margin-top:6px"></div></section><div class="card" id="sandbox-desk">${rowsSkeletonHtml()}</div>`;
  document.body.insertAdjacentHTML('beforeend', testPaymentDialog());
  const desk = byId('sandbox-desk');
  const dialog = control('test-payment-dialog', HTMLDialogElement);
  const customer = control('test-payment-customer', HTMLInputElement);
  const send = control('test-payment-send', HTMLButtonElement);
  const block = byId('test-payment-block');
  const actions = new Map<string, { action: StrayAction; item: StrayItem }>();
  const results = new Map<string, string>();
  const pinned: Pins = new Map();
  const signedAt = new Map<string, number>();
  let pending: PendingPayment[] = [];
  let sentNote = '';
  let cards: StrayItem[] | undefined;
  let acting = false;
  let sending = false;
  let shown: WebConfig = config;
  let treasury: Treasury | undefined;

  const register = (item: StrayItem) => (action: StrayAction): string => {
    const id = String(actions.size);
    actions.set(id, { action, item });
    return id;
  };

  const choice = (): bigint | undefined => testCustomer(customer.value, config.deployments.sandbox?.customerIds ?? []);

  function updateSend(): void {
    const reason = testPaymentBlock(cards?.filter((s) => !pinned.has(s.deposit.txHash)).length, choice());
    block.textContent = reason ?? '';
    byId('test-payment-hint').hidden = choice() !== undefined;
    send.disabled = sending || reason !== undefined;
  }

  function render(): void {
    if (!cards || !treasury) return;
    actions.clear();
    const table = treasury;
    const waiting = sentNoteHtml(sentNote, pending, nowSeconds()) + pending.map((p) => pendingHtml(p, isLate(p, nowSeconds()))).join('');
    desk.innerHTML = waiting + cards.map((item) => sandboxPanel(item, table, register(item), results, pinned.has(item.deposit.txHash), acting, legs.get(item.deposit.txHash), nowSeconds())).join('') || `<div class="empty">${icon('check')}<b>${EMPTY_SANDBOX}</b></div>`;
    updateSend();
  }

  function say(tx: string, html: string): void {
    results.set(tx, html);
    for (const element of desk.querySelectorAll('.res[data-tx]')) if (element instanceof HTMLElement && element.dataset['tx'] === tx) element.innerHTML = html;
  }

  async function refresh(keepPinned = false): Promise<void> {
    try {
      const read = await openSandboxStrays(browserFetch, config, lookup && { lookup });
      if (!read) return;
      shown = read.config;
      if (!keepPinned) pinned.clear();
      cards = readCards(cards ?? [], read.view.items, pinned);
      treasury = read.view.treasury;
      pending = stillPending(pending, read.view.deposits);
      trackSettledRefunds(cards, legs, signedAt, watcher.track, nowSeconds());
      byId('sandbox-balance').innerHTML = balanceHtml(sandboxBalance(read.view.deposits, read.view.treasury));
      render();
    } catch {
      if (cards && treasury) {
        render();
        desk.insertAdjacentHTML('afterbegin', `<div class="res warn offline" role="status">${staleNotice()}</div>`);
        return;
      }
      byId('sandbox-balance').innerHTML = '<div class="kpi-h">Sandbox balance</div><div class="kpi-v">—</div>';
      desk.innerHTML = `<div class="res warn offline" role="status">${offlineHtml('The live read failed, and the Sandbox has no recorded run to show.')}</div>`;
    }
  }

  async function settle({ action, item }: { action: StrayAction; item: StrayItem }): Promise<void> {
    if (acting) return;
    acting = true;
    const tx = item.deposit.txHash;
    say(tx, 'Signing and sending. This takes a few seconds.');
    for (const button of desk.querySelectorAll('button')) button.disabled = true;
    const settler = createSettler({ server: new rpc.Server(TESTNET_RPC), signer, networkPassphrase: Networks.TESTNET, treasury: shown.deployments.treasury.id });
    const outcome = sandboxOutcome(await perform(action, item, settler));
    say(tx, sandboxResult(action, outcome));
    if (action.kind === 'refund') noteRefund(tx, outcome, signedAt, watcher.track, nowSeconds());
    cards = pinAfterSettle(cards ?? [], pinned, tx, outcome);
    render();
    await refresh(true);
    acting = false;
    render();
  }

  for (const open of document.querySelectorAll('.tsend')) open.addEventListener('click', () => { dialog.showModal(); updateSend(); });
  byId('test-payment-cancel').addEventListener('click', () => { dialog.close(); });
  customer.addEventListener('input', updateSend);
  byId('test-payment-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (send.disabled) return;
    const answer = byId('test-payment-result');
    sending = true;
    updateSend();
    answer.textContent = 'Sending. This takes up to a minute.';
    void answerTestPayment((url, init) => fetch(url, init), TEST_PAYMENT_ENDPOINT, choice()).then((result) => {
      sending = false;
      if (!result.ok) answer.innerHTML = testPaymentHtml(result);
      if (result.ok) {
        pending = [...pending, { txHash: result.txHash, customerId: result.customerId, outcome: result.outcome, sentAt: nowSeconds() }];
        sentNote = testPaymentHtml(result);
        dialog.close();
        answer.textContent = '';
        render();
        watcher.watch();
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
    wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    render,
  });
  const { legs } = watcher;

  desk.addEventListener('click', ({ target }) => {
    if (!(target instanceof HTMLButtonElement)) return;
    const entry = actions.get(target.dataset['sandbox'] ?? '');
    if (entry) void settle(entry);
  });
  void refresh();
  return () => refresh(true);
}