import './polyfill.ts';
import * as freighter from '@stellar/freighter-api';
import { Networks, rpc } from '@stellar/stellar-sdk';
import customersJson from '../../data/customers.json?raw';
import deploymentsJson from '../../data/deployments.json?raw';
import approversJson from '../../data/approvers.json?raw';
import { approverOf } from '../deploy/record.ts';
import snapshotJson from '../../data/desk-snapshot.json?raw';
import { groupDesk, type StrayItem } from '../desk/html.ts';
import { REFUND_LEG_ENDPOINT, parseConfig } from './config.ts';
import { parseApprovals, parseApprovers } from '../recovery/approve.ts';
import { parseDeposits } from '../recovery/load.ts';
import type { Decision } from '../recovery/decide.ts';
import { holdSent, releaseSent, type StrayAction } from './actions.ts';
import { approvedBefore, holdsVote, ruleOf, withApproval, withVoteTx } from './approvals.ts';
import { linkedClaim, readDeskClaim, type ClaimRead } from './claim-reader.ts';
import { claimLine, moreHtml } from './decision-card.ts';
import { mountDecisionCard, type DecisionHooks } from './decision-card-mount.ts';
import { holdsCode } from './deposit-model.ts';
import { approveChoice, approverLabel, issuedBy, progressOf, unmatchedView, type Flight } from './unmatched.ts';
import { GIVE_UP_S, legMemory, refundWatcher } from './sandbox-model.ts';
import {
  approvalsNote,
  arrange,
  asSaved,
  failureLine,
  isSaved,
  keepDesk,
  loadDesk,
  offlineHtml,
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
import { mountDeskMenu } from './desk-menu.ts';
import { applySearch, mountDeskSearch } from './desk-search.ts';
import { deskShell, type DeskViews } from './desk-shell.ts';
import { connectApprover, connectButton, walletHtml, type Wallet } from './freighter.ts';
import { icon } from './icons.ts';
import { arrivedVia, cachedLookup, circleFetch, circleLine, irisLookup } from './iris.ts';
import { readBalance } from '../scan/balance.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { createSettler } from '../refund/stellar.ts';
import { trySettlement } from './simulate.ts';
import {
  delayedNews,
  homeHtml,
  landingTracker,
  PERIODS,
  updatedText,
  type Example,
  type Mine,
  type Period,
} from './home.ts';
import { REREAD_MS, idleClock, isLive, onRevisit, onTestPayment, rereadDue } from './home-live.ts';
import { backoff, keepBurns, readAgreeing, rereadTurn, shownTime } from './reread.ts';
import { customersHtml, mountPayLink } from './customers.ts';
import {
  exportButton,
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
import { pickFacet, rangeOf, type Picks } from './filters.ts';
import { readTransit, sourceTransport, type Transit } from './transit.ts';
import { evmReader, receiverBytes32, type TimedReader } from '../watch/reader.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { mountMemos } from './memos.ts';
import { mountSandbox } from './sandbox.ts';
import { retrying, wait } from './retry.ts';
import {
  depositHash,
  linkedTx,
  movedAddress,
  openView,
  noMatch,
  resolvedTable,
  searched,
  straysCsv,
  visibleOpen,
  approverName,
} from './stray-rows.ts';
import { treasuryList } from './treasury.ts';
import {
  rpcFetch,
  byId,
  irisFetch,
  control,
  initCopy,
  initMenus,
  initExpand,
  initTheme,
  onLatest,
  detailEntry,
  redraw,
  untilDrawn,
} from './shared.ts';
import { mountWalletToast } from './wallet-toast.ts';

const config = parseConfig(deploymentsJson, customersJson);
const sharedLine = circleLine();
const circle = circleFetch(irisFetch, undefined, sharedLine);
const lookup = cachedLookup(irisLookup(circle.fetch), localStorage);
const testCircle = circleFetch(irisFetch, undefined, sharedLine);
let circleSilent = false;
const approvers = parseApprovers(approversJson);
const snapshot = parseDeposits(snapshotJson);
let approvals: Decision[] = [];
let current: DeskView | undefined;
let failed = false;
let sandboxRefresh: ((auto?: boolean) => Promise<void>) | undefined;
let rereadAt = Date.now();
let approvalsVersion = 0;
let wallet: Wallet | undefined;
let noFreighter: boolean | undefined;
let looking = false;
let acting: string | undefined;
let transit: Transit | undefined;
let rows: readonly PaymentRow[] = [];
let mine: Mine | undefined;
let example: Example = { state: 'reading' };
let openExample: (() => void) | undefined;
const landings = landingTracker();
let reading = 0;
let sourcesTurn = 0;
let sourcesShown = 0;
const waits = backoff();
const now = (): number => Math.floor(Date.now() / 1000);
let shownAt = now();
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
let tab: 'open' | 'done' = 'open';
let selected: string | undefined;
let detail = false;
let held: string | undefined;
let openCard: ReturnType<typeof mountDecisionCard> | undefined;
const rowCards = new Map<string, { host: HTMLElement; card: ReturnType<typeof mountDecisionCard> }>();
const opened = new Set<string>();
const flights = new Map<string, Flight>();
const voteTxs = new Map<string, string>();
const signing = new Map<string, 'signing' | 'rejected' | 'failed'>();
const failures = new Map<string, string>();
const claims = new Map<string, ClaimRead>();
const drawn = new Map<string, string>();
const phone = window.matchMedia('(max-width: 860px)');
const sayDelayed = delayedNews();
const sandboxed = config.deployments.sandbox !== undefined;
const sent = new Map<string, number>();
const unheard = new Map<string, { action: StrayAction; signer: string }>();
const showToast = mountWalletToast();
let view = 'home';
let memosMounted = false;
let memoDemo = false;
let wanted: string | undefined;
let wantedClaim: string | undefined;
let claimTurn = 0;
// True while a list is redrawn for the reader's own choice, which must not wait.
let asked = false;
let chainBalance: readonly ChainBalance[] | undefined;

const VIEWS: DeskViews = [
  ['home', 'Home', 'home'],
  ['payments', 'Payments', 'card'],
  ['unmatched', 'Unmatched', 'alert'],
  ['memos', 'Missing memos', 'memo'],
  ['customers', 'Customers', 'wallet'],
  ...(sandboxed ? [['sandbox', 'Test mode', 'flask'] as const] : []),
  ['treasury', 'Treasury', 'vault'],
];
const { deployments } = config;

byId('app').innerHTML = deskShell(VIEWS, sandboxed);
initTheme();
initCopy();
initMenus();
initExpand();
mountPayLink(config, () => rows);

const TESTNET = `${icon('flask')}Testnet. Test USDC, no real money.`;
const MAINNET = `${icon('memo')}Reads the real Stellar network. Sends nothing.`;

function markCurrent(element: Element, value: 'page' | 'true' | undefined): void {
  if (value === undefined) element.removeAttribute('aria-current');
  else element.setAttribute('aria-current', value);
}

const DEMO = `${icon('flask')}Testnet. Nothing is sent from this page.`;

function paintNet(): void {
  const memos = memoDemo ? DEMO : MAINNET;
  byId('net').innerHTML = view === 'memos' ? memos : TESTNET;
  byId('net').toggleAttribute('data-live', view === 'memos' && !memoDemo);
}
function paint(): void {
  document.title = `${VIEWS.find(([id]) => id === view)?.[1] ?? 'Home'} | Inflowtrace`;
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
  if (view !== before && !['payments', 'customers', 'unmatched'].includes(view)) search.clear();
  if (view !== before && view === 'unmatched') showUnmatched();
  forgetLink();
  const tx = view === 'unmatched' ? linkedTx(`#${next}`) : undefined;
  const address = tx === undefined ? `#${view}` : depositHash(tx);
  if (location.hash !== address) history[push ? 'pushState' : 'replaceState'](null, '', address);
}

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
  circle.renew();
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
  if (answered && !found) byId('link-note').textContent = 'This deposit is not in the list. Try Find a deposit.';
}

function addressDeposit(tx: string): void {
  if (!phone.matches) history.replaceState(null, '', depositHash(tx));
  else strayEntry.enter(depositHash(tx));
}

function followSelection(): void {
  const address = view === 'unmatched' && tab === 'open' ? movedAddress(location.hash, selected) : undefined;
  if (address !== undefined) history.replaceState(history.state, '', address);
}

const strayEntry = detailEntry('stray');

const strays = (): StrayItem[] => current?.items.filter((i): i is StrayItem => i.status === 'stray') ?? [];

const searchText = (): string => control('top-search', HTMLInputElement).value;

const watcher = refundWatcher({
  pending: () => [],
  refresh: () => refresh(),
  fetchFn: (url) => fetch(url),
  endpoint: REFUND_LEG_ENDPOINT,
  now,
  wait,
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
  const { paid, open, done } = groupDesk(desk.items);
  const shownView = unmatchedView(item, {
    others: open.filter((i) => !flights.has(i.deposit.txHash) && !sent.has(i.deposit.txHash)),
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
  const stayed = held === tx && !flight && shownView.progress?.state === 'resolved';
  return withVoteTx({ ...shownView, ...(stayed && { stayed: true as const }) }, voteTxs.get(tx));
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
      Networks.TESTNET,
    );
  },
  approve: (action) => void approve(action),
  connect: () => void connect(true),
  lookAgain: () => void refresh(),
  holdsCode,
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
  if (kept) watch(kept);
  const list = openView((kept ? [...open, kept] : open).map(asSent), {
    ...(kept && { stays: kept.deposit.txHash }),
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
  // The card on screen stays when someone else settles it. Saved data was never current, so it holds nothing.
  if (view === 'unmatched' && !isSaved(desk) && (detail || !phone.matches)) held = selected;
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
      ? noMatch('No resolved deposits match', searchText())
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

const CIRCLE_SILENT = offlineHtml(
  'Circle has not answered, so some sending transactions and payments in transit may be missing.',
);

function showOffline(next: DeskView): void {
  const notice = !failed
    ? isSaved(next)
      ? savedNote(next)
      : ''
    : next.recordedOnly === true
      ? recordedNotice(next)
      : staleNotice(savedAt());
  for (const slot of document.querySelectorAll<HTMLElement>('[data-offline]')) {
    const missing =
      circleSilent && !failed && !isSaved(next) && !slot.closest('[data-view="customers"], [data-view="treasury"]');
    slot.classList.toggle('warn', failed || missing);
    slot.classList.toggle('info', !failed && !missing);
    const quiet = !failed && slot.closest('[data-view="home"]');
    const html = missing ? CIRCLE_SILENT : quiet ? '' : notice;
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
  const fresh = landings(rows, isLive(current, failed), Date.now());
  const html = homeHtml({
    rows,
    transit,
    now: shownAt,
    period,
    offline: failed,
    chain: chainBalance,
    saved: savedAt(),
    example: sandboxed ? example : undefined,
    mine,
    fresh,
    unread: current?.unread,
  });
  replace('home', byId('home-body'), html);
  const news = sayDelayed(rows, transit?.failed);
  if (news !== undefined) byId('delayed-said').textContent = news;
  const updated = failed ? '' : current && isSaved(current) ? 'Updating' : updatedText(readAt);
  for (const slot of document.querySelectorAll('[data-upd]'))
    slot.innerHTML = updated === '' ? '' : `${icon('clock')}${updated}`;
}

async function readSources(items: DeskView['items'], unlinked = false): Promise<void> {
  reading += 1;
  const turn = ++sourcesTurn;
  try {
    circle.renew();
    const arrived = arrivedVia(items, lookup);
    let read = await readTransit(readers, arrived, localStorage);
    const silent = unlinked || circle.silent();
    if (silent) read = await keepBurns(transit, read, arrived);
    if (turn < sourcesShown) return;
    sourcesShown = turn;
    transit = { ...read, at: now() };
    circleSilent = silent;
    if (current) {
      showRows(current);
      showOffline(current);
    }
  } finally {
    reading -= 1;
  }
}

const agrees = (view: DeskView, chain: readonly ChainBalance[]): boolean => booksOf(view) === sumOf(chain);

async function reread(): Promise<void> {
  if (circleSilent) return refresh();
  reading += 1;
  try {
    circle.renew();
    const turn = await rereadTurn({
      shown: () => current && { view: current, chain: chainBalance, transit },
      newer: (view) => readNewer(rpcFetch, config, view, { approvals, approvers, lookup }),
      chain: readChain,
      agrees,
      arrived: (items) => arrivedVia(items, lookup),
    });
    if (!turn) return;
    circleSilent = circle.silent();
    if (current) showOffline(current);
    if (turn.behind) {
      await refresh();
      return;
    }
    waits.ran(turn.complete && !circleSilent);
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
  showToast(wallet ? walletHtml(wallet, sandboxed) : '');
  byId('wal').innerHTML = connectButton(wallet, noFreighter);
}

function focusWallet(): void {
  const onCard = byId('desk').querySelector<HTMLElement>('[data-a="connect"]');
  if (byId('wal').hidden) focusTitle();
  else if (onCard?.checkVisibility()) onCard.focus();
  else byId('wal').querySelector<HTMLElement>('button, a')?.focus();
}

async function connect(fromCard = false): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>('button#connect');
  const hadFocus = button !== null && document.activeElement === button;
  if (button) button.disabled = true;
  looking = true;
  drawCards();
  wallet = await connectApprover(freighter, approvers, Networks.TESTNET);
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
  const awaitsSecond = first === undefined && ruleOf(item.deposit, config.deployments).needsSecond === true;
  const flying = (hash: string): void => {
    held = tx;
    signing.delete(tx);
    flights.set(tx, { choice: action, by, at: now(), tx: hash, ...(awaitsSecond && { first: true as const }) });
    showUnmatched();
  };
  signing.set(tx, 'signing');
  drawCards();
  const { outcome, declined } = await approveChoice(
    action,
    item,
    wallet.signer,
    (key) =>
      createSettler({
        server: new rpc.Server(TESTNET_RPC),
        signer: key,
        networkPassphrase: Networks.TESTNET,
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
  } else if (outcome.kind === 'recorded') {
    flights.delete(tx);
    if (outcome.signed) voteTxs.set(tx, outcome.signed.hash);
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
    const readFrom = now();
    circle.renew();
    const [read, chain] = await readAgreeing(
      () => loadDesk(rpcFetch, config, { signed: { approvals, approvers, lookup }, snapshot }),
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
    const unlinked = circle.silent();
    circleSilent = unlinked;
    keepDesk(localStorage, config, read, readAt);
    for (const [tx, { action, signer }] of unheard) {
      const item = current.items.find((i) => i.deposit.txHash === tx);
      if (!item || !holdsVote(item.deposit, action, signer)) continue;
      unheard.delete(tx);
      sent.delete(tx);
    }
    releaseSent(sent, readFrom);
    show(current);
    void readSources(current.items, unlinked).then(() => {
      waits.ran(!circleSilent);
    });
    return true;
  } catch (error) {
    console.warn(error);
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
    const shown = current;
    if (shown) {
      const [view, items] = await onLatest(
        () => current ?? shown,
        (from) => arrange(from.deposits, config, { approvals, approvers, ...(!isSaved(from) && { lookup }) }),
      );
      current = { ...view, items };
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
  if (target.closest('[data-send]')) document.querySelector<HTMLElement>('.tsend')?.click();
  if (target.closest('[data-example]')) {
    go('sandbox', true);
    openExample?.();
    showWaiting();
  }
});
document.addEventListener('change', ({ target }) => {
  if (target instanceof HTMLInputElement && target.id === 'approvals') void loadApprovals(target);
});
byId('wal').addEventListener('click', ({ target }) => {
  if (target instanceof Element && target.closest('button#connect')) void connect();
});
const search = mountDeskSearch({
  views: VIEWS,
  customers: config.customers,
  paying,
  phone,
  rows: () => rows,
  now: () => shownAt,
  view: () => view,
  go,
  showPayments,
  showUnmatched,
  followSelection,
  focusTitle,
});
byId('export').addEventListener('click', () => {
  paying.query = searchText();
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
    // A half typed date reads as empty, and redrawing then would erase the parts already typed.
    if (target instanceof HTMLInputElement && target.dataset['facet'] !== undefined && !target.validity.badInput) {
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
  search.sayPayments();
});
wireFacets('strays-open', strayPicks, () => {
  wanted = undefined;
  held = undefined;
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
const setMenu = mountDeskMenu(phone);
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
  if (!strayEntry.open() && detail) backToList();
});
byId('dc-back').addEventListener('click', () => {
  wanted = undefined;
  if (strayEntry.open()) history.back();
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
  const listed = open.some((i) => i.deposit.txHash === tx);
  if (listed && !visibleOpen(open, strayPicks, shownAt).some((i) => i.deposit.txHash === tx))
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
  const goTo = target instanceof Element ? target.closest<HTMLElement>('[data-go]') : null;
  if (goTo?.dataset['go']) {
    event.preventDefault();
    go(goTo.dataset['go'], true);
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
const rereadNow = (idleMs: number, returned = false): void => {
  if (returned && Date.now() - rereadAt < REREAD_MS) return;
  const state = {
    hidden: document.hidden,
    view,
    live: isLive(current, failed),
    card: openTestCard(),
    dialog: document.querySelector('dialog[open]') !== null,
    reading: reading > 0,
    idleMs,
  };
  if (!rereadDue(state)) return;
  rereadAt = Date.now();
  if (view === 'home') void sandboxRefresh?.(true);
  if (view === 'sandbox') void sandboxRefresh?.(returned);
  else if (!(returned ? waits.waiting() : waits.skips())) void reread();
};
window.setInterval(() => {
  rereadNow(idle());
}, REREAD_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) rereadNow(0, true);
});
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
  sandboxRefresh = mountSandbox(byId('sandbox-body'), config, {
    lookup: cachedLookup(irisLookup(testCircle.fetch), localStorage),
    circle: testCircle,
    sent: () => {
      go('sandbox', true);
    },
    onMine: (payment, arrived) => {
      const next = onTestPayment(mine, payment, arrived);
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
    recovered: () => {
      if (failed) void refresh();
    },
    onExample: (next, open) => {
      openExample = open;
      if (JSON.stringify(next) === JSON.stringify(example)) return;
      example = next;
      if (current) showHome();
    },
  });
