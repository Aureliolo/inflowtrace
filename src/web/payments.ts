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
import { PAYOUT_LABEL, reasonOf, settledAmount, who } from './stray-rows.ts';
import { shortId } from './shared.ts';
import { isDelayed, type Transit } from './transit.ts';

export type PaymentStatus = 'Credited' | 'Unmatched' | 'Refunded' | 'Paid out' | 'In transit' | 'Delayed';

export interface PaymentRow {
  status: PaymentStatus;
  amount: bigint;
  customer: string;
  customerId?: bigint;
  sender?: string;
  domain: SourceChain;
  time: number;
  stellarTx?: string;
  refundTx?: string;
  sourceTx?: string;
  reason?: string;
  belowMinimum?: true;
}

const BURN_TO_STELLAR = 10n;

const BADGES: Record<PaymentStatus, string> = {
  ...SETTLED_BADGES,
  Delayed: `<span class="badge warn">${icon('alert')}Delayed</span>`,
  Unmatched: `<a class="badge warn" href="#unmatched" data-go="unmatched">Unmatched${icon('chev')}</a>`,
  'In transit': `<span class="badge info">${icon('clock')}In transit</span>`,
};

export const statusBadge = (status: PaymentStatus): string => BADGES[status];

const OPEN: ReadonlySet<PaymentStatus> = new Set(['In transit', 'Delayed']);
const IN_TREASURY: readonly PaymentStatus[] = ['Credited'];
export const landed = (row: PaymentRow): boolean => IN_TREASURY.includes(row.status);
export const arrivedRows = (rows: readonly PaymentRow[]): PaymentRow[] => rows.filter((row) => !OPEN.has(row.status));

function arrived(item: DeskItem, customers: readonly Customer[], treasury: Treasury): PaymentRow | undefined {
  if (item.status === 'own') return undefined;
  const { deposit } = item;
  const base = { amount: settledAmount(deposit), sender: displayAddress(deposit.sender), domain: deposit.sourceChain, time: deposit.ledgerTime, stellarTx: deposit.txHash, ...(deposit.chain?.cctp?.burnTx !== undefined && { sourceTx: deposit.chain.cctp.burnTx }) };
  const settled = deposit.chain?.settled;
  const below = settled?.kind !== 'payout' && deposit.amount < treasury.minAmount ? { belowMinimum: true as const } : {};
  if (item.status === 'paid') return { ...base, ...below, status: 'Credited', ...who(item.customerId, customers) };
  if (settled === undefined) return { ...base, ...below, status: 'Unmatched', ...who(namedId(deposit), customers), reason: reasonOf(item, treasury) };
  const credited = settled.kind === 'credit' || settled.kind === 'release';
  const payout = settled.kind === 'payout';
  return { ...base, status: credited ? 'Credited' : payout ? 'Paid out' : 'Refunded', ...(payout ? { customer: PAYOUT_LABEL } : who(settled.customerId ?? namedId(deposit), customers)), ...(!credited && { refundTx: settled.txHash }), ...below };
}

export function paymentRows(items: readonly DeskItem[], treasury: Treasury, customers: readonly Customer[], transit: Transit | undefined, now: number): PaymentRow[] {
  const landed = items.filter((item) => treasury.assets.includes(item.deposit.asset)).flatMap((item) => arrived(item, customers, treasury) ?? []);
  const waiting = (transit?.burns ?? []).map((burn): PaymentRow => ({ status: isDelayed(burn, now) ? 'Delayed' : 'In transit', amount: burn.amount * BURN_TO_STELLAR, domain: burn.domain, time: burn.time, sourceTx: burn.tx, ...who(burn.customerId, customers) }));
  return [...landed, ...waiting].sort((a, b) => b.time - a.time);
}

export function totals(rows: readonly PaymentRow[]): { credited: bigint; unmatched: bigint; moving: bigint; waiting: number; delayed: number } {
  const sum = (...statuses: PaymentStatus[]): bigint => rows.filter((row) => statuses.includes(row.status)).reduce((total, row) => total + row.amount, 0n);
  return { credited: sum(...IN_TREASURY), unmatched: sum('Unmatched'), moving: sum('In transit', 'Delayed'), waiting: rows.filter((row) => OPEN.has(row.status)).length, delayed: rows.filter((row) => row.status === 'Delayed').length };
}

export const usdc = (units: bigint): string => `${amountHtml(units)} USDC`;
export const rowAmount = (row: PaymentRow): string => `${row.status === 'Paid out' ? '−' : ''}${row.belowMinimum === true ? `${underMinimum(row.amount)} USDC` : usdc(row.amount)}`;
const stellarLink = (tx: string): string => `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortId(tx))}</a>`;
export const dateOf = (time: number): string => when({ ledgerTime: time });

