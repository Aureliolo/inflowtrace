import type { Deposit, Treasury } from '../recovery/types.ts';
import { Keypair, Networks, rpc } from '@stellar/stellar-sdk';
import secretJson from '../../docs/sandbox-approver.json?raw';
import { type StrayItem } from '../demo/page.ts';
import { createSettler } from '../refund/stellar.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { icon } from './icons.ts';
import { perform, type StrayAction } from './actions.ts';
import { REFUND_LEG_ENDPOINT, TEST_PAYMENT_ENDPOINT, type WebConfig } from './config.ts';
import type { IrisLookup } from './iris.ts';
import { EMPTY_SANDBOX, balanceHtml, isLate, openSandboxStrays, sentNoteHtml, pollWhile, sandboxBalance, pinAfterSettle, pendingHtml, readCards, legWaiting, readRefundLeg, sandboxOutcome, sandboxPanel, sandboxResult, stillPending, type PendingPayment, type Pins, type RefundLeg } from './sandbox-model.ts';
import { browserFetch, byId, control } from './shared.ts';
import { answerTestPayment, testCustomer, testPaymentBlock, testPaymentDialog, testPaymentHtml } from './test-payment.ts';

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export function mountSandbox(app: HTMLElement, config: WebConfig, lookup?: IrisLookup, onRead: (deposits: readonly Deposit[]) => void = () => undefined): void {
  if (!config.deployments.sandbox) return;
  const signer = Keypair.fromSecret((JSON.parse(secretJson) as { secret: string }).secret);
  app.innerHTML = `<section class="panel" id="sandbox-balance" aria-label="Sandbox balance"><div class="kpi-h">Sandbox balance</div><div class="skel" style="width:20%;height:28px;margin-top:6px"></div></section><div class="card" id="sandbox-desk"><div class="det"><div class="skel" style="width:30%;height:28px"></div><div class="skel" style="width:60%;height:14px"></div></div></div>`;
  document.body.insertAdjacentHTML('beforeend', testPaymentDialog());
  const desk = byId('sandbox-desk');
  const dialog = control('test-payment-dialog', HTMLDialogElement);
  const customer = control('test-payment-customer', HTMLInputElement);
  const send = control('test-payment-send', HTMLButtonElement);
  const block = byId('test-payment-block');
  const actions = new Map<string, { action: StrayAction; item: StrayItem }>();
  const results = new Map<string, string>();
  const pinned: Pins = new Map();
  const legs = new Map<string, RefundLeg>();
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
      for (const { deposit } of cards) if (deposit.chain?.settled?.kind === 'refund' && !legs.has(deposit.txHash)) legs.set(deposit.txHash, { burn: deposit.chain.settled.txHash, sentAt: nowSeconds() });
      onRead(read.view.deposits);
      byId('sandbox-balance').innerHTML = balanceHtml(sandboxBalance(read.view.deposits, read.view.treasury));
      render();
    } catch {
      desk.innerHTML = '<div class="res warn">The testnet could not be reached.</div>';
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
    if (action.kind === 'refund' && outcome.ok) {
      legs.set(tx, { burn: outcome.hash, sentAt: nowSeconds() });
      watchPending();
    }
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
        watchPending();
      }
      updateSend();
    });
  });

  async function checkLegs(): Promise<void> {
    await Promise.all([...legs.values()].filter((leg) => legWaiting(leg, nowSeconds())).map(async (leg) => {
      const received = await readRefundLeg((url) => fetch(url), REFUND_LEG_ENDPOINT, leg.burn);
      if (received !== undefined) leg.received = received;
    }));
  }

  const watchPending = pollWhile(
    () => pending.some((p) => !isLate(p, nowSeconds())) || [...legs.values()].some((leg) => legWaiting(leg, nowSeconds())),
    async () => {
      if (pending.some((p) => !isLate(p, nowSeconds()))) await refresh(true);
      await checkLegs();
      render();
    },
    (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    render,
  );

  desk.addEventListener('click', ({ target }) => {
    if (!(target instanceof HTMLButtonElement)) return;
    const entry = actions.get(target.dataset['sandbox'] ?? '');
    if (entry) void settle(entry);
  });
  void refresh();
}