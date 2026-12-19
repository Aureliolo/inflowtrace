import './polyfill.ts';
import * as freighter from '@stellar/freighter-api';
import { rpc } from '@stellar/stellar-sdk';
import customersJson from '../../test/fixtures/demo/customers.json?raw';
import deploymentsJson from '../../docs/deployments.json?raw';
import approversJson from '../../docs/approvers.json?raw';
import snapshotJson from '../../docs/desk-snapshot.json?raw';
import { escapeHtml, groupDesk, straySplit } from '../demo/page.ts';
import { parseConfig } from './config.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Decision } from '../recovery/decide.ts';
import { actionBanner, actionPanel, outcomeHtml, perform, type StrayAction } from './actions.ts';
import { approvalsNote, arrange, failureLine, loadDesk, relayerLine, HOSTED_RELAYER, snapshotDesk, statusLine, viewOf, type DeskView } from './desk-model.ts';
import { SANDBOX_HINT, connectApprover, walletHtml, type Wallet } from './freighter.ts';
import { ICONS, icon, type IconName } from './icons.ts';
import { cachedLookup, irisLookup } from './iris.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { createSettler } from '../refund/stellar.ts';
import { forgetChanged, simulationHtml, trialPanel, trialRuns, trySettlement } from './simulate.ts';
import type { StrayItem } from '../demo/page.ts';
import type { Deposit } from '../recovery/types.ts';
import { homeHtml, PERIODS, updatedText, type Period } from './home.ts';
import { customersHtml } from './customers.ts';
import { filterPayments, freshPayments, paymentRows, paymentsCsv, paymentsHtml, type PaymentRow, type PaymentsState, type PaymentStatus } from './payments.ts';
import { readTransit, type Transit } from './transit.ts';
import { evmReader, receiverBytes32 } from '../watch/reader.ts';
import { mountSandbox } from './sandbox.ts';
import { KIND_CHIPS, strayMatches, type StrayFilter } from './stray-filter.ts';
import { treasuryList } from './treasury.ts';
import { THEME_SWITCH, browserFetch, byId, control, initCopy, initExpand, initTheme } from './shared.ts';

const config = parseConfig(deploymentsJson, customersJson);
const lookup = cachedLookup(irisLookup((url) => fetch(url)), sessionStorage);
const approvers = parseApprovers(approversJson);
const snapshot = parseDeposits(snapshotJson);
let approvals: Decision[] = [];
let current: DeskView | undefined;
let approvalsVersion = 0;
let wallet: Wallet | undefined;
let noFreighter = false;
let acting = false;
let sandboxDeposits: readonly Deposit[] = [];
let transit: Transit | undefined;
let rows: readonly PaymentRow[] = [];
let shownAt = Math.floor(Date.now() / 1000);
let period: Period = '7d';
const paying: PaymentsState = { ...freshPayments };
const receiver = receiverBytes32(config.deployments.receiver.id);
const readers = { 'ethereum-sepolia': evmReader('ethereum-sepolia', receiver), 'base-sepolia': evmReader('base-sepolia', receiver) };
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const actions = new Map<string, { action: StrayAction; item: StrayItem }>();
const picked = new Map<string, { tx: string; detail: boolean }>();
const trials = new Map<string, string>();
const trialStates = new Map<string, string>();
const runs = trialRuns();
const phone = window.matchMedia('(max-width: 860px)');
const sandboxed = config.deployments.sandbox !== undefined;
const filter: StrayFilter & { kinds: Set<string> } = { query: '', kinds: new Set() };

const VIEWS: readonly (readonly [string, string, IconName])[] = [
  ['home', 'Home', 'home'],
  ['payments', 'Payments', 'card'],
  ['strays', 'Unmatched', 'alert'],
  ['customers', 'Customers', 'wallet'],
  ...(sandboxed ? [['sandbox', 'Sandbox', 'flask'] as const] : []),
  ['treasury', 'Treasury', 'gear'],
];
const counted = (id: string): string => (id === 'strays' ? `<span class="cnt" id="count-${id}"></span>` : '');
const { deployments } = config;

