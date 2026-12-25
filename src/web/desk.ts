import './polyfill.ts';
import * as freighter from '@stellar/freighter-api';
import { rpc } from '@stellar/stellar-sdk';
import customersJson from '../../data/customers.json?raw';
import deploymentsJson from '../../data/deployments.json?raw';
import approversJson from '../../data/approvers.json?raw';
import { approverOf } from '../deploy/record.ts';
import snapshotJson from '../../data/desk-snapshot.json?raw';
import { groupDesk } from '../desk/html.ts';
import { MERCHANT_NAME, REFUND_LEG_ENDPOINT, parseConfig } from './config.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Decision } from '../recovery/decide.ts';
import { RECORDED } from '../refund/stellar.ts';
import { holdSent, releaseSent, type StrayAction } from './actions.ts';
import { approvedBefore, holdsVote, ruleOf, withApproval } from './approvals.ts';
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
  readNewer,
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
import { mountSearch, type Page, type Suggestion } from './search-suggest.ts';
import { connectApprover, connectButton, walletHtml, type Wallet } from './freighter.ts';
import { ICONS, LOGO, icon, type IconName } from './icons.ts';
import { arrivedVia, cachedLookup, irisLookup, pacedFetch } from './iris.ts';
import { readBalance } from '../scan/balance.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { createSettler } from '../refund/stellar.ts';
import { trySettlement } from './simulate.ts';
import type { StrayItem } from '../desk/html.ts';
import {
  delayedNews,
  homeHtml,
  homeLoadingHtml,
  introHtml,
  landingTracker,
  PERIODS,
  TRY_KEY,
  tryDone,
  updatedText,
  type Mine,
  type Period,
  type TryStep,
} from './home.ts';
import { REREAD_MS, idleClock, isLive, onRevisit, onTestPayment, rereadDue, watchSettled } from './home-live.ts';
import { backoff, readAgreeing, rereadTurn, shownTime } from './reread.ts';
import { customersHtml, mountPayLink, payLinkButton } from './customers.ts';
import {
  exportButton,
  filterPayments,
  freshPayments,
  paymentRows,
  paymentsCsv,
  resolvedCsv,
  filterLine,
  paymentsHtml,
  bookedTreasuries,
  settlingApprover,
  settlingTreasury,
  totals,
  type ChainBalance,
  type PaymentRow,
  type PaymentsState,
} from './payments.ts';
import { idQuery, pickFacet, rangeOf, searchChipHtml, type Picks } from './filters.ts';
import { readTransit, sourceTransport, type Transit } from './transit.ts';
import { evmReader, receiverBytes32, type TimedReader } from '../watch/reader.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { mountMemos } from './memos.ts';
import { mountSandbox } from './sandbox.ts';
import { retrying } from './retry.ts';
import { GIVE_UP_S } from './sandbox-model.ts';
import {
  depositHash,
  linkedTx,
  movedAddress,
  openView,
  resolvedTable,
  searched,
  straysCsv,
  visibleOpen,
  approverName,
} from './stray-rows.ts';
import { treasuryList } from './treasury.ts';
import {
  THEME_SWITCH,
  rpcFetch,
  byId,
  debounce,
  irisFetch,
  control,
  focusHeading,
  initCopy,
  initExpand,
  initTheme,
  listLoadingHtml,
  redraw,
  untilDrawn,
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
let looking = false;
let acting: string | undefined;
let transit: Transit | undefined;
let rows: readonly PaymentRow[] = [];
let mine: Mine | undefined;
const landings = landingTracker();
let reading = 0;
let sourcesTurn = 0;
let sourcesShown = 0;
const waits = backoff();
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
const sayDelayed = delayedNews();
const sandboxed = config.deployments.sandbox !== undefined;
const sent = new Map<string, number>();
const unheard = new Map<string, { action: StrayAction; signer: string }>();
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
<div class="acct">${LOGO}<span>Inflowtrace<small>${MERCHANT_NAME} <span class="badge">Demo</span></small></span>` +
  `</div>
<nav class="menu" aria-label="Main">
` +
  VIEWS.map(
    ([id, label, glyph]) => `<button type="button" data-go="${id}">${icon(glyph)}${label}${counted(id)}</button>`,
  ).join('\n') +
  `
<p>Public</p>
<a href="pay.html?id=43&amp;amount=2">${icon('link')}Pay page</a>
<a href="deposit.html">${icon('search')}Find a deposit</a>
</nav>
${THEME_SWITCH}
</div>` +
  `</aside>
<div class="main">
<header class="top">
<button class="btn icb mbtn" type="button" id="menu" aria-expanded="false" aria-controls="side" ` +
  `aria-label="Menu">${icon('menu')}</button>
<a class="brand" href="#home" data-go="home" aria-label="Inflowtrace">${LOGO}<span class="bn">Inflowtrace</span></a>
<button class="btn icb sbtn" type="button" id="search-open" aria-label="Search" aria-expanded="false">` +
  `${icon('search')}</button>
<label class="search"><span class="sr">Search customers, invoices, transactions</span>${icon('search')}` +
  `<input id="top-search" type="search" placeholder="Search customers, invoices, transactions" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="top-suggest"><kbd aria-hidden="true">/</kbd></label>` +
  `<div class="sugg" id="top-suggest" role="listbox" aria-label="Search results" hidden></div>
<span class="sp"></span>
` +
  `<button type="button" class="btn dc-back" id="dc-back">${icon('back')}Unmatched</button>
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

<div data-view="unmatched" class="unm">
<div class="titlerow"><h1>Unmatched</h1><div class="acts">` +
  `<span class="upd" id="status" role="status">Reading the testnet.</span><span id="page-more"></span></div></div>
<p class="res info" id="link-note" role="status"></p>
<p class="res" id="approvals-status" role="status"></p>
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
<div class="toast" id="wallet-status" role="status"></div>
<div class="sr" role="status" id="delayed-said"></div><div class="sr" role="status" id="filtered"></div></div>`;
initTheme();
initCopy();
initExpand();
mountPayLink(config, () => rows);

const TESTNET = `${icon('flask')}Testnet. Test USDC only.`;
const MAINNET = `${icon('search')}Reads public Stellar mainnet. Sends nothing.`;

function markCurrent(element: Element, value: 'page' | 'true' | undefined): void {
  if (value === undefined) element.removeAttribute('aria-current');
  else element.setAttribute('aria-current', value);
}

const DEMO = `${icon('flask')}Testnet. Nothing is sent from this page.`;

let view = 'home';
let memosMounted = false;
let memoDemo = false;
function paintNet(): void {
  const memos = memoDemo ? DEMO : MAINNET;
  byId('net').innerHTML = view === 'memos' ? memos : TESTNET;
}
function paint(): void {
  document.title = `${VIEWS.find(([id]) => id === view)?.[1] ?? 'Home'} - Inflowtrace desk`;
  for (const section of document.querySelectorAll<HTMLElement>('[data-view]'))
    section.hidden = section.dataset['view'] !== view;
  for (const button of document.querySelectorAll<HTMLElement>('nav [data-go]'))
    markCurrent(button, button.dataset['go'] === view ? 'page' : undefined);
  byId('wal').hidden = view !== 'unmatched';
  const memos = view === 'memos';
  paintNet();
  const send = document.querySelector<HTMLElement>('.tsend');
  if (send) send.hidden = memos;
  if (memos && !memosMounted) {
    memosMounted = true;
    const section = document.querySelector<HTMLElement>('[data-view="memos"]');
    if (section)
      mountMemos(section, (testnet) => {
        memoDemo = testnet;
        paintNet();
      });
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
  document.querySelector('.main')?.toggleAttribute('inert', open);
  if (open) byId('menu-close').focus();
  else if (wasOpen) byId('menu').focus();
}
function focusTitle(): void {
  const heading = document.querySelector<HTMLElement>(`[data-view="${view}"] h1`);
  heading?.setAttribute('tabindex', '-1');
  heading?.focus({ preventScroll: true });
}
function go(next: string, push = false): void {
  const before = view;
  const inside = byId('main').contains(document.activeElement);
  view = viewOf(
    next.split('/')[0] ?? '',
    VIEWS.map(([id]) => id),
  );
  paint();
  if (inside && view !== before) focusTitle();
  if (view !== before) window.scrollTo(0, 0);
  if (view !== before) byId('filtered').textContent = '';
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
    queueMicrotask(() => {
      showUnmatched();
      if (current) showRows(current);
    });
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
    wallet: wallet ?? (noFreighter === true ? { status: 'missing' } : undefined),
    approver: settlingApprover(item.deposit, config.deployments),
    saved: isSaved(desk),
    claim: claims.get(tx),
    approval: sent.has(tx) ? 'unanswered' : signing.get(tx),
    failure: failures.get(tx),
    busy: acting !== undefined && acting !== tx,
    looking,
    progress: progressOf(item, flight, leg, { customers: config.customers, approvers, now: now() }),
    rule: ruleOf(item.deposit, config.deployments),
    approvers,
  });
}

const hooks: DecisionHooks = {
  async check(action, id) {
    const item = strays().find((i) => i.deposit.txHash === id);
    if (!item) return { ok: false, unavailable: true, message: 'The deposit is no longer listed.' };
    const treasury = settlingTreasury(item.deposit, config.deployments);
    return trySettlement(
      action,
      item,
      new rpc.Server(TESTNET_RPC),
      treasury,
      wallet?.status === 'approver' ? wallet.address : approverOf(config.deployments, treasury),
      TESTNET_PASSPHRASE,
    );
  },
  approve: (action) => void approve(action),
  connect: () => void connect(true),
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

// True while a list is redrawn for the reader's own choice, which must not wait.
let asked = false;

function replace(id: string, element: Element, html: string): void {
  if (drawn.get(id) === html) return;
  redraw(element, html, asked);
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

// A row under a signed and sent decision must not still ask for it.
function asSent(item: StrayItem): StrayItem {
  const flight = flights.get(item.deposit.txHash);
  if (!flight || flight.first || item.state === 'done') return item;
  return { ...item, state: 'approved', choice: flight.choice, deposit: { ...item.deposit, decisions: [] } };
}

function showOpen(desk: DeskView): void {
  const { open, done } = groupDesk(desk.items);
  const kept = done.find((i) => i.deposit.txHash === held && held === selected);
  const list = openView((kept ? [...open, kept] : open).map(asSent), {
    treasury: desk.treasury,
    customers: config.customers,
    picks: strayPicks,
    now: shownAt,
    query: searchText(),
    legs: watcher.legs,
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
    markCurrent(row, row.dataset['tx'] === selected ? 'true' : undefined);
  if (focused !== undefined) rowOf(focused)?.focus({ preventScroll: true });
  byId('count-open').textContent = String(visibleOpen(open, strayPicks, shownAt).length);
}

function showResolved(desk: DeskView): void {
  const { done } = groupDesk(desk.items);
  const found = searched(done, searchText(), desk.treasury, config.customers);
  const html =
    done.length > 0 && found.length === 0
      ? `<div class="card"><div class="empty">${icon('search')}<b>No resolved deposits match</b></div></div>`
      : resolvedTable(found, desk.treasury, config.customers, approvers, opened, watcher.legs, now());
  const focused = document.activeElement;
  replace('done', byId('strays-done'), html);
  for (const slot of byId('strays-done').querySelectorAll<HTMLElement>('[data-card]')) {
    const item = done.find((i) => i.deposit.txHash === slot.dataset['card']);
    if (item && opened.has(item.deposit.txHash)) showRow(item, slot, desk);
  }
  if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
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
  for (const slot of document.querySelectorAll<HTMLElement>('[data-offline]')) {
    slot.classList.toggle('warn', failed);
    slot.classList.toggle('info', !failed);
    const html = !failed && slot.closest('[data-view="home"]') ? '' : notice;
    if (slot.dataset['html'] !== html) slot.innerHTML = slot.dataset['html'] = html;
  }
}

function showRows(next: DeskView): void {
  shownAt = shownTime(Date.now(), next);
  rows = paymentRows(next.items, next.treasury, config.customers, transit, shownAt, watcher.legs);
  showPayments();
  replace('customers', byId('customers-body'), customersHtml(deployments, config.customers, rows, savedAt()));
  replace(
    'treasury',
    byId('treasury-body'),
    treasuryList(deployments, config.treasury, rows, savedAt(), chainBalance, booked),
  );
  showHome();
  applySearch();
  search.refresh();
}

function showPayments(): void {
  paying.query = control('top-search', HTMLInputElement).value;
  paying.saved = failed ? savedAt() : undefined;
  replace('payments', byId('payments-body'), paymentsHtml(rows, paying, shownAt));
  const { label, disabled } = exportButton(rows, paying, shownAt);
  const button = control('export', HTMLButtonElement);
  button.innerHTML = `${icon('out')}${label}`;
  button.disabled = disabled;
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

const tried = (step?: TryStep): TryStep[] => tryDone(localStorage, Object.keys(localStorage), step);

function showHome(): void {
  const fresh = landings(rows, isLive(current, failed), Date.now());
  const html = homeHtml(
    rows,
    transit,
    shownAt,
    period,
    failed,
    chainBalance,
    savedAt(),
    sandboxed && localStorage.getItem(TRY_KEY) === null ? tried() : undefined,
    mine,
    fresh,
    current?.unread,
  );
  replace('home', byId('home-body'), html);
  const news = sayDelayed(rows, transit?.failed);
  if (news !== undefined) byId('delayed-said').textContent = news;
  const updated = failed ? '' : current && isSaved(current) ? 'Updating' : updatedText(readAt);
  for (const slot of document.querySelectorAll('[data-upd]'))
    slot.innerHTML = updated === '' ? '' : `${icon('clock')}${updated}`;
}

function applySearch(): number {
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
  return shown;
}

async function readSources(items: DeskView['items']): Promise<void> {
  reading += 1;
  const turn = ++sourcesTurn;
  try {
    const read = await readTransit(readers, arrivedVia(items, lookup), localStorage);
    if (turn < sourcesShown) return;
    sourcesShown = turn;
    transit = { ...read, at: Math.floor(Date.now() / 1000) };
    if (current) showRows(current);
  } finally {
    reading -= 1;
  }
}

const agrees = (view: DeskView, chain: readonly ChainBalance[]): boolean => booksOf(view) === sumOf(chain);

async function reread(): Promise<void> {
  reading += 1;
  try {
    const turn = await rereadTurn({
      shown: () => current && { view: current, chain: chainBalance, transit },
      newer: (view) => readNewer(rpcFetch, config, view, { approvals, approvers, lookup }),
      chain: readChain,
      agrees,
      arrived: (items) => arrivedVia(items, lookup),
    });
    if (!turn) return;
    if (turn.behind) {
      await refresh();
      return;
    }
    waits.ran(turn.complete);
    if (!turn.complete && !turn.changed) return;
    current = turn.view;
    chainBalance = turn.chain;
    transit = turn.transit;
    if (turn.complete) readAt = shownTime(Date.now(), current);
    keepDesk(localStorage, config, current, readAt);
    if (turn.changed) show(current);
    else {
      showRows(current);
      byId('status').innerHTML = statusLine(current, readAt);
    }
  } catch (error) {
    console.warn(error);
    waits.ran(false);
  } finally {
    reading -= 1;
  }
}

function showWallet(): void {
  const toast = byId('wallet-status');
  window.clearTimeout(toastTimer);
  toast.innerHTML = wallet
    ? `<span>${walletHtml(wallet, sandboxed)}</span><button class="btn icb" type="button" data-toast-close aria-label="Dismiss">${icon('x')}</button>`
    : '';
  byId('wal').innerHTML = connectButton(wallet, noFreighter);
  if (wallet) toastTimer = window.setTimeout(expireToast, TOAST_MS);
}

function expireToast(): void {
  const toast = byId('wallet-status');
  if (toast.contains(document.activeElement)) toastTimer = window.setTimeout(expireToast, TOAST_MS);
  else toast.replaceChildren();
}

function focusWallet(): void {
  if (byId('wal').hidden) focusTitle();
  else byId('wal').querySelector<HTMLElement>('button, a')?.focus();
}

async function connect(fromCard = false): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>('button#connect');
  const hadFocus = button !== null && document.activeElement === button;
  if (button) button.disabled = true;
  looking = true;
  drawCards();
  wallet = await connectApprover(freighter, approvers, TESTNET_PASSPHRASE);
  looking = false;
  showWallet();
  if (fromCard && wallet.status === 'missing') byId('wallet-status').replaceChildren();
  if (current) show(current);
  if (button) button.disabled = false;
  if (hadFocus && (document.activeElement === button || document.activeElement === document.body)) focusWallet();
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
  const signer = wallet.address;
  const first = approvedBefore(item.deposit, action, signer);
  const by = (first ? `${approverName(first.id, approvers)} and ` : '') + approverLabel(wallet.name, signer);
  const waits = first === undefined && ruleOf(item.deposit, config.deployments).needsSecond === true;
  const flying = (hash: string): void => {
    held = tx;
    signing.delete(tx);
    flights.set(tx, { choice: action, by, at: now(), tx: hash, ...(waits && { first: true as const }) });
    showUnmatched();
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
  } else if (outcome.message === RECORDED) {
    flights.delete(tx);
    const approver = { kind: 'stellar' as const, id: signer };
    current &&= {
      ...current,
      items: current.items.map((i) =>
        i.status === 'stray' && i.deposit.txHash === tx ? withApproval(i, approver, action, now()) : i,
      ),
    };
  } else {
    flights.delete(tx);
    console.warn(outcome.message);
    if (outcome.unanswered) {
      unheard.set(tx, { action, signer });
      holdSent(sent, tx, now(), () => void refresh());
    } else {
      signing.set(tx, declined ? 'rejected' : 'failed');
      failures.set(tx, outcome.message);
    }
  }
  acting = undefined;
  if (!outcome.ok) showUnmatched();
  await refresh();
}

async function readDesk(auto: boolean): Promise<boolean> {
  const repeat = auto && failed;
  if (!repeat) byId('status').textContent = 'Reading the testnet.';
  reading += 1;
  try {
    const version = approvalsVersion;
    const readFrom = Math.floor(Date.now() / 1000);
    const [read, chain] = await readAgreeing(
      () => loadDesk(rpcFetch, config, undefined, { approvals, approvers, lookup }, snapshot),
      readChain,
      agrees,
    );
    chainBalance = chain;
    readAt = shownTime(Date.now(), read);
    current =
      version === approvalsVersion
        ? read
        : { ...read, items: await arrange(read.deposits, config, { approvals, approvers, lookup }) };
    failed = false;
    waits.ran(true);
    keepDesk(localStorage, config, read, readAt);
    for (const [tx, { action, signer }] of unheard) {
      const item = current.items.find((i) => i.deposit.txHash === tx);
      if (!item || !holdsVote(item.deposit, action, signer)) continue;
      unheard.delete(tx);
      sent.delete(tx);
    }
    releaseSent(sent, readFrom);
    show(current);
    void readSources(current.items);
    return true;
  } catch {
    // Nothing changed, so a repeat failure draws nothing.
    if (repeat) return false;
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
    return false;
  } finally {
    reading -= 1;
  }
}

const refresh = retrying(readDesk);

async function showSaved(): Promise<void> {
  const signed = { approvals, approvers };
  current = (await savedDesk(localStorage, config, signed))?.view ?? (await snapshotDesk(snapshot, config, signed));
  show(current);
}

async function retry(): Promise<void> {
  const pressed = document.activeElement?.closest<HTMLElement>('[data-retry]');
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-retry]')) {
    button.disabled = true;
    button.textContent = 'Retrying';
  }
  await Promise.all([refresh(), sandboxRefresh?.()]);
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-retry]')) {
    button.disabled = false;
    button.textContent = 'Retry';
  }
  if (pressed && (document.activeElement === pressed || document.activeElement === document.body)) {
    const next = pressed.isConnected
      ? pressed
      : document.querySelector<HTMLElement>(`[data-view="${view}"] [data-retry]`);
    if (next) next.focus({ preventScroll: true });
    else focusTitle();
  }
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
    focusHeading(byId('home-body'));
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
  const customers = applySearch();
  paying.page = 0;
  showPayments();
  showUnmatched();
  followSelection();
  if (view === 'payments') sayPayments();
  else byId('filtered').textContent = view === 'customers' ? customersLine(customers) : '';
}
const customersLine = (count: number): string =>
  count === 0 ? 'No customers match' : `${String(count)} ${count === 1 ? 'customer' : 'customers'}`;
function sayPayments(): void {
  byId('filtered').textContent = filterLine(rows, paying, shownAt);
}
function runSearch(move = true): void {
  if (move && searchBox.value.trim() !== '' && !['payments', 'customers', 'unmatched'].includes(view))
    go('payments', true);
  refilter();
}
function clearSearch(): void {
  search.close();
  setSearching(false);
  if (searchBox.value === '') return;
  searchBox.value = '';
  refilter();
}
const PAGES: readonly Page[] = [
  ...VIEWS.map(([id, label]) => ({ label, view: id })),
  { label: 'Find a deposit', href: 'deposit.html' },
];
function showPick(pick: Suggestion): void {
  if (pick.href !== undefined) {
    location.assign(pick.href);
    return;
  }
  searchBox.value = pick.find ?? '';
  go(pick.view ?? '', true);
  refilter();
  if (pick.open === undefined) {
    focusTitle();
    return;
  }
  const row = document.querySelector<HTMLElement>(pick.open);
  if (row?.getAttribute('aria-expanded') === 'false') row.click();
  row?.focus();
}
const search = mountSearch({
  box: searchBox,
  list: byId('top-suggest'),
  customers: config.customers,
  pages: PAGES,
  picks: paying.picks,
  rows: () => rows,
  now: () => shownAt,
  menuOpen: () => byId('side').classList.contains('open'),
  setSearching,
  submit: () => {
    runSearch();
    setSearching(false);
  },
  show: showPick,
});
const typed = debounce(() => {
  if (searchBox.value !== applied) runSearch(!search.pagesOnly());
}, SEARCH_MS);
searchBox.addEventListener('input', typed);
byId('search-open').addEventListener('click', () => {
  setSearching(!(topBar?.classList.contains('searching') ?? false));
});
document.addEventListener('click', ({ target }) => {
  if (!(target instanceof Element) || !target.closest('[data-clear-search]')) return;
  clearSearch();
  if (phone.matches) focusTitle();
  else searchBox.focus();
});
byId('export').addEventListener('click', () => {
  paying.query = searchBox.value;
  download('payments', paymentsCsv(filterPayments(rows, paying, shownAt)));
});
function download(name: string, csv: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = savedAt() === undefined ? `${name}.csv` : `${name}-saved.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) watcher.again();
});
document.addEventListener('click', ({ target }) => {
  if (!(target instanceof Element) || !target.closest('#export-strays') || !current) return;
  const { paid, open, done } = groupDesk(current.items);
  const resolved = tab === 'done';
  const earlier = [...paid, ...done];
  download(
    resolved ? 'resolved' : 'unmatched',
    resolved
      ? resolvedCsv(done, current.treasury, config.customers, approvers, earlier, now(), watcher.legs)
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
    pickFacet(picks, facet, value);
    asked = true;
    redraw();
    asked = false;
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
  sayPayments();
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
});
phone.addEventListener('change', () => {
  setMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (!byId('side').classList.contains('open')) return;
  if (event.key === 'Escape') {
    setMenu(false);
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
  if (origin?.closest('[data-toast-close]')) {
    const hadFocus = byId('wallet-status').contains(document.activeElement);
    byId('wallet-status').replaceChildren();
    if (hadFocus) focusWallet();
  }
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
function showWaiting(): void {
  const scrolled = (): boolean => {
    const card = document.querySelector('#sandbox-body .det:not(.hist-row, .pending)');
    card?.scrollIntoView({ block: 'nearest' });
    return card !== null;
  };
  untilDrawn(byId('sandbox-body'), () => view !== 'sandbox' || scrolled());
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
    if (go_.dataset['waiting'] !== undefined) showWaiting();
  }
});
onRevisit(window, () => {
  if (current) showHome();
});
const openTestCard = (): boolean => {
  const slot = document.getElementById('sandbox-card');
  return slot?.hidden === false && slot.dataset['over'] !== 'true';
};
const idle = idleClock(window);
window.setInterval(() => {
  const state = {
    hidden: document.hidden,
    view,
    live: isLive(current, failed),
    card: openTestCard(),
    dialog: document.querySelector('dialog[open]') !== null,
    reading: reading > 0,
    idleMs: idle(),
  };
  if (!rereadDue(state)) return;
  if (view === 'sandbox') void sandboxRefresh?.();
  else if (!waits.skips()) void reread();
}, REREAD_MS);
window.addEventListener('hashchange', () => {
  arrive(location.hash);
});
arrive(location.hash || '#home');
showWallet();
void showSaved().then(() => refresh());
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
  watchSettled(byId('sandbox-body'), tried().includes('settle'), () => {
    tried('settle');
    if (current) showHome();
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
      const next = onTestPayment(mine, payment, arrived, tried);
      if (!next) return;
      mine = next;
      if (current) showHome();
      if (!arrived)
        setTimeout(
          () => {
            if (mine?.txHash !== payment.txHash || mine.arrived) return;
            mine = { ...mine, late: true };
            if (current) showHome();
          },
          Math.min((payment.sentAt + GIVE_UP_S) * 1000 - Date.now(), GIVE_UP_S * 1000),
        );
    },
    () => {
      if (failed) void refresh();
    },
  );
