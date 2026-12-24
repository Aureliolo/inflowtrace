import './polyfill.ts';
import * as freighter from '@stellar/freighter-api';
import { rpc } from '@stellar/stellar-sdk';
import customersJson from '../../data/customers.json?raw';
import deploymentsJson from '../../data/deployments.json?raw';
import approversJson from '../../data/approvers.json?raw';
import { approverOf } from '../deploy/record.ts';
import snapshotJson from '../../data/desk-snapshot.json?raw';
import { escapeHtml, groupDesk } from '../demo/page.ts';
import { parseConfig } from './config.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Decision } from '../recovery/decide.ts';
import {
  LAPSED_HTML,
  SENT_HOLD_SECONDS,
  approvalImportHtml,
  outcomeHtml,
  perform,
  releaseSent,
  type StrayAction,
} from './actions.ts';
import { linkedClaim, readDeskClaim } from './claim-reader.ts';
import {
  approvalsNote,
  arrange,
  failureLine,
  isSaved,
  keepDesk,
  loadDesk,
  recordedAt,
  recordedNotice,
  savedDesk,
  savedNote,
  staleNotice,
  snapshotDesk,
  statusLine,
  viewOf,
  type DeskView,
} from './desk-model.ts';
import { connectApprover, connectButton, walletHtml, type Wallet } from './freighter.ts';
import { ICONS, icon, type IconName } from './icons.ts';
import { arrivedVia, cachedLookup, irisLookup, pacedFetch } from './iris.ts';
import { readBalance } from '../scan/balance.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { createSettler } from '../refund/stellar.ts';
import { forgetChanged, simulationHtml, trialRuns, trySettlement } from './simulate.ts';
import type { StrayItem } from '../demo/page.ts';
import { homeHtml, homeLoadingHtml, introHtml, PERIODS, TRY_KEY, updatedText, type Mine, type Period } from './home.ts';
import { customersHtml, mountPayLink, payLinkButton } from './customers.ts';
import {
  exportWarning,
  filterPayments,
  freshPayments,
  paymentRows,
  paymentsCsv,
  resolvedCsv,
  paymentsHtml,
  bookedTreasuries,
  settlingApprover,
  settlingTreasury,
  totals,
  type ChainBalance,
  type PaymentRow,
  type PaymentsState,
} from './payments.ts';
import { idQuery, rangeOf, searchChipHtml, type Picks } from './filters.ts';
import { readTransit, sourceTransport, type Transit } from './transit.ts';
import { evmReader, receiverBytes32, type TimedReader } from '../watch/reader.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { mountMemos } from './memos.ts';
import { mountSandbox } from './sandbox.ts';
import {
  depositHash,
  keyOf,
  linkedTx,
  openView,
  resolvedTable,
  straysCsv,
  visibleOpen,
  type Panel,
} from './stray-rows.ts';
import { treasuryList } from './treasury.ts';
import {
  THEME_SWITCH,
  rpcFetch,
  byId,
  debounce,
  irisFetch,
  control,
  initCopy,
  initExpand,
  initTheme,
  listLoadingHtml,
} from './shared.ts';

const config = parseConfig(deploymentsJson, customersJson);
const lookup = cachedLookup(irisLookup(pacedFetch(irisFetch)), localStorage);
const approvers = parseApprovers(approversJson);
const snapshot = parseDeposits(snapshotJson);
let approvals: Decision[] = [];
let current: DeskView | undefined;
let failed = false;
let sandboxRefresh: (() => Promise<void>) | undefined;
let approvalsVersion = 0;
let wallet: Wallet | undefined;
let noFreighter: boolean | undefined;
let acting = false;
let transit: Transit | undefined;
let rows: readonly PaymentRow[] = [];
let mine: Mine | undefined;
let shownAt = Math.floor(Date.now() / 1000);
let readAt = shownAt;
let period: Period = '7d';
const paying: PaymentsState = { ...freshPayments, picks: {} };
const strayPicks: Picks = {};
const receiver = receiverBytes32(config.deployments.receiver.id);
const readers = Object.fromEntries(
  (Object.keys(CHAINS) as ChainName[]).map((name) => [
    name,
    evmReader(name, receiver, { transport: sourceTransport(name) }),
  ]),
) as Record<ChainName, TimedReader>;
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const actions = new Map<string, { action: StrayAction; item: StrayItem }>();
const picked = new Map<string, { tx: string; detail: boolean }>();
const trials = new Map<string, string>();
const trialStates = new Map<string, string>();
const runs = trialRuns();
const phone = window.matchMedia('(max-width: 860px)');
const sandboxed = config.deployments.sandbox !== undefined;
const chosen = new Map<string, string>();
const refused = new Set<string>();
const sent = new Map<string, number>();
let resultTx: string | undefined;
const TOAST_MS = 12_000;
let toastTimer: number | undefined;

