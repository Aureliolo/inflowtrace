import { CHAINS } from '../burn/chains.ts';
import { amountHtml, escapeHtml } from '../desk/html.ts';
import { chainLabel, formatRounded } from '../recovery/format.ts';
import type { SourceChain } from '../recovery/types.ts';
import { icon } from './icons.ts';
import { customerCell } from './stray-rows.ts';
import { testLeft, usdcText } from './test-payment.ts';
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
  const dates = starts.map(dated);
  return {
    total,
    count: rows.filter((row) => row.time >= start && row.time < end).length,
    bars,
    labels,
    dates,
    previous,
    previousLabel: today ? `Yesterday until ${clock(now)}` : `Previous ${String(days)} days, to this time`,
    change: previous > 0n ? Math.round((Number(total - previous) * 100) / Number(previous)) : undefined,
  };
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

function routeHint(states: ReadonlySet<Route['state']>): string {
  const meant = [
    states.has('ok') && 'Working: a delivery in the last 24 hours.',
    states.has('idle') && 'Quiet: no delivery in 24 hours.',
    states.has('warn') && `Delayed: a payment has waited over ${String(DELAYED_AFTER / 60)} min.`,
  ].filter((text) => text !== false);
  return [...meant, 'Times show the last delivery to this desk, not Test mode.'].join(' ');
}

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
    `<p class="none">None ${offline ? span : live}.` +
    (last > 0 ? ` Last payment <a href="#payments" data-go="payments">${dateOf(last)} UTC</a>.` : '') +
    '</p>'
  );
}

function inflowPanel(
  all: readonly PaymentRow[],
  now: number,
  chosen: Period,
  offline: boolean,
  updating: boolean,
): string {
  const quiet = !updating && inflow(all, now, '7d').count === 0;
  const period = quiet ? '7d' : chosen;
  const flow = inflow(all, now, period);
  const { peak, parts } = axis(Number(flow.bars.reduce((a, b) => (b > a ? b : a), 0n)) / UNIT);
  const name = PERIODS.find(([id]) => id === period)?.[1] ?? '';
  const dated = dateSpan(flow.dates, period);
  const window = offline ? `${period === 'today' ? ' ' : ', '}${dated.replace(/^from /, '')}` : '';
  const previousLabel = offline ? flow.previousLabel.replace('Yesterday', 'Day before') : flow.previousLabel;
  const against = `against ${previousLabel.startsWith('Yesterday') ? '' : 'the '}${previousLabel.toLowerCase()}`;
  const change =
    flow.change === undefined
      ? ''
      : `, amount ${flow.change < 0 ? 'down' : 'up'} ${String(Math.abs(flow.change))}%<span class="sr"> ${against}</span>`;
  const arrivals = `${String(flow.count)} ${flow.count === 1 ? 'arrival' : 'arrivals'}${window}${change}`;
  const height = (v: bigint): string => `${String((Number(v) / UNIT / peak) * 100)}%`;
  const bar = (v: bigint, i: number): string => {
    if (v === 0n) return '<div class="bk"></div>';
    const tip = `${flow.dates[i] ?? ''}: ${formatRounded(v)} USDC`;
    return (
      `<div class="bk" data-tip="${tip}" data-day="${flow.dates[i] ?? ''}" tabindex="0" role="img" aria-label="${tip}" ` +
      `style="--h:${height(v)}"><span class="amt" aria-hidden="true">${formatRounded(v)}</span>` +
      `<div class="bar" style="height:${height(v)}"></div></div>`
    );
  };
  const none = flow.count === 0;
  const seg = quiet
    ? ''
    : `<div class="seg" id="period" role="group" aria-label="Period">` +
      PERIODS.map(
        ([id, label]) =>
          `<button type="button" data-per="${id}" aria-pressed="${String(id === period)}">${label}</button>`,
      ).join('') +
      `</div>`;
  const open = `<section class="panel inflow${updating ? ' stale' : ''}" aria-label="Inflow"><div class="ph"><h2>Inflow</h2>${seg}</div>`;
  if (none && !updating) return `${open}${noneText(all, now, period, dated, offline)}</section>`;
  const ticks = Array.from({ length: parts + 1 }, (_, i) => Number(((peak * (parts - i)) / parts).toPrecision(3)));
  const scale = none || updating ? '' : ticks.map((tick) => `<span>${String(tick)}</span>`).join('');
  return (
    open +
    `<div class="ifig"><div><div class="kpi-v">${updating ? bone('96px', 28) : `${amountHtml(flow.total)}<small>USDC</small>`}</div>` +
    `<div class="kpi-c">${updating ? '&nbsp;' : arrivals}</div></div>` +
    `<div class="t"><div class="kpi-h">${updating ? '&nbsp;' : previousLabel}</div>` +
    `<b>${updating ? '&nbsp;' : usdc(flow.previous)}</b></div></div>
<div class="cbox${period === 'today' ? ' dense' : ''}"><div class="yl" aria-hidden="true">${scale}` +
    `</div><div class="bars" style="--parts:${String(parts)}" role="group" aria-label="Inflow, ${name}${updating ? '' : `, ${formatRounded(flow.total)} USDC`}">` +
    `${none ? '' : flow.bars.map(updating ? () => '<div class="bk"></div>' : bar).join('')}</div><div class="xl" aria-hidden="true">${flow.labels.map((l) => `<span>${l}</span>`).join('')}` +
    `</div></div></section>`
  );
}

