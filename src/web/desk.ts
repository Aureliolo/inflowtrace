import './polyfill.ts';
import * as freighter from '@stellar/freighter-api';
import { rpc } from '@stellar/stellar-sdk';
import customersJson from '../../test/fixtures/demo/customers.json?raw';
import deploymentsJson from '../../docs/deployments.json?raw';
import approversJson from '../../docs/approvers.json?raw';
import snapshotJson from '../../docs/desk-snapshot.json?raw';
import { DESK_TITLE, deskBody, escapeHtml } from '../demo/page.ts';
import { parseConfig } from './config.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Decision } from '../recovery/decide.ts';
import { actionPanel, outcomeHtml, perform, type StrayAction } from './actions.ts';
import { arrange, loadDesk, snapshotDesk, statusLine, type DeskView } from './desk-model.ts';
import { connectApprover, walletLine, type Wallet } from './freighter.ts';
import { cachedLookup, irisLookup } from './iris.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { createSettler } from '../refund/stellar.ts';
import { simulationHtml, trialPanel, trySettlement } from './simulate.ts';
import type { StrayItem } from '../demo/page.ts';
import { NAV, browserFetch, byId, control, mountStyle } from './shared.ts';

mountStyle();
const config = parseConfig(deploymentsJson, customersJson);
const lookup = cachedLookup(irisLookup((url) => fetch(url)), sessionStorage);
const approvers = parseApprovers(approversJson);
const snapshot = parseDeposits(snapshotJson);
let approvals: Decision[] = [];
let current: DeskView | undefined;
let approvalsVersion = 0;
let wallet: Wallet | undefined;
let acting = false;
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
/** The buttons drawn now, by the id each carries. */
const actions = new Map<string, { action: StrayAction; item: StrayItem }>();

byId('app').innerHTML = `${NAV}
${DESK_TITLE}
<p>Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer.</p>
<p>A stray is a deposit that names no customer or the wrong one. The desk gives each stray a reason, likely owners and a refund or credit.</p>
<p>Press "Try this settlement" on an open stray to run the real treasury contract in a simulation, with no wallet. Or <a href="pay.html">pay from the pay page</a>.</p>
<p id="status" class="muted">Loading the recorded run.</p>
<p>Approver? <button id="connect" type="button">Connect Freighter</button> <span id="wallet-status" class="muted" aria-live="polite"></span></p>
<p id="action-result" aria-live="polite"></p>
<p><button id="refresh" type="button">Refresh</button></p>
<p><label>Approvals file written by the approve command for a stray shown here (read here, never uploaded)<input id="approvals" type="file" accept="application/json,.json"></label></p>
<p id="approvals-status" class="muted"></p>
<div id="desk"></div>`;

const register = (item: StrayItem) => (action: StrayAction): string => {
  const id = String(actions.size);
  actions.set(id, { action, item });
  return id;
};

function show(view: DeskView): void {
  byId('status').textContent = statusLine(view);
  actions.clear();
  byId('desk').innerHTML = deskBody(view.items, view.treasury, view.intro, (item) => trialPanel(item, register(item)) + actionPanel(item, wallet, register(item)));
}

function showWallet(): void {
  byId('wallet-status').textContent = walletLine(wallet);
}

async function connect(): Promise<void> {
  const button = control('connect', HTMLButtonElement);
  button.disabled = true;
  wallet = await connectApprover(freighter, approvers, TESTNET_PASSPHRASE);
  showWallet();
  if (current) show(current);
  button.disabled = false;
}

async function settle({ action, item }: { action: StrayAction; item: StrayItem }): Promise<void> {
  if (wallet?.status !== 'approver' || acting) return;
  acting = true;
  const result = byId('action-result');
  result.textContent = 'Waiting for Freighter. Check its window and sign the transaction.';
  for (const button of document.querySelectorAll('#desk button')) if (button instanceof HTMLButtonElement) button.disabled = true;
  const settler = createSettler({ server: new rpc.Server(TESTNET_RPC), signer: wallet.signer, networkPassphrase: TESTNET_PASSPHRASE, treasury: config.deployments.treasury.id });
  const outcome = await perform(action, item, settler);
  result.innerHTML = outcomeHtml(outcome);
  acting = false;
  await refresh();
}

async function tryIt({ action, item }: { action: StrayAction; item: StrayItem }, result: HTMLElement): Promise<void> {
  result.textContent = 'Simulating on the testnet. Nothing is sent.';
  const treasury = config.deployments.treasury.id;
  try {
    result.innerHTML = simulationHtml(await trySettlement(action, item, new rpc.Server(TESTNET_RPC), treasury, config.deployments.deployer, TESTNET_PASSPHRASE));
  } catch (error) {
    result.innerHTML = `<span class="bad">The simulation could not run: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
  }
}

async function refresh(): Promise<void> {
  const button = control('refresh', HTMLButtonElement);
  button.disabled = true;
  byId('status').textContent = 'Reading the testnet.';
  try {
    const version = approvalsVersion;
    if (!current) {
      current = await snapshotDesk(snapshot, config, { approvals, approvers, lookup });
      show(current);
    }
    const view = await loadDesk(browserFetch, config, undefined, { approvals, approvers, lookup }, snapshot);
    current = version === approvalsVersion ? view : { ...view, items: await arrange(view.deposits, config, { approvals, approvers, lookup }) };
    show(current);
  } catch (error) {
    byId('status').innerHTML = `<span class="bad">The desk could not read the testnet: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>${current ? ' The recorded run is shown.' : ''}`;
  }
  button.disabled = false;
}

async function loadApprovals(): Promise<void> {
  const file = control('approvals', HTMLInputElement).files?.[0];
  const note = byId('approvals-status');
  if (!file) return;
  try {
    approvals = parseApprovals(await file.text());
    approvalsVersion += 1;
    if (current) {
      current = { ...current, items: await arrange(current.deposits, config, { approvals, approvers, lookup }) };
      show(current);
    }
    note.textContent = `Read ${String(approvals.length)} approval records from ${file.name}. Each signature is checked here against the approvers list.`;
  } catch (error) {
    note.innerHTML = `<span class="bad">That is not an approvals file: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
  }
}

byId('approvals').addEventListener('change', () => void loadApprovals());
byId('refresh').addEventListener('click', () => void refresh());
byId('connect').addEventListener('click', () => void connect());
byId('desk').addEventListener('click', ({ target }) => {
  if (!(target instanceof HTMLButtonElement)) return;
  const trial = actions.get(target.dataset['try'] ?? '');
  const result = target.closest('article')?.querySelector<HTMLElement>('.trial');
  if (trial && result) void tryIt(trial, result);
  const entry = actions.get(target.dataset['action'] ?? '');
  if (entry) void settle(entry);
});
showWallet();
void refresh();