const VIEWS: readonly (readonly [string, string, IconName])[] = [
  ['home', 'Home', 'home'],
  ['payments', 'Payments', 'card'],
  ['unmatched', 'Unmatched', 'alert'],
  ['memos', 'Missing memos', 'search'],
  ['customers', 'Customers', 'wallet'],
  ...(sandboxed ? [['sandbox', 'Test mode', 'flask'] as const] : []),
  ['treasury', 'Treasury', 'vault'],
];
const counted = (id: string): string => (id === 'unmatched' ? `<span class="cnt" id="count-${id}"></span>` : '');
const { deployments } = config;

byId('app').innerHTML =
  `${ICONS}
<a class="skip" href="#main">Skip to content</a>
<div class="tb" id="net" role="region" aria-label="Network"></div>
<div class="app">
<aside class="side" id="side" aria-label="Sidebar"><div class="side-in">
<button class="btn icb sclose" type="button" id="menu-close" aria-label="Close menu">${icon('x')}</button>
<div class="acct"><span class="logo">${icon('down')}</span><span>Inflowtrace<small>Demo business</small></span>` +
  `</div>
<nav class="menu" aria-label="Main">
` +
  VIEWS.map(
    ([id, label, glyph]) => `<button type="button" data-go="${id}">${icon(glyph)}${label}${counted(id)}</button>`,
  ).join('\n') +
  `
<h4>Public</h4>
<a href="pay.html?id=43&amp;amount=2">${icon('card')}Pay page</a>
<a href="deposit.html">${icon('search')}Find a deposit</a>
</nav>
${THEME_SWITCH}
</div>` +
  `</aside>
<div class="main">
<header class="top">
<button class="btn icb mbtn" type="button" id="menu" aria-expanded="false" aria-controls="side" ` +
  `aria-label="Menu">${icon('menu')}</button>
<a class="brand" href="#home" data-go="home"><span class="logo">${icon('down')}</span><span class="bn">Inflowtrace</span></a>
<button class="btn icb sbtn" type="button" id="search-open" aria-label="Search" aria-expanded="false">` +
  `${icon('search')}</button>
<label class="search"><span class="sr">Search customers, transactions</span>${icon('search')}` +
  `<input id="top-search" type="search" placeholder="Search customers, transactions" autocomplete="off"></label>
<span class="sp"></span>
` +
  (sandboxed
    ? `<button class="btn tsend" type="button" aria-label="Send test payment">${icon('flask')}<span class="tl">Send test<span class="tx"> payment</span></span></button>`
    : '') +
  `
<span class="wal" id="wal">${connectButton(undefined, undefined)}</span>
</header>
<main class="page" id="main">

<div data-view="home">
<div class="titlerow"><h1>Home</h1><span class="upd" id="updated" data-upd></span>` +
  `</div>
${introHtml(sandboxed)}
<div class="res warn offline" data-offline role="status"></div>
<div id="home-body">${homeLoadingHtml()}</div>
</div>

<div data-view="unmatched">
<div class="titlerow"><h1>Unmatched</h1><div class="acts">` +
  `<span class="upd" id="status" role="status">Reading the testnet.</span>
${approvalImportHtml()}<button class="btn" type="button" id="export-strays">${icon('out')}Export CSV</button></div></div>
<p class="res info" id="link-note" role="status"></p>
<p class="res" id="action-result" aria-live="polite"></p>
<p class="res" id="approvals-status"></p>
<div class="res warn offline" data-offline role="status"></div>
<div class="tabs" role="tablist" aria-label="Unmatched">
<button type="button" role="tab" aria-selected="true" data-t="open">Open<span class="n" id="count-open"></span>` +
  `</button>
<button type="button" role="tab" aria-selected="false" data-t="done">Resolved<span class="n" id="count-done">` +
  `</span></button>
</div>
<div id="desk">
<div data-tab="open" id="strays-open">${listLoadingHtml()}</div>
<div data-tab="done" id="strays-done" hidden></div>
</div>
</div>

<div data-view="payments">
<div class="titlerow"><h1>Payments</h1><div class="acts"><span class="upd" data-upd></span>` +
  `${payLinkButton()}<button class="btn" type="button" id="export">` +
  `${icon('out')}Export</button></div></div>
<div class="res warn offline" data-offline role="status"></div>
<div id="payments-body">${listLoadingHtml()}</div>
</div>

<div data-view="memos"></div>

<div data-view="customers">
<div class="titlerow"><h1>Customers</h1><div class="acts"><span class="upd" data-upd></span>` +
  `${payLinkButton()}</div></div>
<div class="res warn offline" data-offline role="status"></div>
<div data-search-chip></div>
<div id="customers-body">${listLoadingHtml()}</div>
</div>

` +
  (sandboxed
    ? `<div data-view="sandbox"><div class="titlerow"><h1>Test mode</h1></div><div id="sandbox-body"></div></div>`
    : '') +
  `

<div data-view="treasury">
<div class="titlerow"><h1>Treasury</h1><span class="upd" data-upd></span></div>
<div class="res warn offline" data-offline role="status"></div>
<div id="treasury-body">${listLoadingHtml()}</div>
</div>

</main></div>
<div class="toast" id="wallet-status" role="status"></div></div>`;
initTheme();
initCopy();
initExpand();
mountPayLink(config);

