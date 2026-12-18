import './polyfill.ts';
import * as freighter from '@stellar/freighter-api';
import { rpc } from '@stellar/stellar-sdk';
import customersJson from '../../test/fixtures/demo/customers.json?raw';
import deploymentsJson from '../../docs/deployments.json?raw';
import approversJson from '../../docs/approvers.json?raw';
import snapshotJson from '../../docs/desk-snapshot.json?raw';
import { escapeHtml, groupDesk, ownTable, paidTable, straySplit } from '../demo/page.ts';
import { parseConfig } from './config.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Decision } from '../recovery/decide.ts';
import { actionPanel, outcomeHtml, perform, type StrayAction } from './actions.ts';
import { approvalsNote, arrange, failureLine, loadDesk, relayerLine, snapshotDesk, statusLine, viewOf, type DeskView } from './desk-model.ts';
import { connectApprover, walletLine, type Wallet } from './freighter.ts';
import { ICONS, icon, type IconName } from './icons.ts';
import { cachedLookup, irisLookup } from './iris.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { createSettler } from '../refund/stellar.ts';
import { simulationHtml, trialPanel, trySettlement } from './simulate.ts';
import type { StrayItem } from '../demo/page.ts';
import type { Deposit } from '../recovery/types.ts';
import { homeStats } from './home.ts';
import { mountSandbox } from './sandbox.ts';
import { KIND_CHIPS, strayMatches, type StrayFilter } from './stray-filter.ts';
import { treasuryList } from './treasury.ts';
import { THEME_SWITCH, browserFetch, byId, control, initTheme } from './shared.ts';

const config = parseConfig(deploymentsJson, customersJson);
const lookup = cachedLookup(irisLookup((url) => fetch(url)), sessionStorage);
const approvers = parseApprovers(approversJson);
const snapshot = parseDeposits(snapshotJson);
let approvals: Decision[] = [];
let current: DeskView | undefined;
let approvalsVersion = 0;
let wallet: Wallet | undefined;
let acting = false;
let sandboxDeposits: readonly Deposit[] = [];
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const actions = new Map<string, { action: StrayAction; item: StrayItem }>();
const picked = new Map<string, { tx: string; detail: boolean }>();
const trials = new Map<string, string>();
const sandboxed = config.deployments.sandbox !== undefined;
const relayers = [config.deployments.deployer, ...(config.deployments.sandbox ? [config.deployments.sandbox.deployer] : [])];
const filter: StrayFilter & { kinds: Set<string> } = { query: '', kinds: new Set() };

const VIEWS: readonly (readonly [string, string, IconName])[] = [
  ['home', 'Home', 'home'],
  ['strays', 'Strays', 'alert'],
  ['payments', 'Payments', 'card'],
  ...(sandboxed ? [['sandbox', 'Sandbox', 'flask'] as const] : []),
  ['treasury', 'Treasury', 'gear'],
];
const counted = (id: string): string => (id === 'strays' || id === 'payments' ? `<span class="cnt" id="count-${id}"></span>` : '');
const { deployments } = config;

