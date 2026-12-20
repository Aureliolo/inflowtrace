import { CHAINS, STELLAR_EXPLORER } from '../burn/chains.ts';
import type { DeskItem } from '../demo/demo.ts';
import { amountHtml, escapeHtml, when } from '../demo/page.ts';
import { displayAddress } from '../recovery/address.ts';
import { namedId } from '../recovery/classify.ts';
import { chainLabel, formatUsdc, moneyText, underMinimum } from '../recovery/format.ts';
import type { Customer, SourceChain, Treasury } from '../recovery/types.ts';
import { amountFacet, applyFacets, chipsHtml, dateFacet, idQuery, type Facet, type Picks } from './filters.ts';
import { SETTLED_BADGES } from './badges.ts';
import { icon } from './icons.ts';
import { PAYOUT_LABEL, reasonOf, who } from './stray-rows.ts';
import { shortId } from './shared.ts';
import { isDelayed, type Transit } from './transit.ts';

export type PaymentStatus = 'Credited' | 'Unmatched' | 'Refunded' | 'Released' | 'Paid out' | 'Received' | 'In transit' | 'Delayed';

export const RECEIVED_LABEL = 'Received outside a recorded deposit';

export interface PaymentRow {
  status: PaymentStatus;
  amount: bigint;
  customer: string;
  customerId?: bigint;
  name?: string;
  sender?: string;
  domain: SourceChain;
  time: number;
  stellarTx?: string;
  refundTx?: string;
  sourceTx?: string;
  reason?: string;
  belowMinimum?: true;
  unrecorded?: true;
  outAt?: number;
}

const BURN_TO_STELLAR = 10n;

const BADGES: Record<PaymentStatus, string> = {
  ...SETTLED_BADGES,
  Released: `<span class="badge info">${icon('check')}Released</span>`,
  Received: `<span class="badge info">${icon('down')}Received</span>`,
  Delayed: `<span class="badge warn">${icon('alert')}Delayed</span>`,
  Unmatched: `<a class="badge warn" href="#unmatched" data-go="unmatched">Unmatched${icon('chev')}</a>`,
  'In transit': `<span class="badge info">${icon('clock')}In transit</span>`,
};

export const statusBadge = (status: PaymentStatus): string => BADGES[status];

const OPEN: ReadonlySet<PaymentStatus> = new Set(['In transit', 'Delayed']);
export const landed = (row: PaymentRow): boolean => row.status === 'Credited' || row.status === 'Released';
export const arrivedRows = (rows: readonly PaymentRow[]): PaymentRow[] => rows.filter((row) => !OPEN.has(row.status));

const unrecordedDeposit = (item: DeskItem): boolean => item.status !== 'paid' && item.deposit.chain?.cctp === undefined && namedId(item.deposit) === null;

function arrived(item: DeskItem, customers: readonly Customer[], treasury: Treasury): PaymentRow[] {
  if (item.status === 'own') return [];
  const { deposit } = item;
  const base = { amount: deposit.amount, sender: displayAddress(deposit.sender), domain: deposit.sourceChain, time: deposit.ledgerTime, stellarTx: deposit.txHash, ...(deposit.chain?.cctp?.burnTx !== undefined && { sourceTx: deposit.chain.cctp.burnTx }), ...(unrecordedDeposit(item) && { unrecorded: true as const }) };
  const settled = deposit.chain?.settled;
  const below = settled?.kind !== 'payout' && deposit.amount < treasury.minAmount ? { belowMinimum: true as const } : {};
  const out: PaymentRow[] = settled?.kind === 'payout' ? [{ ...base, amount: settled.amount ?? deposit.amount, time: settled.at ?? base.time, status: 'Paid out', customer: PAYOUT_LABEL, refundTx: settled.txHash }] : [];
  if (item.status === 'paid') return [...out, { ...base, ...below, status: 'Credited', ...who(item.customerId, customers) }];
  if (settled === undefined) return [{ ...base, ...below, status: 'Unmatched', ...who(namedId(deposit), customers), reason: reasonOf(item, treasury) }];
  if (settled.kind === 'payout') return [...out, { ...base, status: 'Received', customer: RECEIVED_LABEL }];
  const moved = { ...(settled.at !== undefined && { outAt: settled.at }), refundTx: settled.txHash };
  if (settled.kind === 'credit') return [{ ...base, status: 'Credited', ...who(settled.customerId ?? namedId(deposit), customers), ...below }];
  return [{ ...base, status: settled.kind === 'release' ? 'Released' : 'Refunded', ...who(settled.customerId ?? namedId(deposit), customers), ...moved, ...below }];
}

