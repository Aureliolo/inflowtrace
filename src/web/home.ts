import { CHAINS } from '../burn/chains.ts';
import { amountHtml, escapeHtml } from '../demo/page.ts';
import { chainLabel, formatRounded } from '../recovery/format.ts';
import type { SourceChain } from '../recovery/types.ts';
import { icon } from './icons.ts';
import { customerCell } from './stray-rows.ts';
import { usdcText } from './test-payment.ts';
import {
  arrivedRows,
  asOfHtml,
  dateOf,
  dayOf,
  rowAmount,
  statusBadge,
  totals,
  usdc,
  type ChainBalance,
  type PaymentRow,
} from './payments.ts';
import { DELAYED_AFTER, isDelayed, type Transit } from './transit.ts';

const HOUR = 3600;
const DAY = 86_400;
const UNIT = 10_000_000;
const FRESH_WITHIN = DAY;
const CLEARS = `Usually clears in ${String(DELAYED_AFTER / 60)} min.`;
const SOURCE = 'https://github.com/Aureliolo/inflowtrace';

export interface Mine {
  txHash: string;
  amount: string;
  arrived: boolean;
  late?: boolean;
}

export type Period = 'today' | '3d' | '7d';
export const PERIODS: readonly (readonly [Period, string])[] = [
  ['today', 'Today'],
  ['3d', '3 days'],
  ['7d', '7 days'],
];

export interface Inflow {
  total: bigint;
  count: number;
  bars: bigint[];
  labels: string[];
  dates: string[];
  previous: bigint;
  previousLabel: string;
  change: number | undefined;
}

const sumIn = (rows: readonly PaymentRow[], from: number, to: number): bigint =>
  rows.filter((row) => row.time >= from && row.time < to).reduce((total, row) => total + row.amount, 0n);
const clock = (time: number): string =>
  new Date(time * 1000).toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });

const counted = (all: readonly PaymentRow[]): PaymentRow[] =>
  arrivedRows(all).filter((row) => row.time > 1e9 && row.status !== 'Paid out' && row.unrecorded !== true);

const startOf = (now: number, period: Period): number =>
  Math.floor(now / DAY) * DAY - (period === 'today' ? 0 : period === '3d' ? 2 : 6) * DAY;

export function inflow(all: readonly PaymentRow[], now: number, period: Period): Inflow {
  const rows = counted(all);
  const midnight = Math.floor(now / DAY) * DAY;
  const today = period === 'today';
  const days = period === '3d' ? 3 : 7;
  const start = startOf(now, period);
  const step = today ? HOUR : DAY;
  const buckets = today ? 24 : days;
  const end = now + 1;
  const bars = Array.from({ length: buckets }, (_, i) => sumIn(rows, start + i * step, start + (i + 1) * step));
  const total = sumIn(rows, start, end);
  const previous = today ? sumIn(rows, start - DAY, end - DAY) : sumIn(rows, start - days * DAY, start);
  const labels = bars.map((_, i) =>
    today
      ? i % 3 === 0
        ? `${String(i).padStart(2, '0')}:00`
        : ''
      : period === '3d' || i === 0
        ? dayOf(start + i * DAY)
        : String(new Date((start + i * DAY) * 1000).getUTCDate()),
  );
  const dates = bars.map((_, i) =>
    today ? `${dayOf(midnight)}, ${String(i).padStart(2, '0')}:00` : dayOf(start + i * DAY),
  );
  return {
    total,
    count: rows.filter((row) => row.time >= start && row.time < end).length,
    bars,
    labels,
    dates,
    previous,
    previousLabel: today ? `Yesterday until ${clock(now)}` : `Previous ${String(days)} days`,
    change: previous > 0n ? Math.round(Number(((total - previous) * 100n) / previous)) : undefined,
  };
}

export interface Unmatched {
  arrivals: number;
  unmatched: number;
  percent: number | undefined;
  settled: number;
  median: number | undefined;
}

