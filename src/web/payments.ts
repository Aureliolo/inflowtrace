import { STELLAR_EXPLORER } from '../burn/chains.ts';
import type { DeskItem } from '../demo/demo.ts';
import { amountHtml, escapeHtml, when } from '../demo/page.ts';
import { chainLabel, formatUsdc } from '../recovery/format.ts';
import type { Customer, SourceChain, Treasury } from '../recovery/types.ts';
import { icon } from './icons.ts';
import { reasonOf } from './stray-rows.ts';
import { isDelayed, type Transit } from './transit.ts';

export type PaymentStatus = 'Credited' | 'Unmatched' | 'Refunded' | 'In transit' | 'Delayed';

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
  reason?: string;
}

const BURN_TO_STELLAR = 10n;

const BADGES: Record<PaymentStatus, string> = {
  Credited: `<span class="badge ok">${icon('check')}Credited</span>`,
  Delayed: `<span class="badge warn">${icon('alert')}Delayed</span>`,
  Unmatched: `<a class="badge warn" href="#unmatched" data-go="unmatched">Unmatched${icon('chev')}</a>`,
  Refunded: `<span class="badge info">${icon('return')}Refunded</span>`,
  'In transit': `<span class="badge info">${icon('clock')}In transit</span>`,
};

export const statusBadge = (status: PaymentStatus): string => BADGES[status];

const OPEN: ReadonlySet<PaymentStatus> = new Set(['In transit', 'Delayed']);
export const arrivedRows = (rows: readonly PaymentRow[]): PaymentRow[] => rows.filter((row) => !OPEN.has(row.status));

function who(id: bigint | string | null | undefined, customers: readonly Customer[]): Pick<PaymentRow, 'customer' | 'customerId'> {
  if (id === null || id === undefined) return { customer: '—' };
  const known = customers.find((c) => String(c.id) === String(id));
  return known ? { customer: `Customer ${String(id)}`, customerId: known.id } : { customer: `Unknown ID ${String(id)}` };
}

function arrived(item: DeskItem, customers: readonly Customer[], treasury: Treasury): PaymentRow | undefined {
  if (item.status === 'own') return undefined;
  const { deposit } = item;
  const base = { amount: deposit.amount, sender: item.sender, domain: deposit.sourceChain, time: deposit.ledgerTime, stellarTx: deposit.txHash };
  if (item.status === 'paid') return { ...base, status: 'Credited', ...who(item.customerId, customers) };
  const settled = deposit.chain?.settled;
  if (settled === undefined) return { ...base, status: 'Unmatched', ...who(deposit.hookCustomerId, customers), reason: reasonOf(item, treasury) };
  const credited = settled.kind === 'credit' || settled.kind === 'release';
  return { ...base, status: credited ? 'Credited' : 'Refunded', ...who(settled.customerId ?? deposit.hookCustomerId, customers), ...(!credited && { refundTx: settled.txHash }) };
}

export function paymentRows(items: readonly DeskItem[], treasury: Treasury, customers: readonly Customer[], transit: Transit | undefined, now: number): PaymentRow[] {
  const landed = items.filter((item) => treasury.assets.includes(item.deposit.asset)).flatMap((item) => arrived(item, customers, treasury) ?? []);
  const waiting = (transit?.burns ?? []).map((burn): PaymentRow => ({ status: isDelayed(burn, now) ? 'Delayed' : 'In transit', amount: burn.amount * BURN_TO_STELLAR, domain: burn.domain, time: burn.time, ...who(burn.customerId, customers) }));
  return [...landed, ...waiting].sort((a, b) => b.time - a.time);
}

export function totals(rows: readonly PaymentRow[]): { credited: bigint; unmatched: bigint; moving: bigint; waiting: number; delayed: number } {
  const sum = (...statuses: PaymentStatus[]): bigint => rows.filter((row) => statuses.includes(row.status)).reduce((total, row) => total + row.amount, 0n);
  return { credited: sum('Credited'), unmatched: sum('Unmatched'), moving: sum('In transit', 'Delayed'), waiting: rows.filter((row) => OPEN.has(row.status)).length, delayed: rows.filter((row) => row.status === 'Delayed').length };
}

export const usdc = (units: bigint): string => `${amountHtml(units)} USDC`;
export const shortAddress = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;
const stellarLink = (tx: string): string => `<a class="mono" href="${STELLAR_EXPLORER}${escapeHtml(tx)}" target="_blank" rel="noreferrer noopener">${escapeHtml(shortAddress(tx))}</a>`;
export const dateOf = (time: number): string => when({ ledgerTime: time });

const searchText = (row: PaymentRow): string => [row.customer, formatUsdc(row.amount), chainLabel(row.domain), row.sender ?? '', row.stellarTx ?? '', row.refundTx ?? '', row.status].join(' ');

