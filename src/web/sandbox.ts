import type { Deposit } from '../recovery/types.ts';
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
import { sendTestPayment, testPaymentForm } from './test-payment.ts';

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
<p id="sandbox-result" class="res" aria-live="polite"></p>
${SANDBOX_SLOT}
<div id="sandbox-desk"></div>`;
  app.append(section);
  byId('test-payment-slot').innerHTML = testPaymentForm();
  const status = byId('sandbox-status');
  const result = byId('sandbox-result');
  const desk = byId('sandbox-desk');
  const actions = new Map<string, { action: StrayAction; item: StrayItem }>();
  let acting = false;
  let shown: WebConfig = config;

  const register = (item: StrayItem) => (action: StrayAction): string => {
    const id = String(actions.size);
    actions.set(id, { action, item });
    return id;
  };

  async function refresh(): Promise<void> {
    try {
      const read = await openSandboxStrays(browserFetch, config, lookup && { lookup });
      if (!read) return;
      shown = read.config;
      onRead(read.view.deposits);
      actions.clear();
      desk.innerHTML = strayCards(read.strays, read.view.treasury, (item) => sandboxPanel(item, shown, register(item)), EMPTY_SANDBOX);
      status.textContent = `Read ledgers ${String(read.view.fromLedger)} to ${String(read.view.latestLedger)} of the Stellar testnet.`;
      byId('sandbox-treasury').innerHTML = `Sandbox treasury <code>${escapeHtml(shown.deployments.treasury.id)}</code>`;
    } catch {
      status.innerHTML = '<span class="bad">The testnet could not be reached.</span>';
    }
  }

  async function settle({ action, item }: { action: StrayAction; item: StrayItem }): Promise<void> {
    if (acting) return;
    acting = true;
    result.textContent = 'Signing and sending. This takes a few seconds.';
    for (const button of desk.querySelectorAll('button')) button.disabled = true;
    const settler = createSettler({ server: new rpc.Server(TESTNET_RPC), signer, networkPassphrase: Networks.TESTNET, treasury: shown.deployments.treasury.id });
    result.innerHTML = outcomeHtml(sandboxOutcome(await perform(action, item, settler)));
    acting = false;
    await refresh();
  }

  byId('test-payment-send').addEventListener('click', () => {
    const send = control('test-payment-send', HTMLButtonElement);
    const picked = document.querySelector<HTMLInputElement>('input[name="test-payment"]:checked');
    const answer = byId('test-payment-result');
    send.disabled = true;
    answer.textContent = 'Sending. This takes up to a minute.';
    sendTestPayment((url, init) => fetch(url, init), TEST_PAYMENT_ENDPOINT, Number(picked?.value ?? 0))
      .then((html) => { answer.innerHTML = html; })
      .catch(() => { answer.innerHTML = '<span class="bad">The test payment service could not be reached.</span>'; })
      .finally(() => { send.disabled = false; });
  });

  desk.addEventListener('click', ({ target }) => {
    if (!(target instanceof HTMLButtonElement)) return;
    const entry = actions.get(target.dataset['sandbox'] ?? '');
    if (entry) void settle(entry);
  });
  void refresh();
}