byId('app').innerHTML = `${ICONS}
<a class="skip" href="#main">Skip to content</a>
<div class="tb" role="region" aria-label="Test mode">${icon('flask')}Testnet. Test USDC only.</div>
<div class="app">
<aside class="side" id="side" aria-label="Sidebar"><div class="side-in">
<div class="acct"><span class="logo">${icon('down')}</span><span>Inflowtrace<small>Treasury</small></span></div>
<nav class="menu" aria-label="Main">
${VIEWS.map(([id, label, glyph]) => `<button type="button" data-go="${id}">${icon(glyph)}${label}${counted(id)}</button>`).join('\n')}
<h4>Public</h4>
<a href="pay.html">${icon('ext')}Pay page</a>
</nav>
${THEME_SWITCH}
</div></aside>
<div class="main">
<header class="top">
<button class="btn icb mbtn" type="button" id="menu" aria-expanded="false" aria-controls="side" aria-label="Menu">${icon('menu')}</button>
<span class="net" role="status"><span class="dot warn" id="net-dot"></span><span id="relayer">Loading live data from the testnet.</span></span>
<span class="sp"></span>
<button class="btn primary" type="button" id="connect" title="Connect Freighter to settle strays as a listed approver. Nothing is sent without your signature.">${icon('wallet')}Connect Freighter</button>
</header>
<main class="page" id="main">

<div data-view="home">
<div class="titlerow"><h1>Home</h1></div>
<p class="intro">Inflowtrace makes sure USDC sent to Stellar from another chain reaches the right customer. A stray is a deposit that names no customer or the wrong one, and the desk gives each stray a reason, likely owners and a refund or credit. Open a stray to try its settlement in a simulation with no wallet${sandboxed ? ', or use the <a href="#sandbox" data-go="sandbox">Sandbox</a> to settle one for real' : ''}. To pay in, use the <a href="pay.html">pay page</a>.</p>
<div id="home"></div>
</div>

<div data-view="strays">
<div class="titlerow"><h1>Strays</h1><div class="acts"><span class="upd" id="status" role="status">Loading the recorded run.</span>
<button class="btn" type="button" id="refresh">${icon('refresh')}Refresh</button>
<label class="btn file" title="Import an approvals file written by the approve command. It is read here and never uploaded.">${icon('up')}Import approvals<input id="approvals" type="file" accept="application/json,.json" aria-label="Approvals file written by the approve command for a stray shown here (read here, never uploaded)"></label></div></div>
<details class="more"><summary>Suggestions only until a listed approver signs.</summary><p class="note">Treasury asset: USDC (Stellar testnet). Import an approvals file written by the approve command. It is read here and never uploaded. Connect Freighter to settle a stray as a listed approver.</p></details>
<p class="note" id="wallet-status" aria-live="polite"></p>
<p class="res" id="action-result" aria-live="polite"></p>
<p class="res" id="approvals-status"></p>
<div class="tools">
<label class="search"><span class="sr">Search customer or hash</span>${icon('search')}<input id="search" type="search" placeholder="Search customer or hash" autocomplete="off"></label>
<div class="chips" role="group" aria-label="Filter by suggestion">${KIND_CHIPS.map(([kind, label]) => `<button class="fchip" type="button" data-chip="${kind}" aria-pressed="false">${label}</button>`).join('')}</div>
</div>
<p class="muted" id="strays-nomatch" hidden>No stray matches.</p>
<div class="tabs" role="tablist" aria-label="Strays">
<button type="button" role="tab" aria-selected="true" data-t="open">Open<span class="n" id="count-open">0</span></button>
<button type="button" role="tab" aria-selected="false" data-t="done">Settled<span class="n" id="count-done">0</span></button>
</div>
<div id="desk">
<div data-tab="open" id="strays-open"><div class="skel"></div></div>
<div data-tab="done" id="strays-done" hidden></div>
</div>
</div>

<div data-view="payments">
<div class="titlerow"><h1>Payments</h1></div>
<div id="payments"></div>
</div>

${sandboxed ? '<div data-view="sandbox"><div class="titlerow"><h1>Sandbox</h1><span class="badge info">No wallet needed</span></div><div id="sandbox"></div></div>' : ''}

<div data-view="treasury">
<div class="titlerow"><h1>Treasury</h1></div>
<div class="panel">${treasuryList(deployments, config.treasury, TESTNET_PASSPHRASE)}</div>
</div>

</main></div></div>`;
initTheme();

const register = (item: StrayItem) => (action: StrayAction): string => {
  const id = String(actions.size);
  actions.set(id, { action, item });
  return id;
};

let view = 'home';
function paint(): void {
  for (const section of document.querySelectorAll<HTMLElement>('[data-view]')) section.hidden = section.dataset['view'] !== view;
  for (const button of document.querySelectorAll<HTMLElement>('nav [data-go]')) button.toggleAttribute('aria-current', button.dataset['go'] === view);
  byId('side').classList.remove('open');
  byId('menu').setAttribute('aria-expanded', 'false');
}
function go(next: string, push = false): void {
  view = viewOf(next, VIEWS.map(([id]) => id));
  paint();
  if (location.hash !== `#${view}`) history[push ? 'pushState' : 'replaceState'](null, '', `#${view}`);
}

function pick(split: Element, index: number, detail: boolean): void {
  split.querySelectorAll('.row').forEach((row, i) => row.toggleAttribute('aria-current', i === index));
  split.querySelectorAll('.det-wrap > article').forEach((article, i) => article.toggleAttribute('hidden', i !== index));
  split.setAttribute('data-m', detail ? 'detail' : 'list');
}