export function paymentRows(items: readonly DeskItem[], treasury: Treasury, customers: readonly Customer[], transit: Transit | undefined, now: number): PaymentRow[] {
  const landed = items.filter((item) => treasury.assets.includes(item.deposit.asset)).flatMap((item) => arrived(item, customers, treasury));
  const waiting = (transit?.burns ?? []).map((burn): PaymentRow => ({ status: isDelayed(burn, now) ? 'Delayed' : 'In transit', amount: burn.amount * BURN_TO_STELLAR, domain: burn.domain, time: burn.time, sourceTx: burn.tx, ...who(burn.customerId, customers) }));
  return [...landed, ...waiting].sort((a, b) => b.time - a.time);
}

export interface Totals {
  credited: bigint;
  unmatched: bigint;
  received: bigint;
  paidOut: bigint;
  balance: bigint;
  inflow: bigint;
  other: bigint;
  outgoing: bigint;
  moving: bigint;
  waiting: number;
  delayed: number;
}

const INCOMING: readonly PaymentStatus[] = ['Credited', 'Unmatched', 'Refunded', 'Released', 'Received'];

export function totals(rows: readonly PaymentRow[]): Totals {
  const sum = (keep: (row: PaymentRow) => boolean): bigint => rows.filter(keep).reduce((total, row) => total + row.amount, 0n);
  const status = (...statuses: PaymentStatus[]) => (row: PaymentRow): boolean => statuses.includes(row.status);
  const credited = sum(status('Credited'));
  const unmatched = sum(status('Unmatched'));
  const received = sum(status('Received'));
  const paidOut = sum(status('Paid out'));
  return {
    credited,
    unmatched,
    received,
    paidOut,
    balance: credited + unmatched + received - paidOut,
    inflow: sum((row) => INCOMING.includes(row.status) && row.unrecorded !== true),
    other: sum((row) => INCOMING.includes(row.status) && row.unrecorded === true),
    outgoing: sum(status('Refunded', 'Released', 'Paid out')),
    moving: sum(status('In transit', 'Delayed')),
    waiting: rows.filter((row) => OPEN.has(row.status)).length,
    delayed: rows.filter((row) => row.status === 'Delayed').length,
  };
}