const register =
  (item: StrayItem) =>
  (action: StrayAction): string => {
    const id = String(actions.size);
    actions.set(id, { action, item });
    return id;
  };

const TESTNET = `${icon('flask')}Testnet. Test USDC only.`;
const MAINNET = `${icon('search')}Reads public Stellar mainnet. Sends nothing.`;

let view = 'home';
let memosMounted = false;
function paint(): void {
  document.title = `${VIEWS.find(([id]) => id === view)?.[1] ?? 'Home'} - Inflowtrace desk`;
  for (const section of document.querySelectorAll<HTMLElement>('[data-view]'))
    section.hidden = section.dataset['view'] !== view;
  for (const button of document.querySelectorAll<HTMLElement>('nav [data-go]'))
    button.toggleAttribute('aria-current', button.dataset['go'] === view);
  byId('wal').hidden = view !== 'unmatched';
  const memos = view === 'memos';
  byId('net').innerHTML = memos ? MAINNET : TESTNET;
  const send = document.querySelector<HTMLElement>('.tsend');
  if (send) send.hidden = memos;
  if (memos && !memosMounted) {
    memosMounted = true;
    const section = document.querySelector<HTMLElement>('[data-view="memos"]');
    if (section) mountMemos(section);
  }
  setMenu(false);
}
function setMenu(open: boolean): void {
  const wasOpen = byId('side').classList.contains('open');
  byId('side').classList.toggle('open', open);
  byId('menu').setAttribute('aria-expanded', String(open));
  if (open) byId('menu-close').focus();
  else if (wasOpen) byId('menu').focus();
}
function go(next: string, push = false): void {
  const before = view;
  view = viewOf(
    next.split('/')[0] ?? '',
    VIEWS.map(([id]) => id),
  );
  paint();
  if (view !== before) window.scrollTo(0, 0);
  if (view !== before && view !== 'payments' && view !== 'customers') clearSearch();
  forgetLink();
  const tx = view === 'unmatched' ? linkedTx(`#${next}`) : undefined;
  const address = tx === undefined ? `#${view}` : depositHash(tx);
  if (location.hash !== address) history[push ? 'pushState' : 'replaceState'](null, '', address);
}

let wanted: string | undefined;
let wantedClaim: string | undefined;
let claimTurn = 0;

function forgetLink(): void {
  wanted = undefined;
  wantedClaim = undefined;
  claimTurn += 1;
  byId('link-note').textContent = '';
}

function arrive(hash: string): void {
  const claim = linkedClaim(hash);
  go(claim === undefined ? hash.slice(1) : 'unmatched');
  wanted = linkedTx(location.hash);
  wantedClaim = claim;
  showLinked();
}

async function showClaim(): Promise<void> {
  const code = wantedClaim;
  if (code === undefined || current === undefined) return;
  wantedClaim = undefined;
  const answered = failed || !isSaved(current);
  const turn = claimTurn;
  const read = await readDeskClaim(code, current.deposits, lookup);
  if (turn !== claimTurn) return;
  if (read.tx !== undefined) openDeposit(read.tx);
  else if (!answered) wantedClaim = code;
  if (read.tx !== undefined || answered) byId('link-note').textContent = read.text;
}

function showLinked(): void {
  void showClaim();
  const tx = wanted;
  if (tx === undefined || current === undefined) return;
  wanted = undefined;
  const answered = failed || !isSaved(current);
  const found = openDeposit(tx);
  wanted = answered ? undefined : tx;
  if (answered && !found) byId('link-note').textContent = 'The deposit in this link is not in the list.';
}