function arrangeSplits(): void {
  for (const split of document.querySelectorAll('.split')) {
    const id = split.parentElement?.id ?? '';
    const before = picked.get(id);
    const rows = [...split.querySelectorAll<HTMLElement>('.det-wrap > article')];
    const found = rows.findIndex((article) => article.dataset['tx'] === before?.tx);
    pick(split, Math.max(found, 0), found >= 0 && before?.detail === true);
  }
}

function applyFilter(): void {
  let shown = 0;
  let total = 0;
  for (const split of document.querySelectorAll<HTMLElement>('#desk .split')) {
    const rows = [...split.querySelectorAll<HTMLElement>('.row')];
    const articles = [...split.querySelectorAll<HTMLElement>('.det-wrap > article')];
    rows.forEach((row, i) => { row.hidden = !strayMatches(`${row.textContent} ${articles[i]?.textContent ?? ''}`, row.dataset['kind'] ?? '', filter); });
    const visible = rows.filter((row) => !row.hidden);
    split.hidden = visible.length === 0;
    if (!split.hidden && split.closest('[data-tab]:not([hidden])')) shown += visible.length;
    if (split.closest('[data-tab]:not([hidden])')) total += rows.length;
    if (visible.length > 0 && !visible.some((row) => row.hasAttribute('aria-current'))) pick(split, rows.findIndex((row) => !row.hidden), false);
  }
  byId('strays-nomatch').hidden = total === 0 || shown > 0;
}

function show(next: DeskView): void {
  const { paid, own, open, done } = groupDesk(next.items);
  actions.clear();
  const panel = (item: StrayItem): string => trialPanel(item, register(item), trials, sandboxed) + actionPanel(item, wallet, register(item));
  byId('strays-open').innerHTML = straySplit(open, next.treasury, panel, 'No open strays.');
  byId('strays-done').innerHTML = straySplit(done, next.treasury, panel, 'No settled strays.');
  arrangeSplits();
  applyFilter();
  byId('count-open').textContent = String(open.length);
  byId('count-done').textContent = String(done.length);
  byId('count-strays').textContent = String(open.length);
  byId('count-payments').textContent = String(paid.length);
  byId('payments').innerHTML = `${paidTable(paid)}\n${ownTable(own)}`;
  byId('home').innerHTML = `${homeStats(next.items, next.treasury)}
<div class="todo">${open.length ? `${icon('alert')}<span><b>${String(open.length)} ${open.length === 1 ? 'stray needs' : 'strays need'} review</b></span><button class="btn" type="button" data-go="strays">Review strays</button>` : `${icon('check')}<span><b>No open strays</b></span>`}</div>`;
  byId('status').textContent = statusLine(next);
  showRelayer(next);
}

function showRelayer(view: DeskView): void {
  setNet(view.recordedOnly ? 'warn' : 'ok', view.recordedOnly ? 'Loading live data. The recorded run is shown meanwhile.' : `Testnet live. ${relayerLine(view.deposits, Date.now(), relayers, sandboxDeposits)}`);
}

function setNet(state: 'ok' | 'warn' | 'bad', text: string): void {
  byId('net-dot').className = `dot ${state}`;
  byId('relayer').textContent = text;
}

function showWallet(): void {
  byId('wallet-status').textContent = walletLine(wallet);
  byId('connect').innerHTML = wallet?.status === 'approver' ? `${icon('wallet')}<span class="wtxt">${escapeHtml(wallet.name)}</span>` : `${icon('wallet')}Connect Freighter`;
}