byId('app').innerHTML = `${ICONS}
<a class="skip" href="#main">Skip to content</a>
<div class="tb" role="region" aria-label="Test mode">${icon('flask')}Testnet. Test USDC only.</div>
<div class="app">
<aside class="side" id="side" aria-label="Sidebar"><div class="side-in">
<button class="btn icb sclose" type="button" id="menu-close" aria-label="Close menu">${icon('x')}</button>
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
<label class="search"><span class="sr">Search customers, transactions</span>${icon('search')}<input id="top-search" type="search" placeholder="Search customers, transactions" autocomplete="off"></label>
<span class="net" role="status"><span class="dot warn" id="net-dot"></span><span id="relayer">Loading live data from the testnet.</span></span>
<span class="sp"></span>
<span class="note wmsg" id="wallet-status" role="status"></span>
${sandboxed ? `<button class="btn tsend" type="button" data-go="sandbox" aria-label="Send test payment">${icon('flask')}<span class="tl">Send test payment</span></button>` : ''}
<button class="btn primary" type="button" id="connect" title="Connect a wallet to settle unmatched deposits as a listed approver. Nothing is sent without your signature.">${icon('wallet')}Connect wallet</button>
</header>
<main class="page" id="main">

<div data-view="home">
<div class="titlerow"><h1>Home</h1><span class="upd" id="updated"></span></div>
<div id="home"></div>
</div>

<div data-view="strays">
<div class="titlerow"><h1>Strays</h1><div class="acts"><span class="upd" id="status" role="status">Loading the recorded run.</span>
<button class="btn" type="button" id="refresh">${icon('refresh')}Refresh</button></div></div>
<details class="more"><summary>Suggestions only until a listed approver signs.</summary>${sandboxed ? `<p class="note">${SANDBOX_HINT}</p>` : ''}<p class="note">Treasury asset: USDC (Stellar testnet). Connect Freighter to settle a stray as a listed approver. An approver can also import an approvals file written by the approve command. It is read here and never uploaded.</p>
<label class="btn file" title="Import an approvals file written by the approve command. It is read here and never uploaded.">${icon('up')}Import approvals<input id="approvals" type="file" accept="application/json,.json" aria-label="Approvals file written by the approve command for a stray shown here (read here, never uploaded)"></label></details>
<p class="res" id="action-result" aria-live="polite"></p>
<p class="res" id="approvals-status"></p>
<div class="tools">
<label class="search"><span class="sr">Search customer or hash</span>${icon('search')}<input id="search" type="search" placeholder="Search customer or hash" autocomplete="off"></label>
<div class="chips" role="group" aria-label="Filter by suggestion">${KIND_CHIPS.map(([kind, label]) => `<button class="fchip" type="button" data-chip="${kind}" aria-pressed="false">${label}</button>`).join('')}</div>
</div>
<div class="tabs" role="tablist" aria-label="Strays">
<button type="button" role="tab" aria-selected="true" data-t="open">Open<span class="n" id="count-open">0</span></button>
<button type="button" role="tab" aria-selected="false" data-t="done">Settled<span class="n" id="count-done">0</span></button>
</div>
<p class="muted" id="strays-nomatch" hidden>No stray matches.</p>
<div id="desk">
<div data-tab="open" id="strays-open"><div class="skel"></div></div>
<div data-tab="done" id="strays-done" hidden></div>
</div>
</div>

<div data-view="payments">
<div class="titlerow"><h1>Payments</h1><div class="acts"><button class="btn" type="button" id="export">Export</button></div></div>
<div id="payments"></div>
</div>

<div data-view="customers">
<div class="titlerow"><h1>Customers</h1></div>
<div id="customers"></div>
</div>

${sandboxed ? '<div data-view="sandbox"><div class="titlerow"><h1>Sandbox</h1><span class="badge info">No wallet needed</span></div><div id="sandbox"></div></div>' : ''}

<div data-view="treasury">
<div class="titlerow"><h1>Treasury</h1></div>
${treasuryList(deployments, config.treasury)}
</div>

</main></div></div>`;
initTheme();
initCopy();
initExpand();

const register = (item: StrayItem) => (action: StrayAction): string => {
  const id = String(actions.size);
  actions.set(id, { action, item });
  return id;
};

