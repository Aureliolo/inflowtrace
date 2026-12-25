import './polyfill.ts';
import * as freighter from '@stellar/freighter-api';
import { rpc } from '@stellar/stellar-sdk';
import customersJson from '../../data/customers.json?raw';
import deploymentsJson from '../../data/deployments.json?raw';
import approversJson from '../../data/approvers.json?raw';
import { approverOf } from '../deploy/record.ts';
import snapshotJson from '../../data/desk-snapshot.json?raw';
import { groupDesk } from '../demo/page.ts';
import { REFUND_LEG_ENDPOINT, parseConfig } from './config.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Decision } from '../recovery/decide.ts';
import { holdSent, releaseSent, type StrayAction } from './actions.ts';
import { linkedClaim, readDeskClaim, type ClaimRead } from './claim-reader.ts';
import { claimLine, moreHtml } from './decision-card.ts';
import { mountDecisionCard, type DecisionHooks } from './decision-card-mount.ts';
import { approveChoice, approverLabel, issuedBy, progressOf, unmatchedView, type Flight } from './unmatched.ts';
import { legMemory, refundWatcher } from './sandbox-model.ts';
import {
  approvalsNote,
  arrange,
  asSaved,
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
import { opensSearch, stepOption, suggestHtml, suggestions, type Page, type Suggestion } from './search-suggest.ts';
import { connectApprover, connectButton, walletHtml, type Wallet } from './freighter.ts';
import { ICONS, icon, type IconName } from './icons.ts';
import { arrivedVia, cachedLookup, irisLookup, pacedFetch } from './iris.ts';
import { readBalance } from '../scan/balance.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { createSettler } from '../refund/stellar.ts';
import { trySettlement } from './simulate.ts';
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
  linkedTx,
  movedAddress,
  openView,
  resolvedTable,
  searched,
  straysCsv,
  visibleOpen,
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
let acting: string | undefined;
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
let tab: 'open' | 'done' = 'open';
let selected: string | undefined;
let detail = false;
let held: string | undefined;
let openCard: ReturnType<typeof mountDecisionCard> | undefined;
const rowCards = new Map<string, { host: HTMLElement; card: ReturnType<typeof mountDecisionCard> }>();
const opened = new Set<string>();
const flights = new Map<string, Flight>();
const signing = new Map<string, 'signing' | 'rejected' | 'failed'>();
const failures = new Map<string, string>();
const claims = new Map<string, ClaimRead>();
const drawn = new Map<string, string>();
const phone = window.matchMedia('(max-width: 860px)');
const sandboxed = config.deployments.sandbox !== undefined;
const sent = new Map<string, number>();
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
  `<input id="top-search" type="search" placeholder="Search customers, transactions" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="top-suggest"></label>` +
  `<div class="sugg" id="top-suggest" role="listbox" aria-label="Search results" hidden></div>
<span class="sp"></span>
` +
  `<button type="button" class="btn dc-back" id="dc-back">${icon('back')}Unmatched</button>
` +
  `` +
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

<div data-view="unmatched" class="unm">
<div class="titlerow"><h1>Unmatched</h1><div class="acts">` +
  `<span class="upd" id="status" role="status">Reading the testnet.</span><span id="page-more"></span></div></div>
<p class="res info" id="link-note" role="status"></p>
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
  markOpen();
  setMenu(false);
}
function markOpen(): void {
  document.body.toggleAttribute(
    'data-open',
    view === 'unmatched' && tab === 'open' && detail && selected !== undefined,
  );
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
  if (view !== before && !['payments', 'customers', 'unmatched'].includes(view)) clearSearch();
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
  let note = read.text;
  if (read.tx !== undefined) {
    claims.set(read.tx, read);
    const settled = current.items.some(
      (i) => i.deposit.txHash === read.tx && i.status === 'stray' && i.state === 'done',
    );
    if (settled) note = claimLine('settled');
    openDeposit(read.tx);
  } else if (!answered) wantedClaim = code;
  if (read.tx !== undefined || answered) byId('link-note').textContent = note ?? '';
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

function followSelection(): void {
  const address = view === 'unmatched' && tab === 'open' ? movedAddress(location.hash, selected) : undefined;
  if (address !== undefined) history.replaceState(history.state, '', address);
}

const inDetail = (): boolean => (history.state as { stray?: boolean } | null)?.stray === true;

const strays = (): StrayItem[] => current?.items.filter((i): i is StrayItem => i.status === 'stray') ?? [];

const searchText = (): string => control('top-search', HTMLInputElement).value;

const now = (): number => Math.floor(Date.now() / 1000);

const watcher = refundWatcher({
  pending: () => [],
  refresh: () => refresh(),
  fetchFn: (url) => fetch(url),
  endpoint: REFUND_LEG_ENDPOINT,
  now,
  wait: (ms) =>
    new Promise((resolve) => {
      window.setTimeout(resolve, ms);
    }),
  render: () => {
    drawCards();
  },
  memory: legMemory(localStorage),
});

function watch({ deposit }: StrayItem): void {
  const settled = deposit.chain?.settled;
  if (settled?.kind === 'refund' && !watcher.legs.has(deposit.txHash))
    watcher.track(deposit.txHash, settled.txHash, settled.at ?? 0);
}

function viewFor(item: StrayItem, desk: DeskView) {
  const tx = item.deposit.txHash;
  const flight = flights.get(tx);
  const leg = watcher.legs.get(tx);
  if (flight?.choice.kind === 'refund' && leg?.answer?.kind === 'received') flight.doneAt ??= now();
  const { paid, done } = groupDesk(desk.items);
  return unmatchedView(item, {
    treasury: desk.treasury,
    customers: config.customers,
    issued: issuedBy(config.deployments, settlingTreasury(item.deposit, config.deployments)),
    earlier: [...paid, ...done],
    wallet,
    approver: settlingApprover(item.deposit, config.deployments),
    saved: isSaved(desk),
    claim: claims.get(tx),
    approval: sent.has(tx) ? 'unanswered' : signing.get(tx),
    failure: failures.get(tx),
    busy: acting !== undefined && acting !== tx,
    progress: progressOf(item, flight, leg, { customers: config.customers, approvers }),
  });
}

const hooks: DecisionHooks = {
  async check(action, _postQuantum, id) {
    const item = strays().find((i) => i.deposit.txHash === id);
    if (!item) return { ok: false, unavailable: true, message: 'The deposit is no longer listed.' };
    const treasury = settlingTreasury(item.deposit, config.deployments);
    return trySettlement(
      action,
      item,
      new rpc.Server(TESTNET_RPC),
      treasury,
      approverOf(config.deployments, treasury),
      TESTNET_PASSPHRASE,
    );
  },
  approve: (action) => void approve(action),
  connect: () => void connect(),
  lookAgain: () => void refresh(),
};

function drawCards(): void {
  if (!current) return;
  for (const item of strays()) {
    const tx = item.deposit.txHash;
    if (tx === selected) openCard?.show(viewFor(item, current));
    if (opened.has(tx)) rowCards.get(tx)?.card.show(viewFor(item, current));
  }
}

function replace(id: string, element: Element, html: string): void {
  if (drawn.get(id) === html) return;
  element.innerHTML = html;
  drawn.set(id, html);
}

function openSlots(): { chips: Element; empty: Element; split: HTMLElement; list: Element } {
  const host = byId('strays-open');
  if (!openCard) {
    host.innerHTML =
      '<div class="dc-slot"></div><div class="dc-slot"></div>' +
      '<div class="split" data-m="list"><div class="list"></div><div class="det-wrap"></div></div>';
    const wrap = host.querySelector<HTMLElement>('.det-wrap');
    if (wrap) openCard = mountDecisionCard(wrap, hooks);
  }
  const [chips, empty, split] = host.children;
  const list = split?.firstElementChild;
  if (!chips || !empty || !(split instanceof HTMLElement) || !list) throw new Error('The desk page is incomplete.');
  return { chips, empty, split, list };
}

const rowOf = (tx: string): HTMLElement | null =>
  byId('strays-open').querySelector<HTMLElement>(`.row[data-tx="${CSS.escape(tx)}"]`);

function showOpen(desk: DeskView): void {
  const { open, done } = groupDesk(desk.items);
  const kept = done.find((i) => i.deposit.txHash === held && held === selected);
  const list = openView(kept ? [...open, kept] : open, {
    treasury: desk.treasury,
    customers: config.customers,
    picks: strayPicks,
    now: shownAt,
    query: searchText(),
  });
  if (!list.shown.some((i) => i.deposit.txHash === selected)) {
    selected = list.shown[0]?.deposit.txHash;
    detail = false;
  }
  const slots = openSlots();
  const focused = document.activeElement?.closest<HTMLElement>('.row')?.dataset['tx'];
  replace('chips', slots.chips, list.chips);
  replace('empty', slots.empty, list.empty);
  replace('list', slots.list, list.rows);
  slots.split.hidden = list.shown.length === 0;
  slots.split.dataset['m'] = detail ? 'detail' : 'list';
  for (const row of slots.list.querySelectorAll<HTMLElement>('.row'))
    row.toggleAttribute('aria-current', row.dataset['tx'] === selected);
  if (focused !== undefined) rowOf(focused)?.focus({ preventScroll: true });
  byId('count-open').textContent = String(visibleOpen(open, strayPicks, shownAt).length);
}

function showResolved(desk: DeskView): void {
  const { done } = groupDesk(desk.items);
  const found = searched(done, searchText(), desk.treasury, config.customers);
  const html =
    done.length > 0 && found.length === 0
      ? `<div class="card"><div class="empty">${icon('search')}<b>No resolved deposits match</b></div></div>`
      : resolvedTable(found, desk.treasury, config.customers, approvers, opened);
  replace('done', byId('strays-done'), html);
  for (const slot of byId('strays-done').querySelectorAll<HTMLElement>('[data-card]')) {
    const item = done.find((i) => i.deposit.txHash === slot.dataset['card']);
    if (item && opened.has(item.deposit.txHash)) showRow(item, slot, desk);
  }
  byId('count-done').textContent = String(done.length);
}

function showRow(item: StrayItem, slot: Element, desk: DeskView): void {
  const tx = item.deposit.txHash;
  let entry = rowCards.get(tx);
  if (!entry) {
    const host = document.createElement('div');
    entry = { host, card: mountDecisionCard(host, hooks) };
    rowCards.set(tx, entry);
  }
  if (entry.host.parentElement !== slot) slot.replaceChildren(entry.host);
  watch(item);
  entry.card.show(viewFor(item, desk));
}

function showMore(desk: DeskView): void {
  const needed = tab === 'done' || selected === undefined || groupDesk(desk.items).open.length === 0;
  replace('more', byId('page-more'), needed ? moreHtml({ files: true }) : '');
}

function showUnmatched(): void {
  if (!current) return;
  showOpen(current);
  showResolved(current);
  showMore(current);
  drawCards();
  markOpen();
}

function show(next: DeskView): void {
  const { open } = groupDesk(next.items);
  showUnmatched();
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
  const button = document.querySelector<HTMLButtonElement>('button#connect');
  if (button) button.disabled = true;
  wallet = await connectApprover(freighter, approvers, TESTNET_PASSPHRASE);
  showWallet();
  if (current) show(current);
  if (button) button.disabled = false;
}

async function approve(action: StrayAction): Promise<void> {
  const item = strays().find((i) => i.deposit.txHash === selected);
  if (!item) return;
  if (wallet?.status !== 'approver' || acting !== undefined) {
    drawCards();
    return;
  }
  const tx = item.deposit.txHash;
  acting = tx;
  const by = approverLabel(wallet.name, wallet.address);
  const flying = (hash: string): void => {
    held = tx;
    signing.delete(tx);
    flights.set(tx, { choice: action, by, at: now(), tx: hash });
    drawCards();
  };
  signing.set(tx, 'signing');
  drawCards();
  const { outcome, declined } = await approveChoice(
    action,
    item,
    wallet.signer,
    (signer) =>
      createSettler({
        server: new rpc.Server(TESTNET_RPC),
        signer,
        networkPassphrase: TESTNET_PASSPHRASE,
        treasury: settlingTreasury(item.deposit, config.deployments),
      }),
    flying,
  );
  signing.delete(tx);
  if (outcome.ok) {
    if (!flights.has(tx)) flying(outcome.hash);
    const flight = flights.get(tx);
    if (action.kind === 'refund') watcher.track(tx, outcome.hash, now());
    else if (flight) flight.doneAt = now();
  } else {
    flights.delete(tx);
    console.warn(outcome.message);
    if (outcome.unanswered) holdSent(sent, tx, now(), () => void refresh());
    else {
      signing.set(tx, declined ? 'rejected' : 'failed');
      failures.set(tx, outcome.message);
    }
  }
  acting = undefined;
  if (!outcome.ok) drawCards();
  await refresh();
}

async function refresh(): Promise<void> {
  byId('status').textContent = 'Reading the testnet.';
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
    releaseSent(sent, readFrom);
    show(current);
    void readSources(current.items);
  } catch {
    const first = current === undefined;
    current ??= await snapshotDesk(snapshot, config, { approvals, approvers });
    failed = true;
    if (first) show(current);
    else {
      current = asSaved(current, readAt);
      drawCards();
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

async function loadApprovals(input: HTMLInputElement): Promise<void> {
  const file = input.files?.[0];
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
document.addEventListener('change', ({ target }) => {
  if (target instanceof HTMLInputElement && target.id === 'approvals') void loadApprovals(target);
});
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
let applied = '';
function refilter(): void {
  applied = searchBox.value;
  applySearch();
  paying.page = 0;
  showPayments();
  showUnmatched();
  followSelection();
}
function runSearch(): void {
  if (searchBox.value.trim() !== '' && !['payments', 'customers', 'unmatched'].includes(view)) go('payments', true);
  refilter();
}
function clearSearch(): void {
  suggest('');
  setSearching(false);
  if (searchBox.value === '') return;
  searchBox.value = '';
  refilter();
}
const listbox = byId('top-suggest');
const PAGES: readonly Page[] = [
  ...VIEWS.map(([id, label]) => ({ label, view: id })),
  { label: 'Find a deposit', href: 'deposit.html' },
];
let found: readonly Suggestion[] = [];
let active = -1;
function paintSuggest(): void {
  const open = found.length > 0;
  listbox.innerHTML = suggestHtml(found, active);
  listbox.hidden = !open;
  searchBox.setAttribute('aria-expanded', String(open));
  const field = searchBox.parentElement;
  if (field) {
    listbox.style.left = `${String(field.offsetLeft)}px`;
    listbox.style.width = `${String(field.offsetWidth)}px`;
  }
  if (active < 0) searchBox.removeAttribute('aria-activedescendant');
  else searchBox.setAttribute('aria-activedescendant', `sugg-${String(active)}`);
  document.getElementById(`sugg-${String(active)}`)?.scrollIntoView({ block: 'nearest' });
}
function suggest(query: string): void {
  found = suggestions(query, { customers: config.customers, rows, pages: PAGES }, shownAt);
  active = -1;
  paintSuggest();
}
function choose(pick: Suggestion): void {
  suggest('');
  searchBox.blur();
  setSearching(false);
  if (pick.href !== undefined) {
    location.assign(pick.href);
    return;
  }
  searchBox.value = pick.find ?? '';
  if (pick.find !== undefined) paying.picks = {};
  go(pick.view ?? '', true);
  refilter();
  const row = pick.open === undefined ? null : document.querySelector<HTMLElement>(pick.open);
  if (row?.getAttribute('aria-expanded') === 'false') row.click();
  row?.focus();
}
const typed = debounce(() => {
  if (searchBox.value !== applied) runSearch();
}, SEARCH_MS);
searchBox.addEventListener('input', () => {
  suggest(searchBox.value);
  typed();
});
searchBox.addEventListener('keydown', (event) => {
  const { key } = event;
  if ((key === 'ArrowDown' || key === 'ArrowUp') && found.length > 0) {
    event.preventDefault();
    active = stepOption(active, key, found.length);
    paintSuggest();
  } else if (key === 'Enter') {
    const pick = found[active];
    if (pick) {
      event.preventDefault();
      choose(pick);
      return;
    }
    suggest('');
    runSearch();
    setSearching(false);
  } else if (key === 'Escape') {
    if (found.length === 0) setSearching(false);
    else {
      event.preventDefault();
      suggest('');
    }
  }
});
listbox.addEventListener('mousedown', (event) => {
  event.preventDefault();
});
listbox.addEventListener('click', ({ target }) => {
  const option = target instanceof Element ? target.closest<HTMLElement>('[data-i]') : null;
  const pick = found[Number(option?.dataset['i'] ?? -1)];
  if (pick) choose(pick);
});
document.addEventListener('keydown', (event) => {
  const typing =
    event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]') !== null;
  if (byId('side').classList.contains('open') || !opensSearch(event, typing)) return;
  event.preventDefault();
  setSearching(true);
  searchBox.select();
});
byId('search-open').addEventListener('click', () => {
  setSearching(!(topBar?.classList.contains('searching') ?? false));
});
searchBox.addEventListener('blur', () => {
  suggest('');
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
document.addEventListener('click', ({ target }) => {
  if (!(target instanceof Element) || !target.closest('#export-strays') || !current) return;
  const { paid, open, done } = groupDesk(current.items);
  const resolved = tab === 'done';
  const earlier = [...paid, ...done];
  download(
    resolved ? 'resolved' : 'unmatched',
    resolved
      ? resolvedCsv(done, current.treasury, config.customers, approvers, earlier)
      : straysCsv(
          searched(visibleOpen(open, strayPicks, shownAt), searchText(), current.treasury, config.customers),
          current.treasury,
          config.customers,
          approvers,
          earlier,
        ),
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
  showUnmatched();
  followSelection();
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
function setTab(next: 'open' | 'done'): void {
  tab = next;
  for (const other of document.querySelectorAll<HTMLElement>('[data-t]'))
    other.setAttribute('aria-selected', String(other.dataset['t'] === next));
  for (const panel of document.querySelectorAll<HTMLElement>('[data-tab]'))
    panel.hidden = panel.dataset['tab'] !== next;
}
function select(tx: string): void {
  selected = tx;
  detail = true;
  if (held !== tx) held = undefined;
  showUnmatched();
}
function backToList(): void {
  detail = false;
  held = undefined;
  showUnmatched();
  if (selected !== undefined) rowOf(selected)?.focus();
}
window.addEventListener('popstate', () => {
  wanted = undefined;
  if (!inDetail() && detail) backToList();
});
byId('dc-back').addEventListener('click', () => {
  wanted = undefined;
  if (inDetail()) history.back();
  else history.replaceState(null, '', '#unmatched');
  backToList();
});
byId('desk').addEventListener('click', ({ target }) => {
  if (!(target instanceof Element)) return;
  const row = target.closest<HTMLElement>('#strays-open .row[data-tx]');
  if (row) {
    const tx = row.dataset['tx'] ?? '';
    forgetLink();
    addressDeposit(tx);
    select(tx);
    openCard?.focusAmount();
    return;
  }
  const record = target.closest<HTMLElement>('#strays-done tr[data-tx]');
  if (record && !target.closest('a')) {
    forgetLink();
    const tx = record.dataset['tx'] ?? '';
    const opening = record.querySelector('.xb')?.getAttribute('aria-expanded') !== 'true';
    if (opening) opened.add(tx);
    else opened.delete(tx);
    history.replaceState(null, '', opening ? depositHash(tx) : '#unmatched');
    const item = strays().find((i) => i.deposit.txHash === tx);
    const slot = byId('strays-done').querySelector(`[data-card="${CSS.escape(tx)}"]`);
    if (opening && item && slot && current) showRow(item, slot, current);
  }
});
document.addEventListener('click', ({ target }) => {
  const origin = target instanceof Element ? target : undefined;
  if (origin?.closest('[data-retry]')) void retry();
  if (origin?.closest('[data-toast-close]')) byId('wallet-status').replaceChildren();
});
for (const button of document.querySelectorAll<HTMLElement>('[data-t]')) {
  button.addEventListener('click', () => {
    wanted = undefined;
    held = undefined;
    detail = false;
    byId('approvals-status').replaceChildren();
    setTab(button.dataset['t'] === 'done' ? 'done' : 'open');
    showUnmatched();
  });
}
function openDeposit(tx: string): boolean {
  if (!current) return false;
  const { open, done } = groupDesk(current.items);
  if (held !== tx && done.some((i) => i.deposit.txHash === tx)) {
    opened.add(tx);
    setTab('done');
    showUnmatched();
    byId('strays-done')
      .querySelector(`tr[data-tx="${CSS.escape(tx)}"]`)
      ?.scrollIntoView({ block: 'center' });
    return true;
  }
  if (!open.some((i) => i.deposit.txHash === tx) && held !== tx) return false;
  setTab('open');
  if (!visibleOpen(open, strayPicks, shownAt).some((i) => i.deposit.txHash === tx))
    for (const key of Object.keys(strayPicks)) strayPicks[key] = '';
  select(tx);
  openCard?.focusAmount();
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