const shownAmount = (row: PaymentRow): string => moneyText(row.amount, row.belowMinimum === true ? row.amount + 1n : 0n);
const amountMatches = (row: PaymentRow, needle: string): boolean => (needle.includes('.') ? shownAmount(row).includes(needle) : shownAmount(row).split('.')[0] === needle);
const searchText = (row: PaymentRow): string => [row.customer, shownAmount(row), chainLabel(row.domain), row.sender ?? '', row.status].join(' ');
const HASH_MIN = 4;

function paymentRow(row: PaymentRow, i: number): string {
  const id = `x${String(i)}`;
  const network = chainLabel(row.domain);
  const search = searchText(row);
  const stellar = row.stellarTx === undefined ? '<span class="muted">Not yet on Stellar</span>' : stellarLink(row.stellarTx);
  const sender = row.sender === undefined ? '' : `<dt>Sender</dt><dd class="mono">${escapeHtml(row.sender)}</dd>`;
  const refund = row.refundTx === undefined ? '' : `<dt>${row.status === 'Paid out' ? 'Payout' : 'Refund payout'}</dt><dd>${stellarLink(row.refundTx)}</dd>`;
  const stamp = dateOf(row.time);
  return `<tr${row.status === 'Paid out' ? ' class="out"' : ''} data-search="${escapeHtml(search)}"><td><button class="xb" type="button" aria-expanded="false" aria-controls="${id}">${icon('chev')}<span class="num">${rowAmount(row)}</span></button><div class="show-sm muted sm">${stamp}, ${network}</div></td><td>${statusBadge(row.status)}</td><td>${escapeHtml(row.customer)}</td><td class="hide-sm mono">${row.sender === undefined ? '—' : escapeHtml(shortId(row.sender))}</td><td class="hide-sm">${network}</td><td class="hide-sm muted">${stamp}</td></tr><tr class="ex" id="${id}" hidden><td colspan="6"><dl class="kv"><dt>Stellar transaction</dt><dd>${stellar}</dd>${refund}${sender}<dt>Network</dt><dd>${network}</dd><dt>${OPEN.has(row.status) ? 'Sent' : 'Received'}</dt><dd>${stamp} UTC</dd></dl></td></tr>`;
}

const PAGE_SIZE = 10;
const STATUSES: readonly PaymentStatus[] = ['Credited', 'Unmatched', 'In transit', 'Delayed', 'Refunded', 'Paid out'];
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
}

export const freshPayments: PaymentsState = { picks: {}, query: '', page: 0 };

export const filterPayments = (rows: readonly PaymentRow[], { picks, query }: PaymentsState, now: number): PaymentRow[] => {
  const needle = query.trim().toLowerCase();
  const id = idQuery(needle);
  const own = (row: PaymentRow): boolean => (id === undefined ? searchText(row).toLowerCase().includes(needle) : row.customer.split(' ').at(-1) === id);
  const match = (row: PaymentRow): boolean => own(row) || amountMatches(row, needle) || (needle.length >= HASH_MIN && [row.stellarTx, row.refundTx, row.sourceTx].some((tx) => tx?.toLowerCase().includes(needle) === true));
  return applyFacets(rows, paymentFacets, picks, now).filter(match);
};

const csvCell = (value: string): string => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

export function paymentsCsv(rows: readonly PaymentRow[]): string {
  const head = ['Amount (USDC)', 'Status', 'Customer', 'Sender', 'Network', 'Date (UTC)', 'Stellar transaction'];
  const lines = rows.map((row) => [`${row.status === 'Paid out' ? '-' : ''}${formatUsdc(row.amount)}`, row.status, row.customer, row.sender ?? '', chainLabel(row.domain), dateOf(row.time), row.stellarTx ?? ''].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n');
}

export function paymentsHtml(rows: readonly PaymentRow[], state: PaymentsState = freshPayments, now: number = Math.floor(Date.now() / 1000)): string {
  const t = totals(rows);
  const recon = `<p class="recon">Balance <b>${usdc(t.credited + t.unmatched)}</b> is credited <b>${amountHtml(t.credited)}</b> plus unmatched <b>${amountHtml(t.unmatched)}</b>. ${t.moving === 0n ? 'Nothing in transit.' : `In transit <b>${amountHtml(t.moving)}</b> has not reached the treasury.`}</p>`;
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