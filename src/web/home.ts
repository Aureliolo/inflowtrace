import { CHAINS } from '../burn/chains.ts';
import { amountHtml, escapeHtml } from '../desk/html.ts';
import { chainLabel, formatRounded } from '../recovery/format.ts';
import type { SourceChain } from '../recovery/types.ts';
import { cachePut } from './cache.ts';
import { icon } from './icons.ts';
import { SESSION_PREFIX } from './pay-model.ts';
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
const CLEARS = `Most take under ${String(DELAYED_AFTER / 60)} min. Check yours in Find a deposit.`;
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
  previousBars: bigint[];
  previousTips: { date: string; value: bigint }[];
  begun: number;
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
  const today = period === 'today';
  const days = period === '3d' ? 3 : 7;
  const start = startOf(now, period);
  const step = today ? HOUR : DAY;
  const buckets = today ? 24 : days;
  const end = now + 1;
  const starts = Array.from({ length: buckets }, (_, i) => start + i * step);
  const bars = starts.map((from) => sumIn(rows, from, from + step));
  const total = sumIn(rows, start, end);
  const span = (today ? 1 : days) * DAY;
  const previous = sumIn(rows, start - span, end - span);
  const previousBars = starts.map((from) => sumIn(rows, from - span, Math.min(from + step, end) - span));
  const labels = bars.map((_, i) =>
    today
      ? i % 3 === 0
        ? `${String(i).padStart(2, '0')}:00`
        : ''
      : period === '3d' || i === 0
        ? dayOf(start + i * DAY)
        : String(new Date((start + i * DAY) * 1000).getUTCDate()),
  );
  const dated = (time: number): string => (today ? `${dayOf(time)}, ${clock(time)}` : dayOf(time));
  const previousTips = starts.map((from, i) => {
    const date = dated(from - span);
    if (from >= end) return { date, value: sumIn(rows, from - span, from + step - span) };
    return { date: from + step > end ? `${date} until ${clock(now)}` : date, value: previousBars[i] ?? 0n };
  });
  const dates = starts.map(dated);
  return {
    total,
    count: rows.filter((row) => row.time >= start && row.time < end).length,
    bars,
    labels,
    dates,
    previous,
    previousBars,
    previousTips,
    begun: starts.filter((from) => from < end).length,
    previousLabel: today ? `Yesterday until ${clock(now)}` : `Previous ${String(days)} days, to this time`,
    change: previous > 0n ? Math.round((Number(total - previous) * 100) / Number(previous)) : undefined,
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
  if (row.status === 'Refunded' || row.status === 'Released') return row.outAt;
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
  time: string;
}

const DOMAINS: readonly SourceChain[] = [...Object.values(CHAINS).map((chain) => chain.domain), 'stellar'];

const newest = (landed: readonly PaymentRow[], domain: SourceChain): number =>
  Math.max(0, ...landed.filter((row) => domain === 'stellar' || row.domain === domain).map((row) => row.time));

export function routes(
  rows: readonly PaymentRow[],
  transit: Transit | undefined,
  now: number,
  updating = false,
): Route[] {
  const landed = arrivedRows(rows).filter((row) => row.status !== 'Paid out');
  return DOMAINS.map((domain) => {
    const last = newest(landed, domain);
    const late = (transit?.burns ?? []).filter((burn) => burn.domain === domain && isDelayed(burn, now));
    const unread = typeof domain === 'number' && (transit === undefined || transit.failed.includes(domain));
    const name = chainLabel(domain);
    const ago = last === 0 ? '' : `${ageText(now - last)} ago`;
    if (updating || (unread && transit === undefined)) return { name, state: 'wait', time: ago };
    if (unread) return { name, state: 'none', time: '' };
    if (late.length > 0)
      return { name, state: 'warn', time: `${ageText(now - Math.min(...late.map((burn) => burn.time)))} waiting` };
    if (last === 0) return { name, state: 'empty', time: '' };
    return { name, state: now - last <= FRESH_WITHIN ? 'ok' : 'idle', time: ago };
  });
}