async function connect(): Promise<void> {
  const button = control('connect', HTMLButtonElement);
  button.disabled = true;
  wallet = await connectApprover(freighter, approvers, TESTNET_PASSPHRASE);
  showWallet();
  go('strays', true);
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

function showTrial(tx: string, html: string): void {
  trials.set(tx, html);
  for (const element of document.querySelectorAll<HTMLElement>('.trial')) if (element.dataset['tx'] === tx) element.innerHTML = html;
}

async function tryIt({ action, item }: { action: StrayAction; item: StrayItem }): Promise<void> {
  const tx = item.deposit.txHash;
  showTrial(tx, 'Simulating on the testnet. Nothing is sent.');
  const treasury = config.deployments.treasury.id;
  try {
    showTrial(tx, simulationHtml(await trySettlement(action, item, new rpc.Server(TESTNET_RPC), treasury, config.deployments.deployer, TESTNET_PASSPHRASE)));
  } catch (error) {
    showTrial(tx, `<span class="bad">The simulation could not run: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`);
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
    const read = await loadDesk(browserFetch, config, undefined, { approvals, approvers, lookup }, snapshot);
    current = version === approvalsVersion ? read : { ...read, items: await arrange(read.deposits, config, { approvals, approvers, lookup }) };
    show(current);
  } catch {
    byId('status').innerHTML = `<span class="bad">${failureLine(current !== undefined)}</span>`;
    setNet('bad', 'Testnet unreachable.');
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
    const before = current?.items ?? [];
    if (current) {
      current = { ...current, items: await arrange(current.deposits, config, { approvals, approvers, lookup }) };
      show(current);
    }
    note.textContent = approvalsNote(file.name, approvals, before, current?.items ?? []);
  } catch (error) {
    note.innerHTML = `<span class="bad">That is not an approvals file: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
  }
}

byId('approvals').addEventListener('change', () => void loadApprovals());
byId('refresh').addEventListener('click', () => void refresh());
control('search', HTMLInputElement).addEventListener('input', ({ target }) => {
  filter.query = target instanceof HTMLInputElement ? target.value : '';
  applyFilter();
});
for (const chip of document.querySelectorAll<HTMLElement>('[data-chip]')) {
  chip.addEventListener('click', () => {
    const kind = chip.dataset['chip'] ?? '';
    const on = !filter.kinds.delete(kind);
    if (on) filter.kinds.add(kind);
    chip.setAttribute('aria-pressed', String(on));
    applyFilter();
  });
}
byId('connect').addEventListener('click', () => void connect());
byId('menu').addEventListener('click', () => {
  const open = !byId('side').classList.contains('open');
  byId('side').classList.toggle('open', open);
  byId('menu').setAttribute('aria-expanded', String(open));
});
byId('desk').addEventListener('click', ({ target }) => {
  if (!(target instanceof HTMLElement)) return;
  const split = target.closest('.split');
  const row = target.closest<HTMLElement>('.row');
  if (split && row) {
    const index = Number(row.dataset['p']);
    pick(split, index, true);
    picked.set(split.parentElement?.id ?? '', { tx: split.querySelectorAll<HTMLElement>('.det-wrap > article')[index]?.dataset['tx'] ?? '', detail: true });
    return;
  }
  if (split && target.closest('[data-back]')) {
    const id = split.parentElement?.id ?? '';
    pick(split, [...split.querySelectorAll('.row')].findIndex((r) => r.hasAttribute('aria-current')), false);
    picked.set(id, { tx: picked.get(id)?.tx ?? '', detail: false });
    split.querySelector<HTMLElement>('.row[aria-current]')?.focus();
    return;
  }
  if (!(target instanceof HTMLButtonElement)) return;
  const trial = actions.get(target.dataset['try'] ?? '');
  if (trial) void tryIt(trial);
  const entry = actions.get(target.dataset['action'] ?? '');
  if (entry) void settle(entry);
});
for (const tab of document.querySelectorAll<HTMLElement>('[data-t]')) {
  tab.addEventListener('click', () => {
    for (const other of document.querySelectorAll<HTMLElement>('[data-t]')) other.setAttribute('aria-selected', String(other === tab));
    for (const panel of document.querySelectorAll<HTMLElement>('[data-tab]')) panel.hidden = panel.dataset['tab'] !== tab.dataset['t'];
    applyFilter();
  });
}
document.addEventListener('click', (event) => {
  const { target } = event;
  const go_ = target instanceof Element ? target.closest<HTMLElement>('[data-go]') : null;
  if (go_?.dataset['go']) {
    event.preventDefault();
    go(go_.dataset['go'], true);
  }
});
window.addEventListener('hashchange', () => {
  go(location.hash.slice(1));
});
go(location.hash.slice(1) || 'home');
showWallet();
void refresh();
if (sandboxed) mountSandbox(byId('sandbox'), config, lookup, (deposits) => {
  sandboxDeposits = deposits;
  if (current) showRelayer(current);
});