function addressDeposit(tx: string): void {
  if (!phone.matches) history.replaceState(null, '', depositHash(tx));
  else history[inDetail() ? 'replaceState' : 'pushState']({ stray: true }, '', depositHash(tx));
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
  pick(
    split,
    [...split.querySelectorAll('.row')].findIndex((r) => r.hasAttribute('aria-current')),
    false,
  );
  picked.set(id, { tx: picked.get(id)?.tx ?? '', detail: false });
  split.querySelector<HTMLElement>('.row[aria-current]')?.focus();
}

const inDetail = (): boolean => (history.state as { stray?: boolean } | null)?.stray === true;

function show(next: DeskView): void {
  const { paid, open, done } = groupDesk(next.items);
  actions.clear();
  forgetChanged(
    trials,
    trialStates,
    next.items.filter((i): i is StrayItem => i.status === 'stray'),
  );
  runs.keepOnly(trials);
  const panel: Panel = {
    treasury: next.treasury,
    earlier: [...paid, ...done],
    customers: config.customers,
    wallet: wallet ?? (noFreighter ? { status: 'missing' } : undefined),
    chosen,
    refused,
    sent,
    trials,
    register,
    approverFor: (item) => settlingApprover(item.deposit, config.deployments),
    ...(sandboxed && { sandbox: true }),
    ...(isSaved(next) && { saved: true }),
  };
  byId('strays-open').innerHTML = openView(open, panel, strayPicks, shownAt);
  byId('strays-done').innerHTML = resolvedTable(
    done,
    next.treasury,
    config.customers,
    approvers,
    linkedTx(location.hash),
  );
  arrangeSplits();
  byId('count-open').textContent = String(visibleOpen(open, strayPicks, shownAt).length);
  byId('count-done').textContent = String(done.length);
  byId('count-unmatched').textContent = String(open.length);
  showRows(next);
  byId('status').innerHTML = statusLine(next, readAt);
  showOffline(next);
  showLinked();
}

function showOffline(next: DeskView): void {
  const notice = !failed
    ? isSaved(next)
      ? savedNote(next)
      : ''
    : next.recordedOnly === true
      ? recordedNotice(next)
      : staleNotice(savedAt());
  for (const slot of document.querySelectorAll('[data-offline]')) {
    slot.classList.toggle('warn', failed);
    slot.classList.toggle('info', !failed);
    slot.innerHTML = !failed && slot.closest('[data-view="home"]') ? '' : notice;
  }
  const send = document.querySelector<HTMLButtonElement>('.tsend');
  if (send) {
    send.disabled = failed;
    send.title = failed ? 'Offline' : '';
  }
}

function showRows(next: DeskView): void {
  shownAt = Math.floor(Date.now() / 1000);
  rows = paymentRows(next.items, next.treasury, config.customers, transit, shownAt);
  showPayments();
  byId('customers-body').innerHTML = customersHtml(deployments, config.customers, rows, savedAt());
  byId('treasury-body').innerHTML = treasuryList(deployments, config.treasury, rows, savedAt(), chainBalance, booked);
  showHome();
  applySearch();
}

function showPayments(): void {
  paying.query = control('top-search', HTMLInputElement).value;
  paying.saved = failed ? savedAt() : undefined;
  byId('payments-body').innerHTML = paymentsHtml(rows, paying, shownAt);
}

let chainBalance: readonly ChainBalance[] | undefined;

const booked = bookedTreasuries(snapshot, config.deployments);

const readChain = (): Promise<ChainBalance[] | undefined> =>
  Promise.all(
    booked.map(async (treasury) => ({
      treasury,
      balance: await readBalance(rpcFetch, TESTNET_RPC, config.deployments.usdc, treasury),
    })),
  ).catch(() => undefined);

const sumOf = (chain: readonly ChainBalance[]): bigint => chain.reduce((sum, { balance }) => sum + balance, 0n);

const booksOf = (view: DeskView): bigint =>
  totals(paymentRows(view.items, view.treasury, config.customers, undefined, 0)).balance;

function savedAt(): number | undefined {
  if (current && isSaved(current)) return current.recordedOnly === true ? recordedAt(current) : current.savedAt;
  return failed ? readAt : undefined;
}