const BADGE = {
  ok: `<span class="badge ok">${icon('check')}Working</span>`,
  idle: '<span class="badge">Quiet</span>',
  warn: `<span class="badge warn">${icon('alert')}Delayed</span>`,
  none: '<span class="badge">Unknown</span>',
  empty: '<span class="badge">No deliveries</span>',
  wait: '<span class="skel" style="width:72px;height:20px"></span><span class="sr">Still checking</span>',
};

const ROUTE_HINT =
  `Working: a delivery in the last 24 hours. Quiet: none in that time. ` +
  `Delayed: a payment has waited over ${String(DELAYED_AFTER / 60)} min. Unknown: the network could not be read. ` +
  `No deliveries: none recorded on this route. The time is the last delivery, or how long a delayed payment has waited.`;

function axis(value: number): { peak: number; parts: number } {
  if (value <= 0) return { peak: 1, parts: 2 };
  const scale = 10 ** Math.floor(Math.log10(value));
  const top = [1, 1.5, 2, 2.5, 3, 5, 10].find((m) => m * scale >= value) ?? 10;
  return { peak: top * scale, parts: top === 1.5 || top === 3 ? 3 : 2 };
}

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
  const { peak, parts } = axis(
    Number([...flow.bars, ...flow.previousBars].reduce((a, b) => (b > a ? b : a), 0n)) / UNIT,
  );
  const name = PERIODS.find(([id]) => id === period)?.[1] ?? '';
  const span = period === 'today' ? 'today' : `in the last ${period === '3d' ? '3' : '7'} days`;
  const dated = dateSpan(flow.dates, period);
  const window = offline ? `${period === 'today' ? ' ' : ', '}${dated.replace(/^from /, '')}` : ` ${span}`;
  const previousLabel = offline ? flow.previousLabel.replace('Yesterday', 'Day before') : flow.previousLabel;
  const against = `against ${previousLabel.startsWith('Yesterday') ? '' : 'the '}${previousLabel.toLowerCase()}`;
  const chip =
    updating || flow.change === undefined
      ? ''
      : `<span class="badge chg" title="A${against.slice(1)}">` +
        `${flow.change < 0 ? 'down' : 'up'} ${String(Math.abs(flow.change))}%<span class="sr"> ${against}</span></span>`;
  const arrivals = `${String(flow.count)} ${flow.count === 1 ? 'arrival' : 'arrivals'}${window}`;
  const height = (v: bigint): string => `${String((Number(v) / UNIT / peak) * 100)}%`;
  const bar = (v: bigint, i: number): string => {
    const drawn = flow.previousBars[i] ?? 0n;
    const before = flow.previousTips[i] ?? { date: '', value: 0n };
    const figures = [
      ...(i < flow.begun ? [`${flow.dates[i] ?? ''}: ${formatRounded(v)} USDC`] : []),
      `${before.date}: ${formatRounded(before.value)} USDC`,
    ];
    const tip = figures.join('&#10;');
    if (v === 0n && before.value === 0n) return `<div class="bk" data-tip="${tip}"></div>`;
    const part = (name: string, value: bigint): string =>
      value === 0n ? '' : `<div class="${name}" style="height:${height(value)}"></div>`;
    return (
      `<div class="bk" data-tip="${tip}" data-day="${before.date}" tabindex="0" role="img" aria-label="${figures.join(', ')}" ` +
      `style="--h:${height(v > drawn ? v : drawn)}">${part('prev', drawn)}${part('bar', v)}</div>`
    );
  };
  const empty = flow.count === 0 && flow.previous === 0n;
  const bars = empty ? (updating ? '' : noneText(all, now, period, dated, offline)) : flow.bars.map(bar).join('');
  const ticks = Array.from({ length: parts + 1 }, (_, i) => Number(((peak * (parts - i)) / parts).toPrecision(3)));
  const scale = empty ? '' : ticks.map((tick) => `<span>${String(tick)}</span>`).join('');
  return (
    `<section class="panel${updating ? ' stale' : ''}" aria-label="Inflow"><div class="ph"><h2>Inflow</h2>` +
    `<div class="seg" id="period" role="group" aria-label="Period">` +
    PERIODS.map(
      ([id, label]) =>
        `<button type="button" data-per="${id}" aria-pressed="${String(id === period)}">${label}</button>`,
    ).join('') +
    `</div></div>
<div class="ifig"><div><div class="kpi-v">${amountHtml(flow.total)}<small>USDC</small>${chip}</div><div class="kpi-c${updating ? '' : ' key'}">` +
    `${updating ? '&nbsp;' : arrivals}</div>` +
    `<div class="kpi-c">Paid and unmatched arrivals. Transfers with no payment record and payouts are not counted.</div></div>` +
    `<div class="t"><div class="kpi-h${updating ? '' : ' key was'}">${updating ? '&nbsp;' : previousLabel}</div>` +
    `<b>${updating ? '&nbsp;' : usdc(flow.previous)}</b></div></div>` +
    unmatchedHtml(unmatchedFigures(all, now, period), updating) +
    `
<div class="cbox"><div class="yl" aria-hidden="true">${scale}` +
    `</div><div class="bars" style="--parts:${String(parts)}" role="group" aria-label="Inflow, ${name}, ${formatRounded(flow.total)} ` +
    `USDC">${bars}</div><div class="xl" aria-hidden="true">${flow.labels.map((l) => `<span>${l}</span>`).join('')}` +
    `</div></div></section>`
  );
}