const settledTime = (row: PaymentRow): number | undefined => {
  if (row.creditTx !== undefined) return row.creditAt;
  if (row.status === 'Refunded') return row.outAt;
  // Only a payout leaves a stray 'Received', and its time is on the audit alone.
  return row.status === 'Received' ? row.audit?.settledAt : undefined;
};

export function unmatchedFigures(all: readonly PaymentRow[], now: number, period: Period): Unmatched {
  const start = startOf(now, period);
  const arrivals = counted(all).filter((row) => row.time >= start && row.time <= now);
  const strays = arrivals.filter((row) => row.audit?.reason !== undefined);
  const times = strays
    .flatMap((row) => {
      const at = settledTime(row);
      return at === undefined ? [] : [at - row.time];
    })
    .toSorted((a, b) => a - b);
  const [low, high = low] = times.slice(Math.floor((times.length - 1) / 2), Math.floor(times.length / 2) + 1);
  return {
    arrivals: arrivals.length,
    unmatched: strays.length,
    percent: arrivals.length === 0 ? undefined : Math.round((strays.length * 100) / arrivals.length),
    settled: strays.filter((row) => row.status !== 'Unmatched').length,
    median: low === undefined || high === undefined ? undefined : (low + high) / 2,
  };
}

const deposits = (n: number): string => `${String(n)} ${n === 1 ? 'deposit' : 'deposits'}`;

function unmatchedHtml(figures: Unmatched, updating: boolean): string {
  const { arrivals, unmatched, percent, settled, median } = figures;
  const done = `${String(settled)} of ${String(unmatched)} settled`;
  const time =
    settled === 0
      ? 'None settled in this period'
      : `${median === undefined ? 'Time unknown' : ageText(median)}, ${done}`;
  const part =
    percent === 0 && unmatched > 0 ? 'under 1' : percent === 100 && unmatched < arrivals ? 'over 99' : String(percent);
  const share = `${deposits(unmatched)}${percent === undefined ? '' : `, ${part}% of arrivals`}`;
  const tile = (label: string, value: string): string =>
    `<div class="t"><div class="kpi-h">${label}</div><b>${updating ? '&nbsp;' : value}</b></div>`;
  return `<div class="ifig">${tile('Median time to settle', time)}${tile('Arrived unmatched', share)}</div>`;
}

export function ageText(seconds: number): string {
  if (seconds < 60) return 'under 1 min';
  const days = Math.floor(seconds / DAY);
  const hours = Math.floor((seconds % DAY) / HOUR);
  const minutes = Math.floor((seconds % HOUR) / 60);
  const unit = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;
  if (days > 0) return hours > 0 ? `${unit(days, 'day')} ${unit(hours, 'hour')}` : unit(days, 'day');
  return hours > 0 ? `${String(hours)} h ${String(minutes)} min` : `${String(minutes)} min`;
}

export interface Route {
  name: string;
  state: 'ok' | 'idle' | 'warn' | 'none' | 'wait' | 'empty';
  text: string;
}

const DOMAINS: readonly SourceChain[] = [...Object.values(CHAINS).map((chain) => chain.domain), 'stellar'];

const newest = (landed: readonly PaymentRow[], domain: SourceChain): number =>
  Math.max(0, ...landed.filter((row) => domain === 'stellar' || row.domain === domain).map((row) => row.time));

export function routes(rows: readonly PaymentRow[], transit: Transit | undefined, now: number): Route[] {
  const landed = arrivedRows(rows).filter((row) => row.status !== 'Paid out');
  return DOMAINS.map((domain) => {
    const last = newest(landed, domain);
    const lastText = last > 0 ? `Last delivery ${ageText(now - last)} ago.` : 'No deliveries yet.';
    const late = (transit?.burns ?? []).filter((burn) => burn.domain === domain && isDelayed(burn, now));
    const unread = typeof domain === 'number' && (transit === undefined || transit.failed.includes(domain));
    const name = chainLabel(domain);
    if (unread)
      return {
        name,
        state: transit === undefined ? 'wait' : 'none',
        text: transit === undefined ? 'Still checking.' : 'Unknown, live read failed.',
      };
    if (late.length > 0)
      return {
        name,
        state: 'warn',
        text: `Delayed ${ageText(now - Math.min(...late.map((burn) => burn.time)))}. ${CLEARS} ${lastText}`,
      };
    return { name, state: last === 0 ? 'empty' : now - last <= FRESH_WITHIN ? 'ok' : 'idle', text: lastText };
  });
}