function showHome(): void {
  byId('home-body').innerHTML = homeHtml(
    rows,
    transit,
    shownAt,
    period,
    failed,
    chainBalance,
    savedAt(),
    sandboxed && localStorage.getItem(TRY_KEY) === null,
    mine,
  );
  const updated = failed ? '' : current && isSaved(current) ? 'Updating' : updatedText(readAt);
  for (const slot of document.querySelectorAll('[data-upd]'))
    slot.innerHTML = updated === '' ? '' : `${icon('clock')}${updated}`;
}

function applySearch(): void {
  const raw = control('top-search', HTMLInputElement).value;
  for (const slot of document.querySelectorAll('[data-search-chip]')) slot.innerHTML = searchChipHtml(raw);
  const query = raw.trim().toLowerCase();
  const id = idQuery(query);
  let shown = 0;
  for (const row of document.querySelectorAll<HTMLElement>('#customers-body tbody tr[data-search]')) {
    const match =
      id === undefined ? (row.dataset['search'] ?? '').toLowerCase().includes(query) : row.dataset['cid'] === id;
    if (match) shown += 1;
    const detail = row.nextElementSibling;
    row.hidden = !match;
    if (detail instanceof HTMLElement)
      detail.hidden = !match || row.querySelector('.xb')?.getAttribute('aria-expanded') !== 'true';
  }
  const none = document.querySelector<HTMLElement>('#customers-body [data-none]');
  if (none) none.hidden = shown !== 0;
}

async function readSources(items: DeskView['items']): Promise<void> {
  transit = await readTransit(readers, arrivedVia(items, lookup), localStorage);
  if (current) showRows(current);
}

function showWallet(): void {
  const toast = byId('wallet-status');
  window.clearTimeout(toastTimer);
  toast.innerHTML = wallet
    ? `<span>${walletHtml(wallet, sandboxed)}</span><button class="btn icb" type="button" data-toast-close aria-label="Dismiss">${icon('x')}</button>`
    : '';
  byId('wal').innerHTML = connectButton(wallet, noFreighter);
  if (wallet)
    toastTimer = window.setTimeout(() => {
      toast.replaceChildren();
    }, TOAST_MS);
}

async function connect(): Promise<void> {
  const button = control('connect', HTMLButtonElement);
  button.disabled = true;
  wallet = await connectApprover(freighter, approvers, TESTNET_PASSPHRASE);
  showWallet();
  go('unmatched', true);
  if (current) show(current);
  button.disabled = false;
}

async function settle({ action, item }: { action: StrayAction; item: StrayItem }): Promise<void> {
  if (wallet?.status !== 'approver' || acting) return;
  acting = true;
  const result = byId('action-result');
  resultTx = item.deposit.txHash;
  result.textContent = 'Waiting for Varial. Check its window and sign the transaction.';
  for (const button of document.querySelectorAll('#desk button'))
    if (button instanceof HTMLButtonElement) button.disabled = true;
  const settler = createSettler({
    server: new rpc.Server(TESTNET_RPC),
    signer: wallet.signer,
    networkPassphrase: TESTNET_PASSPHRASE,
    treasury: settlingTreasury(item.deposit, config.deployments),
  });
  const outcome = await perform(action, item, settler);
  if (!outcome.ok && outcome.unanswered) {
    sent.set(item.deposit.txHash, Math.floor(Date.now() / 1000));
    window.setTimeout(() => void refresh(), (SENT_HOLD_SECONDS + 1) * 1000);
  }
  result.innerHTML = outcomeHtml(outcome, action.kind === 'refund' ? 'Refund sent.' : 'Credit booked.');
  acting = false;
  await refresh();
}

function showTrial(tx: string, html: string): void {
  trials.set(tx, html);
  for (const element of document.querySelectorAll<HTMLElement>('.trial'))
    if (element.dataset['tx'] === tx) element.innerHTML = html;
}

async function tryIt({ action, item }: { action: StrayAction; item: StrayItem }): Promise<void> {
  const tx = item.deposit.txHash;
  const latest = runs.start(tx);
  showTrial(tx, 'Checking on the testnet. Nothing is sent.');
  const treasury = settlingTreasury(item.deposit, config.deployments);
  const flag = `${tx}:${keyOf(action)}`;
  let html: string;
  try {
    const result = await trySettlement(
      action,
      item,
      new rpc.Server(TESTNET_RPC),
      treasury,
      approverOf(config.deployments, treasury),
      TESTNET_PASSPHRASE,
    );
    html = simulationHtml(result);
    if (latest()) refused[!result.ok && result.unavailable !== true ? 'add' : 'delete'](flag);
  } catch (error) {
    html = `<span class="bad">The check could not run: ${escapeHtml(error instanceof Error ? error.message : String(error))}</span>`;
  }
  if (!latest()) return;
  showTrial(tx, html);
  if (current) show(current);
}