const landing = (since: number | undefined): string =>
  since === undefined ? '' : ` class="landed" style="--since:-${String(since)}ms"`;

function recentPanel(rows: readonly PaymentRow[], fresh: ReadonlyMap<string, number>): string {
  const body = rows
    .slice(0, 5)
    .map(
      (row) =>
        `<tr${landing(fresh.get(row.stellarTx ?? ''))}><td>${customerCell(row)}<div class="show-sm muted sm">${dateOf(row.time)}, ${chainLabel(row.domain)}</div>` +
        `</td><td class="num"><b>${rowAmount(row)}</b></td><td class="hide-sm">${chainLabel(row.domain)}</td><td>` +
        `${statusBadge(row)}</td><td class="hide-sm muted">${dateOf(row.time)}</td></tr>`,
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
      `<div class="res warn fault">${icon('alert')}<span><b>` +
        `${chainLabel(domain)} delayed ${ageText(now - Math.min(...waiting.map((row) => row.time)))}.</b> ${CLEARS} ` +
        `${text}</span></div>`,
    ];
  }).join('');
}

export function delayedNews(): (rows: readonly PaymentRow[], failed?: readonly SourceChain[]) => string | undefined {
  let heard: readonly SourceChain[] = [];
  return (rows, failed = []) => {
    const late = DOMAINS.filter((domain) => rows.some((row) => row.status === 'Delayed' && row.domain === domain));
    const fresh = late.filter((domain) => !heard.includes(domain));
    heard = [...late, ...heard.filter((domain) => failed.includes(domain) && !late.includes(domain))];
    if (late.length === 0) return '';
    return fresh.length === 0 ? undefined : fresh.map((domain) => `${chainLabel(domain)} delayed.`).join(' ');
  };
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
    `<div class="strip" role="group" aria-label="Treasury summary"><section class="cell"><div class="kpi-h">Treasury balance</div>` +
    `${bone('45%', 28, 6)}${bone('100%', 6, 16)}${bone('70%', 14, 12)}</section><section class="cell">` +
    `<div class="kpi-h">In transit</div>${bone('45%', 28, 6)}${bone('70%', 14, 12)}</section></div>`;
  const lines = [100, 80, 60, 90].map((width) => bone(`${String(width)}%`, 14, 12)).join('');
  return (
    `<div class="sr" role="status">Loading live data from the testnet.</div>${strip}<div class="hgrid">` +
    `<div class="lcol">${skeletonPanel('Inflow', bone('100%', 160))}${skeletonPanel('Recent payments', lines)}</div>` +
    `<div class="rcol">${skeletonPanel('Route health', lines)}</div></div>`
  );
}

