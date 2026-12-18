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
import { NO_WALLET, PAY_NOTE, chainLabel, failureStep, issuedIds, planPayment, payAdvice, stepsOf, waitForArrival, walletAdvice, type StepView, type Tracking } from './pay-model.ts';
import { ICONS, icon } from './icons.ts';
import { browserFetch, byId, control, initTheme } from './shared.ts';
import { connect, isContract, useChain } from './wallet.ts';

const config = parseConfig(deploymentsJson, customersJson);
const MARKS: Record<string, string> = { e: '<svg class="mark" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="#627eea"/><path d="M10 3.5 6 10.2l4 2.3 4-2.3z" fill="#fff"/><path d="m6 11.2 4 5.3 4-5.3-4 2.3z" fill="#fff" opacity=".8"/></svg>', b: '<svg class="mark" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="#0052ff"/><path d="M10 15.5a5.5 5.5 0 1 1 5.4-6.5H8.2v1.9h7.2a5.5 5.5 0 0 1-5.4 4.6z" fill="#fff"/></svg>' };
const names = Object.keys(CHAINS) as ChainName[];
const chains = names.map((name, i) => `<label><input type="radio" name="chain" value="${name}"${i === 0 ? ' checked' : ''}>${MARKS[name.startsWith('base') ? 'b' : 'e'] ?? ''}${chainLabel(name)}</label>`).join('');
const customers = config.customers.map((c) => `<option value="${String(c.id)}">${escapeHtml(c.label)}</option>`).join('');

byId('app').innerHTML = `${ICONS}
<div class="co">
<section class="left" aria-label="Summary"><div class="lin">
<div class="bar-top"><a class="backb" href="./" aria-label="Back to the stray desk">${icon('back')}</a><span class="logo">${icon('down')}</span><span class="bn">Inflowtrace</span><span class="badge warn tm">${icon('flask')}Testnet</span></div>
<div><h1 class="label">Pay with Inflowtrace</h1><div class="big"><span id="big">1</span><small>USDC</small></div></div>
<details class="sum" id="sum"><summary>${icon('chev')}Details</summary><div class="lines">
<div class="line"><span>Top-up for</span><span id="for">Customer 7</span></div>
<div class="line"><span>Network</span><span>Stellar testnet</span></div>
<div class="line"><span>Arrives in</span><span>About 5 minutes</span></div>
<div class="line"><span>Issued customer ids</span><span>${issuedIds(config.deployments).join(', ')}</span></div>
</div>
<div class="lfoot"><span>Send test USDC from Ethereum Sepolia or Base Sepolia to a customer on Stellar. Your wallet signs. Nothing leaves this page except calls to the wallet, the public test networks and Circle's test attestation service.</span></div></details>
</div></section>
<main class="right" id="main" aria-label="Payment"><div class="rin">
<form id="pay" style="display:grid;gap:var(--s4)">
<button id="connect" class="wbtn" type="button">${icon('wallet')}Connect wallet</button>
<p id="wallet" class="hint"></p>
<p id="contract-warning" class="refused" aria-live="polite"></p>
<div class="div">Payment details</div>
<div class="fields">
<div class="fld"><label for="customer">Customer id</label><input id="customer" type="text" list="customers" value="7" inputmode="numeric" autocomplete="off"><datalist id="customers">${customers}</datalist></div>
<div class="fld"><label for="amount">Amount in USDC</label><input id="amount" type="text" value="1" inputmode="decimal" autocomplete="off"></div>
</div>
<fieldset class="fld" id="chain"><legend>Pay from</legend><div class="chain">${chains}</div></fieldset>
<p id="guard" class="guard" aria-live="polite"></p>
<button id="submit" class="pay" type="submit" disabled>Pay</button>
</form>
<div class="rec"><h2>Progress</h2>
<ol id="steps" class="steps"><li class="hint">Nothing sent yet.</li></ol></div>
${PAY_NOTE}
</div></main>
</div>`;
initTheme();
control('sum', HTMLDetailsElement).open = matchMedia('(min-width: 901px)').matches;

function field(id: string): string {
  if (id === 'chain') return document.querySelector<HTMLInputElement>('input[name="chain"]:checked')?.value ?? '';
  return control(id, HTMLInputElement).value;
}
let account: Address | undefined;
let paying = false;

const plan = () => planPayment({ chain: field('chain'), amount: field('amount'), customerId: field('customer') }, config);

function refreshForm(): void {
  byId('big').textContent = field('amount').trim() || '0';
  byId('for').textContent = `Customer ${field('customer').trim() || 'unknown'}`;
  const checked = plan();
  byId('guard').innerHTML = checked.ok
    ? '<span class="accepted">The guard accepts this payment.</span>'
    : [...checked.reasons.map((reason) => `<span class="refused">Refused: ${escapeHtml(reason)}</span>`), ...(checked.hint ? [`<span class="muted">${escapeHtml(checked.hint)}</span>`] : [])].join('<br>');
  control('submit', HTMLButtonElement).disabled = !checked.ok || account === undefined || paying;
}

function showSteps(steps: readonly StepView[]): void {
  byId('steps').innerHTML = steps
    .map((s) => `<li class="step ${s.state}"><span class="sd">${s.state === 'done' ? icon('check') : s.state === 'failed' ? icon('x') : ''}</span><span class="st"><b>${escapeHtml(s.label)}</b><span>${s.state}</span>${s.detail ? `<span>${escapeHtml(s.detail)}</span>` : ''}${s.url ? `<a href="${escapeHtml(s.url)}" target="_blank" rel="noreferrer">Open in the explorer</a>` : ''}</span></li>`)
    .join('');
}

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
    tracking.networkReady = true;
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
    tracking.failed = { step: failureStep(tracking), message: payAdvice(error, tracking) };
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
      byId('connect').outerHTML = `<div id="connect" class="wok">${icon('check')}Connected</div>`;
      const warning = byId('contract-warning');
      warning.textContent = '';
      refreshForm();
      if (await isContract(ethereum, address).catch(() => false)) {
        warning.textContent = `Warning: ${address} is a contract. A refund is burned back to the paying address, so it would land at this contract and may be stuck. Pay from a plain account unless this contract can receive and move USDC.`;
      }
    },
    (error: unknown) => {
      byId('wallet').textContent = walletAdvice(error, 'Connect wallet');
    },
  );
});
byId('wallet').textContent = window.ethereum ? 'A wallet is available. Connect it to pay.' : NO_WALLET;
control('connect', HTMLButtonElement).disabled = !window.ethereum;
refreshForm();