async function refresh(): Promise<void> {
  byId('status').textContent = 'Reading the testnet.';
  trials.clear();
  refused.clear();
  runs.clear();
  for (const element of document.querySelectorAll('.trial')) element.innerHTML = '';
  try {
    const version = approvalsVersion;
    const readFrom = Math.floor(Date.now() / 1000);
    const readBoth = () =>
      Promise.all([loadDesk(rpcFetch, config, undefined, { approvals, approvers, lookup }, snapshot), readChain()]);
    let [read, chain] = await readBoth();
    if (chain !== undefined && booksOf(read) !== sumOf(chain)) [read, chain] = await readBoth();
    chainBalance = chain;
    readAt = Math.floor(Date.now() / 1000);
    current =
      version === approvalsVersion
        ? read
        : { ...read, items: await arrange(read.deposits, config, { approvals, approvers, lookup }) };
    failed = false;
    keepDesk(localStorage, config, read, readAt);
    if (releaseSent(sent, readFrom).includes(resultTx ?? '')) byId('action-result').innerHTML = LAPSED_HTML;
    show(current);
    void readSources(current.items);
  } catch {
    const first = current === undefined;
    current ??= await snapshotDesk(snapshot, config, { approvals, approvers });
    failed = true;
    if (first) show(current);
    else {
      showOffline(current);
      showRows(current);
      showLinked();
    }
    byId('status').innerHTML = `<span class="bad">${failureLine(current)}</span>`;
    void readSources(current.items);
  }
}

async function showSaved(): Promise<void> {
  const signed = { approvals, approvers };
  current = (await savedDesk(localStorage, config, signed))?.view ?? (await snapshotDesk(snapshot, config, signed));
  show(current);
}

async function retry(): Promise<void> {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-retry]')) {
    button.disabled = true;
    button.textContent = 'Retrying';
  }
  await Promise.all([refresh(), sandboxRefresh?.()]);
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
      current = {
        ...current,
        items: await arrange(current.deposits, config, { approvals, approvers, ...(!isSaved(current) && { lookup }) }),
      };
      show(current);
    }
    note.className = 'res';
    note.textContent = approvalsNote(file.name, approvals, before, current?.items ?? []);
  } catch (error) {
    console.warn(error);
    note.className = 'res warn';
    note.textContent = 'That is not an approvals file. Choose the JSON file that the command line tool saved.';
  }
}