const reconHtml = (books: bigint, balances: readonly ChainBalance[] | undefined, unread: boolean): string => {
  if (balances === undefined) return '<div class="kpi-c recon"></div>';
  const chain = balances.reduce((sum, { balance }) => sum + balance, 0n);
  if (books === chain) return `<div class="kpi-c recon">Matches the balance held on Stellar.</div>`;
  const gap = books - chain;
  if (unread)
    return `<div class="kpi-c recon">This page can no longer read some older payments. Stellar holds ${usdc(gap < 0n ? -gap : gap)} ${gap < 0n ? 'more' : 'less'} than it shows.</div>`;
  return `<div class="kpi-c recon bad">Our records show ${usdc(books)}, Stellar holds ${usdc(chain)}, difference ${gap < 0n ? '−' : ''}${usdc(gap < 0n ? -gap : gap)}.</div>`;
};

export function introHtml(sandboxed: boolean): string {
  const open = sandboxed
    ? '<button class="btn primary" type="button" data-go="sandbox" data-waiting>Open Test mode</button>'
    : '';
  return (
    `<section class="panel intro" aria-label="What Inflowtrace does"><div>` +
    `<h2>A customer typed 443 instead of 43. Whose money is it?</h2>` +
    `<p class="muted">It happens with real money too: a payment to an exchange with one digit too many in its customer number ` +
    `<a href="https://stellar.expert/explorer/public/tx/7f0210362e79eb29421e775b8cef7e977bbe36c7fd9e60834a29b3b2e6686e28" target="_blank" rel="noreferrer noopener">came back 35 hours later</a>. ` +
    `Inflowtrace suggests a credit only on strong evidence. ` +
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
export const TRY_DONE_KEY = 'inflowtrace-try-done';

const TRY_STEPS = ['send', 'settle', 'pay'] as const;
export type TryStep = (typeof TRY_STEPS)[number];

export function tryDone(
  store: Pick<Storage, 'getItem' | 'setItem'>,
  stored: readonly string[],
  step?: TryStep,
): TryStep[] {
  const before = store.getItem(TRY_DONE_KEY) ?? '';
  const kept = before.split(',');
  const paid = stored.some((key) => key.startsWith(SESSION_PREFIX));
  const done = TRY_STEPS.filter((s) => s === step || kept.includes(s) || (s === 'pay' && paid));
  if (done.join(',') !== before) cachePut(store, TRY_DONE_KEY, done.join(','));
  return done;
}

const LAND_MS = 2000;

export function landingTracker(): (
  rows: readonly PaymentRow[],
  live: boolean,
  at: number,
) => ReadonlyMap<string, number> {
  let seen: Set<string> | undefined;
  const landed = new Map<string, number>();
  return (rows, live, at) => {
    if (live) {
      const txs = arrivedRows(rows).flatMap((row) => row.stellarTx ?? []);
      for (const tx of txs) if (seen && !seen.has(tx)) landed.set(tx, at);
      seen = new Set([...(seen ?? []), ...txs]);
    }
    return new Map([...landed].flatMap(([tx, from]) => (at - from < LAND_MS ? [[tx, at - from] as const] : [])));
  };
}

function tryItHtml(done: readonly TryStep[]): string {
  const steps: Record<TryStep, [string, string]> = {
    send: ['Send a test payment', `<button class="btn" type="button" data-try-send>Send payment</button>`],
    settle: ['Settle it in Test mode', '<a class="btn" href="#sandbox" data-go="sandbox">Open Test mode</a>'],
    pay: ['Open a pay page', '<a class="btn" href="pay.html?id=43&amp;amount=2">Open pay page</a>'],
  };
  const cells = TRY_STEPS.map((step, i) => {
    const ticked = done.includes(step);
    const [title, action] = steps[step];
    return (
      `<li${ticked ? ' class="done"' : ''}><span class="tn" aria-hidden="true">${ticked ? icon('check') : String(i + 1)}</span>` +
      `<b>${title}${ticked ? '<span class="sr">, done</span>' : ''}</b>${action}</li>`
    );
  }).join('');
  return (
    `<section class="panel tryit" aria-label="Try it"><div class="ph"><h2>Try it</h2>` +
    `<span class="muted sm">${String(done.length)} of ${String(TRY_STEPS.length)}<span class="sr"> done</span></span>` +
    `<button class="btn icb" type="button" data-try-dismiss aria-label="Dismiss">${icon('cross')}</button></div>` +
    `<ol role="list">${cells}</ol></section>`
  );
}

interface HomeInput {
  rows: readonly PaymentRow[];
  transit: Transit | undefined;
  now: number;
  period: Period;
  offline?: boolean;
  chain?: readonly ChainBalance[] | undefined;
  saved?: number | undefined;
  guide?: readonly TryStep[] | undefined;
  mine?: Mine | undefined;
  fresh?: ReadonlyMap<string, number>;
  unread?: boolean | undefined;
}

export function homeHtml({
  rows,
  transit,
  now,
  period,
  offline = false,
  chain,
  saved,
  guide,
  mine,
  fresh = new Map(),
  unread = false,
}: HomeInput): string {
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
  const asOf =
    transit?.at === undefined || updating
      ? ''
      : `<div class="kpi-c"><span class="asof">As of ${clock(transit.at)} UTC</span></div>`;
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
      `</div><div class="kpi-c">${caption}</div>${asOf}</section>`;
  const strip =
    `<div class="strip${updating ? ' stale' : ''}" role="group" aria-label="Treasury summary">` +
    `<section class="cell" aria-label="Treasury balance">` +
    `<div class="kpi-h">Treasury balance</div><div class="kpi-v">${amountHtml(t.balance)}<small>USDC</small></div>` +
    split +
    (updating
      ? `<div class="kpi-c recon">${asOfHtml(saved)}</div>`
      : reconHtml(t.balance, offline ? undefined : chain, unread)) +
    `</section>${moving}</div>`;
  const health = offline
    ? ''
    : `<section class="panel" id="routes" aria-label="Route health"><div class="ph"><h2>Route health</h2>${asOf}</div>` +
      `<ul class="routes">${routes(rows, transit, now, updating)
        .map((r) => `<li><b>${r.name}</b>${BADGE[r.state]}<span class="when">${r.time}</span></li>`)
        .join('')}</ul><p class="hint">${ROUTE_HINT}</p></section>`;
  const none =
    `<div class="res info fault" role="status">${icon('down')}<span>` +
    `<b>No deposits yet.</b> Share the pay page to receive the first one. <a href="pay.html">Open pay page</a></span>` +
    `</div>`;
  const grid = empty
    ? health && `<div class="hgrid solo"><div class="rcol">${health}</div></div>`
    : `<div class="hgrid"><div class="lcol">${inflowPanel(rows, saved ?? now, period, offline, updating)}${recentPanel(rows, fresh)}</div>` +
      `<div class="rcol">${unmatchedPanel(rows, now)}${health}</div></div>`;
  const row = mine === undefined ? '' : mineRow(mine);
  return `${delayedBanner(rows, now)}${row}${guide ? tryItHtml(guide) : ''}${empty && !offline && !updating ? none : ''}${strip}${grid}`;
}
