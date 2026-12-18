import type { DeskItem } from '../demo/demo.ts';
import { groupDesk } from '../demo/page.ts';
import { formatRounded, formatUsdc } from '../recovery/format.ts';
import type { Treasury } from '../recovery/types.ts';

const DAY = 86_400;
const DAYS = 7;

interface Dated {
  time: number;
  amount: bigint;
}

export interface Trend {
  total: bigint;
  count: number;
  series: bigint[];
  change: number | undefined;
  firstDay: number;
}

const dayOf = (time: number): number => Math.floor(time / DAY);

export function trendOf(entries: readonly Dated[], lastDay: number): Trend {
  const sumIn = (from: number, to: number): bigint => entries.reduce((total, e) => (dayOf(e.time) >= from && dayOf(e.time) <= to ? total + e.amount : total), 0n);
  const firstDay = lastDay - DAYS + 1;
  const series = Array.from({ length: DAYS }, (_, i) => sumIn(firstDay + i, firstDay + i));
  const now = sumIn(firstDay, lastDay);
  const before = sumIn(firstDay - DAYS, firstDay - 1);
  return { total: entries.reduce((total, e) => total + e.amount, 0n), count: entries.length, series, change: before > 0n ? Math.round(Number(((now - before) * 100n) / before)) : undefined, firstDay };
}

function chart({ series }: Trend): string {
  const peak = series.reduce((a, b) => (b > a ? b : a), 1n);
  const step = 100 / (series.length - 1);
  const points = series.map((v, i) => `${(i * step).toFixed(1)},${(36 - Number((v * 32n) / peak)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,40 ${points.join(' ')} 100,40"/><polyline points="${points.join(' ')}"/></svg>`;
}

const dayLabel = (day: number): string => new Date(day * DAY * 1000).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });

function stat(name: string, noun: string, trend: Trend): string {
  const change = trend.change === undefined ? '' : `, ${trend.change < 0 ? 'down' : 'up'} ${String(Math.abs(trend.change))}% on the week before`;
  const plural = trend.count === 1 ? noun : `${noun}s`;
  const days = [0, 3, 6].map((i) => `<span>${dayLabel(trend.firstDay + i)}</span>`).join('');
  return `<div class="stat"><span class="lbl">${name}</span><div class="big"><b title="${formatUsdc(trend.total)} USDC">${formatRounded(trend.total)}</b> <span>USDC</span></div><p class="muted">${String(trend.count)} ${plural}${change}</p>${chart(trend)}<div class="axis">${days}</div></div>`;
}

export function homeStats(items: readonly DeskItem[], treasury: Treasury): string {
  const { paid, done } = groupDesk(items);
  const entries = (list: readonly DeskItem[]): Dated[] => list.filter((i) => treasury.assets.includes(i.deposit.asset) && i.deposit.ledgerTime > 1e9).map((i) => ({ time: i.deposit.ledgerTime, amount: i.deposit.amount }));
  const paidEntries = entries(paid);
  const doneEntries = entries(done);
  const latest = Math.max(0, ...paidEntries.concat(doneEntries).map((e) => e.time));
  if (latest === 0) return '';
  const lastDay = dayOf(latest);
  return `<section class="stats">${stat('Paid volume', 'payment', trendOf(paidEntries, lastDay))}${stat('Settled strays', 'settled stray', trendOf(doneEntries, lastDay))}</section>`;
}