const BADGE = {
  ok: `<span class="badge ok">${icon('check')}Last 24 hours</span>`,
  idle: '<span class="badge">Idle</span>',
  warn: `<span class="badge warn">${icon('alert')}Delayed</span>`,
  none: '<span class="badge">Unknown</span>',
  empty: '<span class="badge">No deliveries</span>',
  wait: '<span class="skel" style="width:96px;height:20px"></span>',
};

const niceMax = (value: number): number => {
  if (value <= 0) return 1;
  const scale = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 2.5, 5, 10].map((m) => m * scale).find((m) => m >= value) ?? value;
};

function dateSpan(dates: readonly string[], period: Period): string {
  const [from = '', to = ''] = [dates[0], dates.at(-1)].map((date) => date?.split(',')[0]);
  return period === 'today' ? `on ${from}` : `from ${from.replace(to.slice(to.indexOf(' ')), '')} to ${to}`;
}

function noneText(all: readonly PaymentRow[], now: number, period: Period, span: string, offline: boolean): string {
  const live = period === 'today' ? 'yet today' : `in the last ${period === '3d' ? '3' : '7'} days`;
  const last = Math.max(
    0,
    ...counted(all)
      .map((row) => row.time)
      .filter((time) => time <= now),
  );
  return (
    `<p class="none">No payments ${offline ? span : live}.` +
    (last > 0 ? ` Last one <a href="#payments" data-go="payments">${dateOf(last)}</a>.` : '') +
    '</p>'
  );
}

function inflowPanel(
  all: readonly PaymentRow[],
  now: number,
  period: Period,
  offline: boolean,
  updating: boolean,
): string {
  const flow = inflow(all, now, period);
  const peak = niceMax(Number(flow.bars.reduce((a, b) => (b > a ? b : a), 0n)) / UNIT);
  const name = PERIODS.find(([id]) => id === period)?.[1] ?? '';
  const span = period === 'today' ? 'today' : `in the last ${period === '3d' ? '3' : '7'} days`;
  const dated = dateSpan(flow.dates, period);
  const window = offline ? `${period === 'today' ? ' ' : ', '}${dated.replace(/^from /, '')}` : ` ${span}`;
  const change =
    flow.change !== undefined ? `, ${flow.change < 0 ? 'down' : 'up'} ${String(Math.abs(flow.change))}%` : '';
  const arrivals = `${String(flow.count)} ${flow.count === 1 ? 'arrival' : 'arrivals'}${window}${change}`;
  const bar = (v: bigint, tip: string, day: string): string => {
    if (v === 0n) return `<div class="bk" data-tip="${tip}"></div>`;
    const height = `${String((Number(v) / UNIT / peak) * 100)}%`;
    return (
      `<div class="bk" data-tip="${tip}" data-day="${day}" tabindex="0" role="img" aria-label="${tip}" style="--h:${height}">` +
      `<div class="bar" style="height:${height}"></div></div>`
    );
  };
  const empty = flow.count === 0;
  const bars = empty
    ? updating
      ? ''
      : noneText(all, now, period, dated, offline)
    : flow.bars.map((v, i) => bar(v, `${flow.dates[i] ?? ''}: ${formatRounded(v)} USDC`, flow.dates[i] ?? '')).join('');
  const half = String(Number((peak / 2).toFixed(2)));
  const scale = empty ? '' : `<span>${String(peak)}</span><span>${half}</span><span>0</span>`;
  const previousLabel = offline ? flow.previousLabel.replace('Yesterday', 'Day before') : flow.previousLabel;
  return (
    `<section class="panel${updating ? ' stale' : ''}" aria-label="Inflow"><div class="ph"><h2>Inflow</h2>` +
    `<div class="seg" id="period" role="group" aria-label="Period">` +
    PERIODS.map(
      ([id, label]) =>
        `<button type="button" data-per="${id}" aria-pressed="${String(id === period)}">${label}</button>`,
    ).join('') +
    `</div></div>
<div class="ifig"><div><div class="kpi-v">${amountHtml(flow.total)}<small>USDC</small></div><div class="kpi-c">` +
    `${updating ? '&nbsp;' : arrivals}</div>` +
    `<div class="kpi-c">Paid and unmatched arrivals. Direct transfers and payouts are not counted.</div></div>` +
    `<div class="t"><div class="kpi-h">${updating ? '&nbsp;' : previousLabel}</div>` +
    `<b>${updating ? '&nbsp;' : usdc(flow.previous)}</b></div></div>` +
    unmatchedHtml(unmatchedFigures(all, now, period), updating) +
    `
<div class="cbox"><div class="yl" aria-hidden="true">${scale}` +
    `</div><div class="bars" role="group" aria-label="Inflow, ${name}, ${formatRounded(flow.total)} ` +
    `USDC">${bars}</div><div class="xl" aria-hidden="true">${flow.labels.map((l) => `<span>${l}</span>`).join('')}` +
    `</div></div></section>`
  );
}