const landing = (since: number | undefined, wide: boolean): string => {
  const names = [since === undefined ? '' : 'landed', wide ? 'hide-sm' : ''].filter(Boolean).join(' ');
  const style = since === undefined ? '' : ` style="--since:-${String(since)}ms"`;
  return names === '' ? '' : ` class="${names}"${style}`;
};

function recentPanel(rows: readonly PaymentRow[], fresh: ReadonlyMap<string, number>): string {
  const body = rows
    .slice(0, 5)
    .map(
      (row, i) =>
        `<tr${landing(fresh.get(row.stellarTx ?? ''), i > 2)}><td>${customerCell(row)}<div class="show-sm muted sm">${dateOf(row.time)}, ${chainLabel(row.domain)}</div>` +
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

export function homeLoadingHtml(sandboxed = false): string {
  const strip =
    `<div class="home-top" role="group" aria-label="Treasury summary"><section class="panel" aria-label="Treasury balance">` +
    `<div class="kpi-h">Treasury balance</div>` +
    `${bone('45%', 28, 6)}${bone('100%', 6, 16)}${bone('70%', 14, 12)}${bone('50%', 14, 28)}</section>` +
    `${sandboxed ? exampleHtml({ state: 'reading' }) : ''}</div>`;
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

export function homeHeadHtml(): string {
  return (
    `<div class="titlerow"><div class="home-title"><h1>Home</h1>` +
    `<span class="badge">Demo business, real testnet payments</span></div><div class="acts home-links">` +
    `<a href="inflowtrace-demo.mp4" target="_blank" rel="noreferrer">Demo video</a>` +
    `<a href="${SOURCE}" target="_blank" rel="noreferrer noopener">Source code</a>` +
    `<span class="upd" id="updated" data-upd></span></div></div>` +
    `<p class="lede">Inflowtrace finds Stellar deposits that arrived without a customer ID and checks what the ledger ` +
    `says before you send one back.</p>`
  );
}

export type Example =
  | { state: 'reading' }
  | { state: 'failed' }
  | { state: 'none' }
  | {
      state: 'waiting';
      tx: string;
      amount: string;
      why: string;
      named?: string | undefined;
      owner?: { name: string; id: string; ticks: readonly string[] };
    }
  | { state: 'settled'; amount: string; outcome: string; url: string };

const REVIEW = 'Review in Test mode';
const SEND = '<button class="btn primary" type="button" data-send>Send test payment</button>';

function exampleBody(example: Exclude<Example, { state: 'reading' }>): [string, string, string] {
  if (example.state === 'failed')
    return [
      'Test mode',
      '<p>Could not read Test mode just now.</p>',
      '<button class="btn primary" type="button" data-go="sandbox">Open Test mode</button>',
    ];
  if (example.state === 'none')
    return [
      'Test mode',
      `<p>No deposit is waiting. To make one now, press "Send test payment". ${testLeft()}</p>`,
      SEND,
    ];
  if (example.state === 'settled')
    return [
      'Last settled in Test mode',
      `<p><b class="amt">${escapeHtml(example.amount)}</b>: ${escapeHtml(example.outcome.charAt(0).toLowerCase() + example.outcome.slice(1))}. ` +
        `<a href="${escapeHtml(example.url)}" target="_blank" rel="noreferrer noopener">View transaction</a></p>`,
      SEND,
    ];
  const { amount, why, named, owner } = example;
  const title =
    named === undefined ? 'Missing customer ID' : owner?.id === named ? 'Unmatched deposit' : 'Wrong customer ID';
  const likely =
    owner === undefined
      ? '<p class="muted">No owner is suggested yet.</p>'
      : `<div class="who"><span>Likely <b>${escapeHtml(owner.name)}</b>, ID ${escapeHtml(owner.id)}</span>` +
        `<span class="badge ok">Strong match</span></div><ul>` +
        owner.ticks.map((tick) => `<li>${icon('check')}${escapeHtml(tick)}</li>`).join('') +
        '</ul>';
  return [
    title,
    `<p><b class="amt">${escapeHtml(amount)} USDC</b> arrived. ${escapeHtml(why)}</p>${likely}`,
    `<button class="btn primary" type="button" data-example>${REVIEW}</button>`,
  ];
}

export function exampleHtml(example: Example): string {
  const open = '<section class="panel case" aria-label="Test mode example">';
  if (example.state === 'reading')
    return (
      `${open}<div class="sr">Reading Test mode.</div>${bone('45%', 20)}${bone('90%', 14, 12)}` +
      `${bone('60%', 14, 12)}${bone('70%', 14, 12)}<div class="go">${bone('160px', 32)}</div></section>`
    );
  const [title, body, primary] = exampleBody(example);
  const badge =
    example.state === 'waiting' ? `<span class="badge warn">${icon('flask')}Waiting in Test mode</span>` : '';
  return (
    `${open}<div class="ph"><h2>${title}</h2>${badge}</div>${body}<div class="go">${primary}` +
    `<a class="btn" href="pay.html?id=43&amp;amount=2">Try a 2 USDC top-up</a>` +
    `<a href="#memos" data-go="memos">Missing memos on mainnet</a></div>` +
    (example.state === 'waiting'
      ? '<p class="muted sm">A test deposit. It is not part of the treasury balance.</p>'
      : '') +
    (example.state === 'settled'
      ? '<p class="muted sm">That was a test deposit. It never counted towards the treasury balance.</p>'
      : '') +
    `</section>`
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

interface HomeInput {
  rows: readonly PaymentRow[];
  transit: Transit | undefined;
  now: number;
  period: Period;
  offline?: boolean;
  chain?: readonly ChainBalance[] | undefined;
  saved?: number | undefined;
  example?: Example | undefined;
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
  example,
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
  const still = transit !== undefined && !reading && t.waiting === 0;
  const moving = offline
    ? ''
    : `<div class="transit" role="group" aria-label="In transit"><span class="kpi-h">In transit</span><b>` +
      (transit === undefined ? bone('64px', 16) : reading ? '—' : `${amountHtml(t.moving)} <small>USDC</small>`) +
      `</b>${still ? '' : `<span class="kpi-c">${caption}</span>`}</div>`;
  const strip =
    `<div class="home-top${updating ? ' stale' : ''}" role="group" aria-label="Treasury summary">` +
    `<section class="panel" aria-label="Treasury balance">` +
    `<div class="kpi-h">Treasury balance</div><div class="kpi-v">${amountHtml(t.balance)}<small>USDC</small></div>` +
    split +
    (updating
      ? `<div class="kpi-c recon">${asOfHtml(saved)}</div>`
      : reconHtml(t.balance, offline ? undefined : chain, unread)) +
    `${moving}</section>${example ? exampleHtml(example) : ''}</div>`;
  const list = routes(rows, transit, now, updating);
  const quiet = list.every((r) => r.state === 'idle');
  const health = offline
    ? ''
    : `<section class="panel" id="routes" aria-label="Route health"><div class="ph"><h2>Route health</h2></div>` +
      (quiet ? `<p class="all-quiet show-sm">All ${String(list.length)} quiet</p>` : '') +
      `<ul class="routes${quiet ? ' hide-sm' : ''}">${list
        .map((r) => `<li><b>${r.name}</b>${BADGE[r.state]}<span class="when">${r.time}</span></li>`)
        .join('')}</ul><p class="hint">${routeHint(new Set(list.map((r) => r.state)))}</p></section>`;
  const none =
    `<div class="res info fault" role="status">${icon('down')}<span>` +
    `<b>No deposits yet.</b> Share the pay page to receive the first one. <a href="pay.html">Open pay page</a></span>` +
    `</div>`;
  const grid = empty
    ? health && `<div class="hgrid solo"><div class="rcol">${health}</div></div>`
    : `<div class="hgrid"><div class="lcol">${inflowPanel(rows, saved ?? now, period, offline, updating)}${recentPanel(rows, fresh)}</div>` +
      `<div class="rcol">${unmatchedPanel(rows, now)}${health}</div></div>`;
  const row = mine === undefined ? '' : mineRow(mine);
  return `${delayedBanner(rows, now)}${row}${empty && !offline && !updating ? none : ''}${strip}${grid}`;
}