function paymentRow(row: PaymentRow, i: number): string {
  const id = `x${String(i)}`;
  const network = chainLabel(row.domain);
  const search = searchText(row);
  const stellar = row.stellarTx === undefined ? '<span class="muted">Not yet on Stellar</span>' : stellarLink(row.stellarTx);
  const sender = row.sender === undefined ? '' : `<dt>Sender</dt><dd class="mono">${escapeHtml(row.sender)}</dd>`;
  const refund = row.refundTx === undefined ? '' : `<dt>Refund payout</dt><dd>${stellarLink(row.refundTx)}</dd>`;
  const stamp = dateOf(row.time);
  return `<tr data-search="${escapeHtml(search)}"><td><button class="xb" type="button" aria-expanded="false" aria-controls="${id}">${icon('chev')}<span class="num">${usdc(row.amount)}</span></button><div class="show-sm muted sm">${stamp}, ${network}</div></td><td>${statusBadge(row.status)}</td><td>${escapeHtml(row.customer)}</td><td class="hide-sm mono">${row.sender === undefined ? '—' : escapeHtml(shortAddress(row.sender))}</td><td class="hide-sm">${network}</td><td class="hide-sm muted">${stamp}</td></tr><tr class="ex" id="${id}" hidden><td colspan="6"><dl class="kv"><dt>Stellar transaction</dt><dd>${stellar}</dd>${refund}${sender}<dt>Network</dt><dd>${network}</dd><dt>${OPEN.has(row.status) ? 'Sent' : 'Received'}</dt><dd>${stamp} UTC</dd></dl></td></tr>`;
}

const PAGE_SIZE = 10;
const FILTERS: readonly PaymentStatus[] = ['Credited', 'Unmatched', 'In transit', 'Delayed', 'Refunded'];

export interface PaymentsState {
  status: PaymentStatus | undefined;
  query: string;
  page: number;
}

export const freshPayments: PaymentsState = { status: undefined, query: '', page: 0 };

export const filterPayments = (rows: readonly PaymentRow[], { status, query }: PaymentsState): PaymentRow[] => {
  const needle = query.trim().toLowerCase();
  return rows.filter((row) => (status === undefined || row.status === status) && searchText(row).toLowerCase().includes(needle));
};

const csvCell = (value: string): string => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

export function paymentsCsv(rows: readonly PaymentRow[]): string {
  const head = ['Amount (USDC)', 'Status', 'Customer', 'Sender', 'Network', 'Date (UTC)', 'Stellar transaction'];
  const lines = rows.map((row) => [formatUsdc(row.amount), row.status, row.customer, row.sender ?? '', chainLabel(row.domain), dateOf(row.time), row.stellarTx ?? ''].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n');
}

export function paymentsHtml(rows: readonly PaymentRow[], state: PaymentsState = freshPayments): string {
  const t = totals(rows);
  const recon = `<p class="recon">Balance <b>${usdc(t.credited + t.unmatched)}</b> is credited <b>${amountHtml(t.credited)}</b> plus unmatched <b>${amountHtml(t.unmatched)}</b>. In transit <b>${amountHtml(t.moving)}</b> has not reached the treasury.</p>`;
  if (rows.length === 0) return `${recon}<div class="tbl"><div class="empty">${icon('card')}<b>No payments yet</b></div></div>`;
  const matches = filterPayments(rows, state);
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const page = Math.min(state.page, pages - 1);
  const first = page * PAGE_SIZE;
  const shown = matches.slice(first, first + PAGE_SIZE);
  const chips = `<div class="chips" role="group" aria-label="Status">${FILTERS.map((status) => `<button class="fchip" type="button" data-pstatus="${status}" aria-pressed="${String(state.status === status)}">${status}</button>`).join('')}</div>`;
  const table = shown.length === 0 ? '<div class="empty"><b>No payments match</b></div>' : `<table><thead><tr><th>Amount</th><th>Status</th><th>Customer</th><th class="hide-sm">Sender</th><th class="hide-sm">Network</th><th class="hide-sm">Date (UTC)</th></tr></thead><tbody>${shown.map(paymentRow).join('')}</tbody></table>`;
  const range = matches.length === 0 ? '0' : `${String(first + 1)}-${String(first + shown.length)}`;
  const pager = `<div class="pg"><span>Showing ${range} of ${String(matches.length)}</span><span class="acts"><button class="btn" type="button" data-ppage="-1"${page === 0 ? ' disabled' : ''}>Previous</button><button class="btn" type="button" data-ppage="1"${page >= pages - 1 ? ' disabled' : ''}>Next</button></span></div>`;
  return `${recon}${chips}<div class="tbl">${table}</div>${pager}`;
}