function recentPanel(rows: readonly PaymentRow[]): string {
  const body = rows
    .slice(0, 5)
    .map(
      (row) =>
        `<tr><td>${customerCell(row)}<div class="show-sm muted sm">${dateOf(row.time)}, ${chainLabel(row.domain)}</div>` +
        `</td><td class="num"><b>${rowAmount(row)}</b></td><td class="hide-sm">${chainLabel(row.domain)}</td><td>` +
        `${statusBadge(row.status)}</td><td class="hide-sm muted">${dateOf(row.time)}</td></tr>`,
    )
    .join('');
  return (
    `<section class="panel t" aria-label="Recent payments"><div class="ph"><h2>Recent payments</h2>` +
    `<a href="#payments" data-go="payments">View all</a></div><table><thead><tr><th>Customer</th><th>Amount</th>` +
    `<th class="hide-sm">Network</th><th>Status</th><th class="hide-sm">Time (UTC)</th></tr></thead><tbody>${body}` +
    `</tbody></table></section>`
  );
}

function unmatchedPanel(rows: readonly PaymentRow[], now: number): string {
  const open = rows
    .filter((row) => row.status === 'Unmatched')
    .toSorted((a, b) => a.time - b.time)
    .slice(0, 3);
  if (open.length === 0) return '';
  const list = open
    .map(
      (row) =>
        `<div class="ur"><div class="um"><b>${rowAmount(row)}</b><span class="muted"> · ${ageText(now - row.time)}</span>` +
        `<div class="muted">${escapeHtml(row.reason ?? '')}</div></div>` +
        `<button class="btn" type="button" data-review="${escapeHtml(row.stellarTx ?? '')}">Review</button></div>`,
    )
    .join('');
  return (
    `<section class="panel pu" aria-label="Oldest unmatched"><div class="ph"><h2>Oldest unmatched</h2>` +
    `<a href="#unmatched" data-go="unmatched">View all</a></div>${list}</section>`
  );
}

function delayedBanner(rows: readonly PaymentRow[], now: number): string {
  return DOMAINS.flatMap((domain) => {
    const waiting = rows.filter((row) => row.status === 'Delayed' && row.domain === domain);
    const [only] = waiting;
    if (only === undefined) return [];
    const sum = waiting.reduce((total, row) => total + row.amount, 0n);
    const text =
      waiting.length > 1
        ? `${usdc(sum)} in ${String(waiting.length)} payments is waiting.`
        : `${usdc(sum)}${only.customerId === undefined ? '' : ` for ${only.customer}`} is waiting.`;
    return [
      `<div class="res warn fault" role="status">${icon('alert')}<span><b>` +
        `${chainLabel(domain)} delayed ${ageText(now - Math.min(...waiting.map((row) => row.time)))}.</b> ${CLEARS} ` +
        `${text}</span></div>`,
    ];
  }).join('');
}