let view = 'home';
function paint(): void {
  for (const section of document.querySelectorAll<HTMLElement>('[data-view]')) section.hidden = section.dataset['view'] !== view;
  for (const button of document.querySelectorAll<HTMLElement>('nav [data-go]')) button.toggleAttribute('aria-current', button.dataset['go'] === view);
  setMenu(false);
}
function setMenu(open: boolean): void {
  byId('side').classList.toggle('open', open);
  byId('menu').setAttribute('aria-expanded', String(open));
  if (open) byId('menu-close').focus();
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

function showList(split: Element): void {
  const id = split.parentElement?.id ?? '';
  pick(split, [...split.querySelectorAll('.row')].findIndex((r) => r.hasAttribute('aria-current')), false);
  picked.set(id, { tx: picked.get(id)?.tx ?? '', detail: false });
  split.querySelector<HTMLElement>('.row[aria-current]')?.focus();
}

const inDetail = (): boolean => (history.state as { stray?: boolean } | null)?.stray === true;

function applyFilter(): void {
  let empty = false;
  for (const pane of document.querySelectorAll<HTMLElement>('#desk [data-tab]')) {
    const split = pane.querySelector<HTMLElement>('.split');
    const rows = split ? [...split.querySelectorAll<HTMLElement>('.row')] : [];
    for (const row of rows) row.hidden = !strayMatches(row.dataset['search'] ?? '', row.dataset['kind'] ?? '', filter);
    const visible = rows.filter((row) => !row.hidden);
    if (split) {
      split.hidden = rows.length > 0 && visible.length === 0;
      if (visible.length > 0 && !visible.some((row) => row.hasAttribute('aria-current'))) pick(split, rows.findIndex((row) => !row.hidden), false);
    }
    byId(`count-${pane.dataset['tab'] ?? ''}`).textContent = String(visible.length);
    if (!pane.hidden && rows.length > 0 && visible.length === 0) empty = true;
  }
  byId('strays-nomatch').hidden = !empty;
}

function show(next: DeskView): void {
  const { open, done } = groupDesk(next.items);
  actions.clear();
  forgetChanged(trials, trialStates, next.items.filter((i): i is StrayItem => i.status === 'stray'));
  runs.keepOnly(trials);
  const panel = (item: StrayItem): string => actionPanel(item, wallet, register(item)) + trialPanel(item, register(item), trials);
  const banner = (item: StrayItem): string => actionBanner(item, wallet ?? (noFreighter ? { status: 'missing' } : undefined), sandboxed);
  byId('strays-open').innerHTML = straySplit(open, next.treasury, panel, 'No open strays.', banner);
  byId('strays-done').innerHTML = straySplit(done, next.treasury, panel, 'No settled strays.', banner);
  arrangeSplits();
  applyFilter();
  byId('count-strays').textContent = String(open.length);
  shownAt = Math.floor(Date.now() / 1000);
  rows = paymentRows(next.items, next.treasury, config.customers, transit, shownAt);
  showPayments();
  byId('customers').innerHTML = customersHtml(deployments, config.customers, rows);
  showHome();
  applySearch();
  byId('status').textContent = statusLine(next);
  showRelayer(next);
}

function showPayments(): void {
  paying.query = control('top-search', HTMLInputElement).value;
  byId('payments').innerHTML = paymentsHtml(rows, paying);
}

function showHome(): void {
  byId('home').innerHTML = homeHtml(rows, transit, shownAt, period);
  byId('updated').innerHTML = `${icon('clock')}${updatedText(shownAt)}`;
}

function applySearch(): void {
  const query = control('top-search', HTMLInputElement).value.trim().toLowerCase();
  for (const row of document.querySelectorAll<HTMLElement>('#customers tbody tr[data-search]')) {
    const match = (row.dataset['search'] ?? '').toLowerCase().includes(query);
    const detail = row.nextElementSibling;
    row.hidden = !match;
    if (detail instanceof HTMLElement) detail.hidden = !match || row.querySelector('.xb')?.getAttribute('aria-expanded') !== 'true';
  }
}

async function readSources(view: DeskView): Promise<void> {
  const known = new Set(view.deposits.flatMap((d) => d.chain?.cctp?.burnTx?.toLowerCase() ?? []));
  transit = await readTransit(readers, async (domain, tx) => known.has(tx.toLowerCase()) || (await lookup(domain, { transactionHash: tx }))?.destinationMintTxHash !== undefined);
  if (current) show(current);
}

function showRelayer(view: DeskView): void {
  setNet(view.recordedOnly ? 'warn' : 'ok', view.recordedOnly ? 'Loading live data. The recorded run is shown meanwhile.' : `Testnet live. ${relayerLine(view.deposits, Date.now(), [HOSTED_RELAYER], sandboxDeposits)}`);
}

function setNet(state: 'ok' | 'warn' | 'bad', text: string): void {
  byId('net-dot').className = `dot ${state}`;
  byId('relayer').textContent = text;
}

function showWallet(): void {
  byId('wallet-status').innerHTML = wallet ? walletHtml(wallet, sandboxed) : '';
  byId('connect').innerHTML = wallet?.status === 'approver' ? `${icon('wallet')}<span class="wtxt">${escapeHtml(wallet.name)}</span>` : `${icon('wallet')}Connect wallet`;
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
  const current = runs.start(tx);
  showTrial(tx, 'Simulating on the testnet. Nothing is sent.');
  const treasury = config.deployments.treasury.id;
  let html: string;
  try {
    html = simulationHtml(await trySettlement(action, item, new rpc.Server(TESTNET_RPC), treasury, config.deployments.deployer, TESTNET_PASSPHRASE));
  } catch (error) {
    html = `<span class="bad">The simulation could not run: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
  }
  if (current()) showTrial(tx, html);
}

async function refresh(): Promise<void> {
  const button = control('refresh', HTMLButtonElement);
  button.disabled = true;
  byId('status').textContent = 'Reading the testnet.';
  trials.clear();
  runs.clear();
  for (const element of document.querySelectorAll('.trial')) element.innerHTML = '';
  try {
    const version = approvalsVersion;
    if (!current) {
      current = await snapshotDesk(snapshot, config, { approvals, approvers, lookup });
      show(current);
    }
    const read = await loadDesk(browserFetch, config, undefined, { approvals, approvers, lookup }, snapshot);
    current = version === approvalsVersion ? read : { ...read, items: await arrange(read.deposits, config, { approvals, approvers, lookup }) };
    show(current);
    void readSources(current);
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
control('top-search', HTMLInputElement).addEventListener('input', () => {
  if (view !== 'payments' && view !== 'customers') go('payments', true);
  applySearch();
  paying.page = 0;
  showPayments();
});
byId('export').addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([paymentsCsv(filterPayments(rows, paying))], { type: 'text/csv' }));
  link.download = 'payments.csv';
  link.click();
  URL.revokeObjectURL(link.href);
});
byId('payments').addEventListener('click', ({ target }) => {
  const origin = target instanceof Element ? target : undefined;
  const status = origin?.closest<HTMLElement>('[data-pstatus]')?.dataset['pstatus'];
  const step = origin?.closest<HTMLElement>('[data-ppage]')?.dataset['ppage'];
  if (status !== undefined) {
    paying.status = paying.status === status ? undefined : (status as PaymentStatus);
    paying.page = 0;
  } else if (step !== undefined) paying.page += Number(step);
  else return;
  showPayments();
});
document.addEventListener('click', ({ target }) => {
  const choice = target instanceof Element ? target.closest<HTMLElement>('[data-per]')?.dataset['per'] : undefined;
  const next = PERIODS.find(([id]) => id === choice)?.[0];
  if (next) {
    period = next;
    showHome();
  }
});
byId('menu').addEventListener('click', () => { setMenu(!byId('side').classList.contains('open')); });
byId('menu-close').addEventListener('click', () => {
  setMenu(false);
  byId('menu').focus();
});
document.addEventListener('keydown', (event) => {
  if (!byId('side').classList.contains('open')) return;
  if (event.key === 'Escape') {
    setMenu(false);
    byId('menu').focus();
    return;
  }
  if (event.key !== 'Tab') return;
  const items = [...byId('side').querySelectorAll<HTMLElement>('button, a[href], input')].filter((element) => element.offsetParent !== null);
  const edge = items[event.shiftKey ? 0 : items.length - 1];
  if (document.activeElement === edge || !byId('side').contains(document.activeElement)) {
    event.preventDefault();
    items[event.shiftKey ? items.length - 1 : 0]?.focus();
  }
});
window.addEventListener('popstate', () => {
  if (!inDetail()) for (const split of document.querySelectorAll('#desk .split')) showList(split);
});
byId('desk').addEventListener('click', ({ target }) => {
  if (!(target instanceof HTMLElement)) return;
  const split = target.closest('.split');
  const row = target.closest<HTMLElement>('.row');
  if (split && row) {
    const index = Number(row.dataset['p']);
    pick(split, index, true);
    if (phone.matches) history[inDetail() ? 'replaceState' : 'pushState']({ stray: true }, '');
    picked.set(split.parentElement?.id ?? '', { tx: split.querySelectorAll<HTMLElement>('.det-wrap > article')[index]?.dataset['tx'] ?? '', detail: true });
    return;
  }
  if (split && target.closest('[data-back]')) {
    if (inDetail()) history.back();
    else showList(split);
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
freighter.isConnected().then((reply) => { noFreighter = !reply.isConnected; }, () => { noFreighter = true; }).finally(() => { if (current) show(current); });
if (sandboxed) mountSandbox(byId('sandbox'), config, lookup, (deposits) => {
  sandboxDeposits = deposits;
  if (current) showRelayer(current);
});