export const usdc = (units: bigint): string => `${amountHtml(units)} USDC`;
export const rowAmount = (row: PaymentRow): string => `${row.status === 'Paid out' ? '−' : ''}${row.belowMinimum === true ? `${underMinimum(row.amount)} USDC` : usdc(row.amount)}`;
const stellarLink = (tx: string): string => `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;
export const dateOf = (time: number): string => when({ ledgerTime: time });
export const dayOf = (time: number): string => new Date(time * 1000).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
export const asOfHtml = (time: number | undefined): string => (time === undefined || time <= 0 ? '' : `<span class="asof">As of ${dayOf(time)}</span>`);
export const IN_TRANSIT_UNKNOWN = 'In transit unknown, live read failed.';
export const customerCell = (row: Pick<PaymentRow, 'customer' | 'name'>): string => (row.name === undefined ? escapeHtml(row.customer) : `${escapeHtml(row.name)} <span class="muted">${escapeHtml(row.customer)}</span>`);

const shownAmount = (row: PaymentRow): string => moneyText(row.amount, row.belowMinimum === true ? row.amount + 1n : 0n);
const amountMatches = (row: PaymentRow, needle: string): boolean => (needle.includes('.') ? shownAmount(row).includes(needle) : shownAmount(row).split('.')[0] === needle);
const searchText = (row: PaymentRow): string => [row.customer, row.name ?? '', shownAmount(row), chainLabel(row.domain), row.sender ?? '', row.status].join(' ');
const HASH_MIN = 4;

function paymentRow(row: PaymentRow, i: number): string {
  const id = `x${String(i)}`;
  const network = chainLabel(row.domain);
  const search = searchText(row);
  const stellar = row.stellarTx === undefined ? '<span class="muted">Not yet on Stellar</span>' : stellarLink(row.stellarTx);
  const sender = row.sender === undefined ? '' : `<dt>Sender</dt><dd class="mono">${escapeHtml(row.sender)}</dd>`;
  const refund = row.refundTx === undefined ? '' : `<dt>${row.status === 'Paid out' ? 'Payout' : row.status === 'Released' ? 'Release payout' : 'Refund payout'}</dt><dd>${stellarLink(row.refundTx)}</dd>`;
  const stamp = dateOf(row.time);
  return `<tr${row.status === 'Paid out' ? ' class="out"' : ''} data-search="${escapeHtml(search)}"><td><button class="xb" type="button" aria-expanded="false" aria-controls="${id}">${icon('chev')}<span class="num">${rowAmount(row)}</span></button><div class="show-sm muted sm">${stamp}, ${network}</div></td><td>${statusBadge(row.status)}</td><td>${customerCell(row)}</td><td class="hide-sm mono">${row.sender === undefined ? '—' : escapeHtml(shortId(row.sender))}</td><td class="hide-sm">${network}</td><td class="hide-sm muted">${stamp}</td></tr><tr class="ex" id="${id}" hidden><td colspan="6"><dl class="kv"><dt>Stellar transaction</dt><dd>${stellar}</dd>${refund}${sender}<dt>Network</dt><dd>${network}</dd><dt>${OPEN.has(row.status) ? 'Sent' : 'Received'}</dt><dd>${stamp} UTC</dd></dl></td></tr>`;
}

const PAGE_SIZE = 10;
const STATUSES: readonly PaymentStatus[] = ['Credited', 'Unmatched', 'In transit', 'Delayed', 'Refunded', 'Released', 'Paid out', 'Received'];
const NETWORKS: readonly SourceChain[] = [...Object.values(CHAINS).map((chain) => chain.domain), 'stellar'];

const paymentFacets: readonly Facet<PaymentRow>[] = [
  dateFacet((row) => row.time),
  amountFacet((row) => row.amount),
  { id: 'status', label: 'Status', options: STATUSES.map((status) => [status, status]), matches: (row, value) => row.status === value },
  { id: 'network', label: 'Network', options: NETWORKS.map((domain) => [String(domain), chainLabel(domain)]), matches: (row, value) => String(row.domain) === value },
];

export interface PaymentsState {
  picks: Picks;
  query: string;
  page: number;
  saved?: number | undefined;
}

export const freshPayments: PaymentsState = { picks: {}, query: '', page: 0 };

export const filterPayments = (rows: readonly PaymentRow[], { picks, query }: PaymentsState, now: number): PaymentRow[] => {
  const needle = query.trim().toLowerCase();
  const id = idQuery(needle);
  const own = (row: PaymentRow): boolean => (id === undefined ? searchText(row).toLowerCase().includes(needle) : row.customer.split(' ').at(-1) === id);
  const match = (row: PaymentRow): boolean => own(row) || amountMatches(row, needle) || (needle.length >= HASH_MIN && [row.stellarTx, row.refundTx, row.sourceTx].some((tx) => tx?.toLowerCase().includes(needle) === true));
  return applyFacets(rows, paymentFacets, picks, now).filter(match);
};

export function exportWarning(rows: readonly PaymentRow[], state: PaymentsState, now: number): string | undefined {
  const total = arrivedRows(rows).length;
  const shown = arrivedRows(filterPayments(rows, state, now)).length;
  if (shown === 0) return 'No payments match the current search or filters, so the file would have no rows. Export it anyway?';
  return shown < total ? `Only ${String(shown)} of ${String(total)} payments match the current search or filters. Export just those?` : undefined;
}

const csvCell = (value: string): string => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

export function paymentsCsv(rows: readonly PaymentRow[]): string {
  const head = ['Amount (USDC)', 'Exact amount (USDC)', 'Movement', 'Status', 'Customer', 'Sender', 'Network', 'Date (ISO 8601, UTC)', 'Stellar transaction'];
  const shown = (row: PaymentRow): string => (row.belowMinimum === true ? underMinimum(row.amount) : moneyText(row.amount, 0n));
  const movements = (row: PaymentRow): { sign: string; at: number; tx: string | undefined }[] => {
    if (row.status === 'Paid out') return [{ sign: '-', at: row.time, tx: row.refundTx }];
    const leaving = row.status === 'Refunded' || row.status === 'Released' ? [{ sign: '-', at: row.outAt ?? row.time, tx: row.refundTx }] : [];
    return [{ sign: '', at: row.time, tx: row.stellarTx }, ...leaving];
  };
  const lines = rows.filter((row) => !OPEN.has(row.status)).flatMap((row) => movements(row).map(({ sign, at, tx }) => [`${sign}${shown(row)}`, `${sign}${formatUsdc(row.amount)}`, sign === '' ? 'In' : 'Out', row.status, row.customer, row.sender ?? '', chainLabel(row.domain), new Date(at * 1000).toISOString(), tx ?? ''].map(csvCell).join(',')));
  return [head.join(','), ...lines].join('\n');
}

export function paymentsHtml(rows: readonly PaymentRow[], state: PaymentsState = freshPayments, now: number = Math.floor(Date.now() / 1000)): string {
  const t = totals(rows);
  const recon = `<p class="recon">${asOfHtml(state.saved)}${state.saved === undefined ? '' : ' '}Balance <b>${usdc(t.balance)}</b> is credited <b>${amountHtml(t.credited)}</b> plus unmatched <b>${amountHtml(t.unmatched)}</b>${t.received > 0n ? ` plus ${RECEIVED_LABEL.toLowerCase()} <b>${amountHtml(t.received)}</b>` : ''}${t.paidOut > 0n ? ` less paid out <b>${amountHtml(t.paidOut)}</b>` : ''}.${t.other > 0n || t.outgoing > 0n ? ` That is recorded inflow <b>${amountHtml(t.inflow)}</b> plus ${RECEIVED_LABEL.toLowerCase()} <b>${amountHtml(t.other)}</b> less refunded, released or paid out <b>${amountHtml(t.outgoing)}</b>.` : ''} ${state.saved !== undefined ? IN_TRANSIT_UNKNOWN : t.moving === 0n ? 'Nothing in transit.' : `In transit <b>${amountHtml(t.moving)}</b> has not reached the treasury.`}</p>`;
  if (rows.length === 0) return `${recon}<div class="tbl"><div class="empty">${icon('card')}<b>No payments yet</b></div></div>`;
  const matches = filterPayments(rows, state, now);
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const page = Math.min(state.page, pages - 1);
  const first = page * PAGE_SIZE;
  const shown = matches.slice(first, first + PAGE_SIZE);
  const chips = chipsHtml(paymentFacets, state.picks);
  const table = shown.length === 0 ? '<div class="empty"><b>No payments match</b></div>' : `<table><thead><tr><th>Amount</th><th>Status</th><th>Customer</th><th class="hide-sm">Sender</th><th class="hide-sm">Network</th><th class="hide-sm">Date (UTC)</th></tr></thead><tbody>${shown.map(paymentRow).join('')}</tbody></table>`;
  const range = matches.length === 0 ? '0' : `${String(first + 1)}-${String(first + shown.length)}`;
  const pager = matches.length === 0 ? '' : `<div class="pg"><span>Showing ${range} of ${String(matches.length)}</span><span class="acts"><button class="btn" type="button" data-ppage="-1"${page === 0 ? ' disabled' : ''}>Previous</button><button class="btn" type="button" data-ppage="1"${page >= pages - 1 ? ' disabled' : ''}>Next</button></span></div>`;
  return `${recon}${chips}<div class="tbl">${table}${pager}</div>`;
}