export function updatedText(now: number): string {
  return `Updated ${dateOf(now)} UTC`;
}

const bone = (width: string, height: number, top = 0): string =>
  `<div class="skel" style="width:${width};height:${String(height)}px;margin-top:${String(top)}px"></div>`;
const skeletonPanel = (name: string, body: string): string =>
  `<section class="panel" aria-label="${name}"><div class="ph"><h2>${name}</h2></div>${body}</section>`;

export function homeLoadingHtml(): string {
  const strip =
    `<div class="strip" aria-label="Treasury summary"><section class="cell"><div class="kpi-h">Treasury balance</div>` +
    `${bone('45%', 28, 6)}${bone('100%', 6, 16)}${bone('70%', 14, 12)}</section><section class="cell">` +
    `<div class="kpi-h">In transit</div>${bone('45%', 28, 6)}${bone('70%', 14, 12)}</section></div>`;
  const lines = [100, 80, 60, 90].map((width) => bone(`${String(width)}%`, 14, 12)).join('');
  return (
    `<div class="sr" role="status">Loading live data from the testnet.</div>${strip}<div class="hgrid">` +
    `<div class="lcol">${skeletonPanel('Inflow', bone('100%', 160))}${skeletonPanel('Recent payments', lines)}</div>` +
    `<div class="rcol">${skeletonPanel('Route health', lines)}</div></div>`
  );
}

const reconHtml = (books: bigint, balances: readonly ChainBalance[] | undefined): string => {
  if (balances === undefined) return '<div class="kpi-c recon"></div>';
  const chain = balances.reduce((sum, { balance }) => sum + balance, 0n);
  if (books === chain) return `<div class="kpi-c recon">Matches the balance held on Stellar.</div>`;
  const gap = books - chain;
  return `<div class="kpi-c recon bad">Books ${usdc(books)}, chain ${usdc(chain)}, difference ${gap < 0n ? '−' : ''}${usdc(gap < 0n ? -gap : gap)}.</div>`;
};

export function introHtml(sandboxed: boolean): string {
  const open = sandboxed
    ? '<button class="btn primary" type="button" data-go="sandbox" data-waiting>Open Test mode</button>'
    : '';
  return (
    `<section class="panel intro" aria-label="What Inflowtrace does"><div>` +
    `<h2>A customer typed 443 instead of 43. Whose money is it?</h2>` +
    `<p class="muted">Inflowtrace suggests a credit only on strong evidence. ` +
    `Unmatched money in the main treasury waits for a person’s approval. The figures belong to a demo business.</p></div>` +
    `<div class="acts">${open}<a href="inflowtrace-demo.mp4" target="_blank" rel="noreferrer">Demo video</a>` +
    `<a href="${SOURCE}" target="_blank" rel="noreferrer noopener">Source code</a></div></section>`
  );
}

function mineRow({ amount, arrived, late }: Mine): string {
  const waiting = late === true ? ' is taking longer than usual' : ', in transit';
  return (
    `<div class="res ${arrived ? 'ok' : 'info'} fault mine" role="status">${icon(arrived ? 'check' : 'clock')}<span>` +
    `<b>Your test payment${arrived ? ' has arrived' : waiting}.</b> ${escapeHtml(usdcText(amount))} USDC. ` +
    `<a href="#sandbox" data-go="sandbox">View in Test mode</a></span></div>`
  );
}

export const TRY_KEY = 'inflowtrace-try-dismissed';

function tryItHtml(): string {
  return (
    `<section class="panel tryit" aria-label="Try it"><h2>Try it</h2><ol><li>` +
    `<button class="lnk" type="button" data-try-send>Send a test payment</button></li><li>` +
    `<a href="#sandbox" data-go="sandbox">Settle it in Test mode</a></li><li>` +
    `<a href="pay.html?id=43&amp;amount=2">Open a pay page</a></li></ol>` +
    `<button class="btn icb" type="button" data-try-dismiss aria-label="Dismiss">${icon('x')}</button></section>`
  );
}