byId('home-body').addEventListener('click', ({ target }) => {
  if (!(target instanceof Element)) return;
  if (target.closest('[data-try-send]')) document.querySelector<HTMLElement>('.tsend')?.click();
  if (target.closest('[data-try-dismiss]')) {
    localStorage.setItem(TRY_KEY, '1');
    showHome();
  }
});
byId('approvals').addEventListener('change', () => void loadApprovals());
byId('wal').addEventListener('click', ({ target }) => {
  if (target instanceof Element && target.closest('button#connect')) void connect();
});
const searchBox = control('top-search', HTMLInputElement);
const SEARCH_MS = 200;
const topBar = byId('search-open').closest('.top');
const setSearching = (open: boolean): void => {
  topBar?.classList.toggle('searching', open);
  byId('search-open').setAttribute('aria-expanded', String(open));
  if (open) searchBox.focus();
};
function refilter(): void {
  applySearch();
  paying.page = 0;
  showPayments();
}
function runSearch(): void {
  if (searchBox.value.trim() !== '' && view !== 'payments' && view !== 'customers') go('payments', true);
  refilter();
}
function clearSearch(): void {
  setSearching(false);
  if (searchBox.value === '') return;
  searchBox.value = '';
  refilter();
}
const typed = debounce(runSearch, SEARCH_MS);
searchBox.addEventListener('input', typed);
searchBox.addEventListener('keydown', ({ key }) => {
  if (key === 'Enter') {
    runSearch();
    setSearching(false);
  } else if (key === 'Escape') setSearching(false);
});
byId('search-open').addEventListener('click', () => {
  setSearching(!(topBar?.classList.contains('searching') ?? false));
});
searchBox.addEventListener('blur', () => {
  if (searchBox.value === '') setSearching(false);
});
document.addEventListener('click', ({ target }) => {
  if (target instanceof Element && target.closest('[data-clear-search]')) clearSearch();
});
byId('export').addEventListener('click', () => {
  paying.query = searchBox.value;
  const warning = exportWarning(rows, paying, shownAt);
  if (warning !== undefined && !window.confirm(warning)) return;
  download('payments', paymentsCsv(filterPayments(rows, paying, shownAt)));
});
function download(name: string, csv: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = savedAt() === undefined ? `${name}.csv` : `${name}-saved.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}
byId('export-strays').addEventListener('click', () => {
  if (!current) return;
  const { paid, open, done } = groupDesk(current.items);
  const resolved = document.querySelector<HTMLElement>('[data-t][aria-selected="true"]')?.dataset['t'] === 'done';
  const earlier = [...paid, ...done];
  download(
    resolved ? 'resolved' : 'unmatched',
    resolved
      ? resolvedCsv(done, current.treasury, config.customers, approvers, earlier)
      : straysCsv(visibleOpen(open, strayPicks, shownAt), current.treasury, config.customers, approvers, earlier),
  );
});
byId('payments-body').addEventListener('click', ({ target }) => {
  const step = target instanceof Element ? target.closest<HTMLElement>('[data-ppage]')?.dataset['ppage'] : undefined;
  if (step === undefined) return;
  paying.page += Number(step);
  showPayments();
});
function wireFacets(id: string, picks: Picks, redraw: () => void): void {
  const host = byId(id);
  const apply = (facet: string, value: string, focus = `[data-facet="${facet}"]`): void => {
    picks[facet] = value;
    redraw();
    host.querySelector<HTMLElement>(focus)?.focus();
  };
  const dayIn = (end: string): string => host.querySelector<HTMLInputElement>(`[data-end="${end}"]`)?.value ?? '';
  host.addEventListener('change', ({ target }) => {
    if (target instanceof HTMLSelectElement && target.dataset['facet'] !== undefined)
      apply(target.dataset['facet'], target.value);
    if (target instanceof HTMLInputElement && target.dataset['facet'] !== undefined) {
      const range = rangeOf(dayIn('from'), dayIn('to'));
      if (range !== undefined) apply(target.dataset['facet'], range, `[data-end="${target.dataset['end'] ?? ''}"]`);
    }
  });
  host.addEventListener('click', ({ target }) => {
    const facet = target instanceof Element ? target.closest<HTMLElement>('[data-clear]')?.dataset['clear'] : undefined;
    if (facet !== undefined) apply(facet, '');
  });
}
wireFacets('payments-body', paying.picks, () => {
  paying.page = 0;
  showPayments();
});
wireFacets('strays-open', strayPicks, () => {
  wanted = undefined;
  if (current) show(current);
});
document.addEventListener('click', ({ target }) => {
  const choice = target instanceof Element ? target.closest<HTMLElement>('[data-per]')?.dataset['per'] : undefined;
  const next = PERIODS.find(([id]) => id === choice)?.[0];
  if (next) {
    period = next;
    showHome();
  }
});
byId('menu').addEventListener('click', () => {
  setMenu(!byId('side').classList.contains('open'));
});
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
  const items = [...byId('side').querySelectorAll<HTMLElement>('button, a[href], input')].filter(
    (element) => element.offsetParent !== null,
  );
  const edge = items[event.shiftKey ? 0 : items.length - 1];
  if (document.activeElement === edge || !byId('side').contains(document.activeElement)) {
    event.preventDefault();
    items[event.shiftKey ? items.length - 1 : 0]?.focus();
  }
});
window.addEventListener('popstate', () => {
  wanted = undefined;
  if (!inDetail()) for (const split of document.querySelectorAll('#desk .split')) showList(split);
});
byId('desk').addEventListener('click', ({ target }) => {
  if (!(target instanceof Element)) return;
  const split = target.closest('.split');
  const row = target.closest<HTMLElement>('.row');
  if (split && row) {
    const index = Number(row.dataset['p']);
    const tx = split.querySelectorAll<HTMLElement>('.det-wrap > article')[index]?.dataset['tx'] ?? '';
    forgetLink();
    pick(split, index, true);
    addressDeposit(tx);
    picked.set(split.parentElement?.id ?? '', { tx, detail: true });
    return;
  }
  const record = target.closest<HTMLElement>('tr[data-tx]');
  if (record && !target.closest('a')) {
    forgetLink();
    const opening = record.querySelector('.xb')?.getAttribute('aria-expanded') !== 'true';
    history.replaceState(null, '', opening ? depositHash(record.dataset['tx'] ?? '') : '#unmatched');
    return;
  }
  if (split && target.closest('[data-back]')) {
    wanted = undefined;
    if (inDetail()) history.back();
    else {
      showList(split);
      history.replaceState(null, '', '#unmatched');
    }
    return;
  }
  const button = target.closest('button');
  if (!button) return;
  const { pick: tx, key } = button.dataset;
  if (tx !== undefined && key !== undefined && !button.disabled) {
    chosen.set(tx, key);
    if (current) show(current);
    return;
  }
  const trial = actions.get(button.dataset['try'] ?? '');
  if (trial) void tryIt(trial);
  const entry = actions.get(button.dataset['action'] ?? '');
  if (entry) void settle(entry);
});
document.addEventListener('click', ({ target }) => {
  const origin = target instanceof Element ? target : undefined;
  if (origin?.closest('[data-retry]')) void retry();
  if (origin?.closest('[data-toast-close]')) byId('wallet-status').replaceChildren();
});
for (const tab of document.querySelectorAll<HTMLElement>('[data-t]')) {
  tab.addEventListener('click', () => {
    wanted = undefined;
    byId('approvals-status').replaceChildren();
    for (const other of document.querySelectorAll<HTMLElement>('[data-t]'))
      other.setAttribute('aria-selected', String(other === tab));
    for (const panel of document.querySelectorAll<HTMLElement>('[data-tab]'))
      panel.hidden = panel.dataset['tab'] !== tab.dataset['t'];
  });
}
function reviewSplit(tx: string): { split: Element | null; index: number } {
  const split = byId('strays-open').querySelector('.split');
  const index = split
    ? [...split.querySelectorAll<HTMLElement>('.det-wrap > article')].findIndex(
        (article) => article.dataset['tx'] === tx,
      )
    : -1;
  return { split, index };
}
function openDeposit(tx: string): boolean {
  const record = [...byId('strays-done').querySelectorAll<HTMLElement>('tr[data-tx]')].find(
    (tr) => tr.dataset['tx'] === tx,
  );
  if (record) {
    document.querySelector<HTMLElement>('[data-t="done"]')?.click();
    const button = record.querySelector<HTMLElement>('.xb');
    if (button?.getAttribute('aria-expanded') !== 'true') button?.click();
    record.scrollIntoView({ block: 'center' });
    return true;
  }
  document.querySelector<HTMLElement>('[data-t="open"]')?.click();
  let { split, index } = reviewSplit(tx);
  if (index < 0 && Object.values(strayPicks).some((value) => value !== '') && current) {
    for (const key of Object.keys(strayPicks)) strayPicks[key] = '';
    show(current);
    ({ split, index } = reviewSplit(tx));
  }
  if (!split || index < 0) return false;
  const row = split.querySelectorAll<HTMLElement>('.row')[index];
  pick(split, index, true);
  picked.set('strays-open', { tx, detail: true });
  if (phone.matches) split.querySelector<HTMLElement>('.det-wrap > article:not([hidden]) [data-back]')?.focus();
  else row?.focus();
  return true;
}
function review(tx: string): void {
  go('unmatched', true);
  if (openDeposit(tx)) addressDeposit(tx);
}
document.addEventListener('click', (event) => {
  const { target } = event;
  const reviewing = target instanceof Element ? target.closest<HTMLElement>('[data-review]') : null;
  if (reviewing) {
    review(reviewing.dataset['review'] ?? '');
    return;
  }
  const go_ = target instanceof Element ? target.closest<HTMLElement>('[data-go]') : null;
  if (go_?.dataset['go']) {
    event.preventDefault();
    go(go_.dataset['go'], true);
    if (go_.dataset['waiting'] !== undefined)
      document.querySelector('#sandbox-body .det:not(.hist-row, .pending)')?.scrollIntoView({ block: 'nearest' });
  }
});
window.addEventListener('hashchange', () => {
  arrive(location.hash);
});
arrive(location.hash || '#home');
showWallet();
void showSaved().then(refresh);
freighter
  .isConnected()
  .then(
    (reply) => {
      noFreighter = !reply.isConnected;
    },
    () => {
      noFreighter = true;
    },
  )
  .finally(() => {
    showWallet();
    if (current) show(current);
  });
if (sandboxed)
  sandboxRefresh = mountSandbox(
    byId('sandbox-body'),
    config,
    lookup,
    () => {
      go('sandbox', true);
    },
    (payment, arrived) => {
      if (arrived && payment.txHash !== mine?.txHash) return;
      mine = { txHash: payment.txHash, amount: payment.amount, arrived };
      if (current) showHome();
    },
  );
