import type { Deposit, Treasury } from '../recovery/types.ts';
import { Keypair, Networks, rpc } from '@stellar/stellar-sdk';
import secretJson from '../../docs/sandbox-approver.json?raw';
import { escapeHtml, strayCards, type StrayItem } from '../demo/page.ts';
import { createSettler } from '../refund/stellar.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { outcomeHtml, perform, type StrayAction } from './actions.ts';
import { TEST_PAYMENT_ENDPOINT, type WebConfig } from './config.ts';
import type { IrisLookup } from './iris.ts';
import { EMPTY_SANDBOX, SANDBOX_SLOT, openSandboxStrays, sandboxOutcome, sandboxPanel } from './sandbox-model.ts';
import { browserFetch, byId, control } from './shared.ts';
import { sendTestPayment, testPaymentBlock, testPaymentForm } from './test-payment.ts';

const INTRO = [
  'This is a testnet sandbox. It has its own receiver and treasury, and its approver key is public on purpose, so anyone can press the buttons. It holds test USDC only.',
  'The main treasury is untouched. A refund burns the USDC back through Circle CCTP, and a credit books it to the customer on the sandbox treasury.',
];

export function mountSandbox(app: HTMLElement, config: WebConfig, lookup?: IrisLookup, onRead: (deposits: readonly Deposit[]) => void = () => undefined): void {
  if (!config.deployments.sandbox) return;
  const signer = Keypair.fromSecret((JSON.parse(secretJson) as { secret: string }).secret);
  const section = document.createElement('section');
  section.innerHTML = `<h2>Settle a stray yourself</h2>
${INTRO.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')}
<p id="sandbox-status" class="muted">Reading the sandbox treasury.</p>
<p id="sandbox-treasury" class="note"></p>
${SANDBOX_SLOT}
<div id="sandbox-desk"></div>`;
  app.append(section);
  byId('test-payment-slot').innerHTML = testPaymentForm();
  const status = byId('sandbox-status');
  const desk = byId('sandbox-desk');
  const send = control('test-payment-send', HTMLButtonElement);
  const block = byId('test-payment-block');
  const actions = new Map<string, { action: StrayAction; item: StrayItem }>();
  const results = new Map<string, string>();
  const settledItems = new Map<string, StrayItem>();
  let strays: StrayItem[] | undefined;
  let acting = false;
  let sending = false;
  let shown: WebConfig = config;
  let treasury: Treasury | undefined;

  const register = (item: StrayItem) => (action: StrayAction): string => {
    const id = String(actions.size);
    actions.set(id, { action, item });
    return id;
  };

  const choice = (): number => Number(document.querySelector<HTMLInputElement>('input[name="test-payment"]:checked')?.value ?? 0);

  function updateSend(): void {
    const reason = testPaymentBlock(strays?.filter((s) => !settledItems.has(s.deposit.txHash)).length, choice());
    block.textContent = reason ?? '';
    send.disabled = sending || reason !== undefined;
  }

  function render(): void {
    if (!strays || !treasury) return;
    actions.clear();
    const cards = [...strays.filter((s) => !settledItems.has(s.deposit.txHash)), ...settledItems.values()];
    desk.innerHTML = strayCards(cards, treasury, (item) => sandboxPanel(item, shown, register(item), results, settledItems.has(item.deposit.txHash)), EMPTY_SANDBOX);
    updateSend();
  }

  function say(tx: string, html: string): void {
    results.set(tx, html);
    for (const element of desk.querySelectorAll('.res[data-tx]')) if (element instanceof HTMLElement && element.dataset['tx'] === tx) element.innerHTML = html;
  }

  async function refresh(): Promise<void> {
    try {
      const read = await openSandboxStrays(browserFetch, config, lookup && { lookup });
      if (!read) return;
      shown = read.config;
      strays = read.strays;
      treasury = read.view.treasury;
      onRead(read.view.deposits);
      render();
      status.textContent = `Read ledgers ${String(read.view.fromLedger)} to ${String(read.view.latestLedger)} of the Stellar testnet.`;
      byId('sandbox-treasury').innerHTML = `Sandbox treasury <code>${escapeHtml(shown.deployments.treasury.id)}</code>`;
    } catch {
      status.innerHTML = '<span class="bad">The testnet could not be reached.</span>';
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
    results.set(tx, outcomeHtml(outcome));
    if (outcome.ok) settledItems.set(tx, item);
    acting = false;
    render();
    await refresh();
  }

  send.addEventListener('click', () => {
    const answer = byId('test-payment-result');
    sending = true;
    updateSend();
    answer.textContent = 'Sending. This takes up to a minute.';
    sendTestPayment((url, init) => fetch(url, init), TEST_PAYMENT_ENDPOINT, choice())
      .then((html) => { answer.innerHTML = html; })
      .catch(() => { answer.innerHTML = '<span class="bad">The test payment service could not be reached.</span>'; })
      .finally(() => { sending = false; updateSend(); });
  });
  for (const radio of document.querySelectorAll('input[name="test-payment"]')) radio.addEventListener('change', updateSend);

  desk.addEventListener('click', ({ target }) => {
    if (!(target instanceof HTMLButtonElement)) return;
    const entry = actions.get(target.dataset['sandbox'] ?? '');
    if (entry) void settle(entry);
  });
  void refresh();
}