export function homeHtml(
  rows: readonly PaymentRow[],
  transit: Transit | undefined,
  now: number,
  period: Period,
  offline = false,
  chain?: readonly ChainBalance[],
  saved?: number,
  guide = false,
  mine?: Mine,
): string {
  const t = totals(rows);
  const updating = saved !== undefined && !offline;
  const share = t.credited + t.unmatched > 0n ? Number((t.credited * 1000n) / (t.credited + t.unmatched)) / 10 : 0;
  const allFailed = transit?.failed.length === Object.keys(CHAINS).length;
  const reading = transit === undefined || allFailed;
  const caption =
    transit === undefined
      ? 'Reading source networks'
      : allFailed
        ? 'No data'
        : t.waiting > 0
          ? `${String(t.waiting)} ${t.waiting === 1 ? 'payment' : 'payments'} from other networks${t.delayed > 0 ? `, ${String(t.delayed)} delayed` : ''}`
          : 'No payments in transit';
  const empty = rows.length === 0;
  const barred = t.credited + t.unmatched > 0n;
  const bar =
    `<div class="split-bar" role="img" aria-label="Matched and unmatched"><i style="width:${String(share)}%"></i>` +
    `<i style="width:${String(100 - share)}%"></i></div>`;
  const split =
    !barred && t.received === t.paidOut
      ? ''
      : `${barred ? bar : ''}<div class="legend"><span>Matched <b>` +
        `${amountHtml(t.credited)}</b></span><span>Unmatched <b>${amountHtml(t.unmatched)}</b></span>` +
        (t.received === t.paidOut
          ? ''
          : `<span>Other <b>` +
            (t.paidOut > t.received ? '−' : '') +
            `${amountHtml(t.paidOut > t.received ? t.paidOut - t.received : t.received - t.paidOut)}</b></span>`) +
        `</div>`;
  const moving = offline
    ? ''
    : `<section class="cell" aria-label="In transit"><div class="kpi-h">In transit</div><div class="kpi-v">` +
      (transit === undefined ? bone('45%', 28) : reading ? '—' : `${amountHtml(t.moving)}<small>USDC</small>`) +
      `</div><div class="kpi-c">${caption}</div></section>`;
  const strip =
    `<div class="strip${updating ? ' stale' : ''}" aria-label="Treasury summary">` +
    `<section class="cell" aria-label="Treasury balance">` +
    `<div class="kpi-h">Treasury balance</div><div class="kpi-v">${amountHtml(t.balance)}<small>USDC</small></div>` +
    split +
    (updating
      ? `<div class="kpi-c recon">${asOfHtml(saved)}</div>`
      : reconHtml(t.balance, offline ? undefined : chain)) +
    `</section>${moving}</div>`;
  const health = offline
    ? ''
    : `<section class="panel" id="routes" aria-label="Route health"><div class="ph"><h2>Route health</h2></div>` +
      `<ul class="routes">${routes(rows, transit, now)
        .map((r) => `<li><b>${r.name}</b>${BADGE[r.state]}<span class="sub">${r.text}</span></li>`)
        .join('')}</ul></section>`;
  const fresh =
    `<div class="res info fault" role="status">${icon('down')}<span>` +
    `<b>No deposits yet.</b> Share the pay page to receive the first one. <a href="pay.html">Open pay page</a></span>` +
    `</div>`;
  const grid = empty
    ? health && `<div class="hgrid solo"><div class="rcol">${health}</div></div>`
    : `<div class="hgrid"><div class="lcol">${inflowPanel(rows, saved ?? now, period, offline, updating)}${recentPanel(rows)}</div>` +
      `<div class="rcol">${unmatchedPanel(rows, now)}${health}</div></div>`;
  const row = mine === undefined ? '' : mineRow(mine);
  return `${delayedBanner(rows, now)}${row}${guide ? tryItHtml() : ''}${empty && !offline && !updating ? fresh : ''}${strip}${grid}`;
}
