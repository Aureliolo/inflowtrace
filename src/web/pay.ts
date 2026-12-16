import './polyfill.ts';
import { custom, type Address } from 'viem';
import customersJson from '../../test/fixtures/demo/customers.json?raw';
import deploymentsJson from '../../docs/deployments.json?raw';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { submitBurn } from '../burn/send.ts';
import { escapeHtml } from '../demo/page.ts';
import { waitForAttestation } from '../relayer/attestation.ts';
import { rpcCall, TESTNET_RPC } from '../scan/rpc.ts';
import { scan } from '../scan/scan.ts';
import { parseConfig } from './config.ts';
import { chainLabel, issuedIds, planPayment, stepsOf, waitForArrival, type StepView, type Tracking } from './pay-model.ts';
import { NAV, browserFetch, byId, control, mountStyle } from './shared.ts';
import { connect, isContract, useChain } from './wallet.ts';

mountStyle();
const config = parseConfig(deploymentsJson, customersJson);
const chains = (Object.keys(CHAINS) as ChainName[]).map((name) => `<option value="${name}">${chainLabel(name)}</option>`).join('');
const customers = config.customers.map((c) => `<option value="${String(c.id)}">${escapeHtml(c.label)}</option>`).join('');

byId('app').innerHTML = `${NAV}
<h1>Pay with Inflowtrace</h1>
<p class="muted">Send test USDC from Ethereum Sepolia or Base Sepolia to a customer on Stellar. Your wallet signs. Nothing leaves this page except calls to the wallet, the public test networks and Circle's test attestation service.</p>
<p class="muted">Issued customer ids: ${issuedIds(config.deployments).join(', ')}.</p>
<form id="pay">
<label>Customer id<input id="customer" list="customers" value="7" inputmode="numeric" autocomplete="off"><datalist id="customers">${customers}</datalist></label>
<label>Amount in USDC<input id="amount" value="1" inputmode="decimal" autocomplete="off"></label>
<label>Pay from<select id="chain">${chains}</select></label>
<p id="guard" aria-live="polite"></p>
<p id="wallet" class="muted"></p>
<p id="contract-warning" class="refused" aria-live="polite"></p>
<button id="connect" type="button">Connect wallet</button>
<button id="submit" type="submit" disabled>Pay</button>
</form>
<h2>Progress</h2>
<ol id="steps" class="steps"><li class="muted">Nothing sent yet.</li></ol>
<p class="note">Get test USDC from Circle's faucet. This page does not deliver the attested burn itself. A running \`inflowtrace watch\` does, and it needs the stellar CLI, a funded Stellar key and an EVM key. Without one, the arrival step stays open until \`inflowtrace relay\` (shown in the progress list) delivers it. The burn is not lost.</p>`;

const NO_WALLET = 'No wallet found. Install a browser wallet such as MetaMask or Rabby (any EIP-1193 wallet), then reload.';
function field(id: string): string {
  const element = byId(id);
  if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement)) throw new Error(`#${id} is not a field.`);
  return element.value;
}
let account: Address | undefined;
let paying = false;

const plan = () => planPayment({ chain: field('chain'), amount: field('amount'), customerId: field('customer') }, config);

function refreshForm(): void {
  const checked = plan();
  byId('guard').innerHTML = checked.ok
    ? '<span class="accepted">The guard accepts this payment.</span>'
    : checked.reasons.map((reason) => `<span class="refused">Refused: ${escapeHtml(reason)}</span>`).join('<br>');
  control('submit', HTMLButtonElement).disabled = !checked.ok || account === undefined || paying;
}

function showSteps(steps: readonly StepView[]): void {
  byId('steps').innerHTML = steps
    .map((s) => `<li class="step ${s.state}"><b>${escapeHtml(s.label)}</b> <span class="tag">${s.state}</span>${s.detail ? `<p>${escapeHtml(s.detail)}</p>` : ''}${s.url ? `<p><a href="${escapeHtml(s.url)}" target="_blank" rel="noreferrer">Open in the explorer</a></p>` : ''}</li>`)
    .join('');
}

const FAILURE_STEP = (t: Tracking): 'approve' | 'burn' => (t.approveTx || t.burnTx ? 'burn' : 'approve');
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function pay(): Promise<void> {
  const checked = plan();
  const { ethereum } = window;
  if (!checked.ok || !account || !ethereum) return;
  const { call } = checked;
  const customerId = BigInt(field('customer'));
  const tracking: Tracking = { chain: call.chain };
  const show = (): void => {
    showSteps(stepsOf(tracking));
  };
  paying = true;
  refreshForm();
  show();
  try {
    await useChain(ethereum, call.chain);
    const { sequence } = (await rpcCall(browserFetch, TESTNET_RPC, 'getLatestLedger')) as { sequence: number };
    const sourceDomain = CHAINS[call.chain].domain;
    const burnTx = await submitBurn(call, account, {
      transport: custom(ethereum),
      onStep: (step, hash) => {
        tracking[step === 'approve' ? 'approveTx' : 'burnTx'] = hash;
        show();
      },
    });
    const attested = waitForAttestation((url) => fetch(url), sourceDomain, burnTx, { intervalMs: 5000, timeoutMs: 30 * 60_000 }).then(
      () => {
        tracking.attested = true;
      },
      (error: unknown) => {
        tracking.attestationNote = error instanceof TypeError ? "Circle's attestation service did not answer this browser, so this step cannot be shown. Open the burn in the explorer. The arrival step still watches Stellar." : message(error);
      },
    );
    const arrived = waitForArrival(
      async () => (await scan(browserFetch, { rpcUrl: TESTNET_RPC, usdc: config.deployments.usdc, treasury: config.deployments.treasury.id, receiver: config.deployments.receiver.id, fromLedger: sequence })).deposits,
      { sourceDomain, payer: account, amount: call.amount, customerId },
      { intervalMs: 10_000, timeoutMs: 60 * 60_000 },
    ).then((found) => {
      if (found) tracking.arrivalTx = found.txHash;
      else tracking.undelivered = true;
    });
    await Promise.all([attested.then(show), arrived.then(show)]);
  } catch (error) {
    tracking.failed = { step: FAILURE_STEP(tracking), message: message(error) };
  }
  show();
  paying = false;
  refreshForm();
}

byId('pay').addEventListener('input', refreshForm);
byId('pay').addEventListener('submit', (event) => {
  event.preventDefault();
  void pay();
});
byId('connect').addEventListener('click', () => {
  const { ethereum } = window;
  if (!ethereum) {
    byId('wallet').textContent = NO_WALLET;
    return;
  }
  connect(ethereum).then(
    async (address) => {
      account = address;
      byId('wallet').textContent = `Connected: ${address}`;
      const warning = byId('contract-warning');
      warning.textContent = '';
      refreshForm();
      if (await isContract(ethereum, address).catch(() => false)) {
        warning.textContent = `Warning: ${address} is a contract. A refund is burned back to the paying address, so it would land at this contract and may be stuck. Pay from a plain account unless this contract can receive and move USDC.`;
      }
    },
    (error: unknown) => {
      byId('wallet').textContent = `The wallet did not connect: ${message(error)}`;
    },
  );
});
byId('wallet').textContent = window.ethereum ? 'A wallet is available. Connect it to pay.' : NO_WALLET;
control('connect', HTMLButtonElement).disabled = !window.ethereum;
refreshForm();
