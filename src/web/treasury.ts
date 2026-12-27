import { CHAINS, STELLAR_CONTRACT_EXPLORER } from '../burn/chains.ts';
import { treasuriesOf, type Deployments } from '../deploy/record.ts';
import { amountHtml } from '../desk/html.ts';
import { chainLabel, joinList } from '../recovery/format.ts';
import type { Treasury } from '../recovery/types.ts';
import { icon } from './icons.ts';
import {
  arrivedRows,
  asOfHtml,
  dateOf,
  dayOf,
  movements,
  statusBadge,
  totals,
  usdc,
  type ChainBalance,
  type PaymentRow,
} from './payments.ts';
import { copyHtml } from './shared.ts';

const ACCEPTS = joinList([...Object.values(CHAINS).map((chain) => chainLabel(chain.domain)), 'Stellar']);
const RECENT = 7;
const DAY = 86_400;

const contractRow = (
  { treasury }: { treasury: string },
  i: number,
  chain: readonly ChainBalance[] | undefined,
  sole: bigint | undefined,
): string => {
  const read = chain?.find((item) => item.treasury === treasury);
  const amount = read === undefined || read.balance === sole ? '' : `${amountHtml(read.balance)} USDC `;
  const note =
    i === 0 ? '' : '<div class="kpi-c">The older treasury keeps its balance. New payments go to the current one.</div>';
  const address = `<div class="addr">${copyHtml(treasury, `${i === 0 ? '' : 'previous '}treasury contract ID`)}</div>`;
  return (
    `<dt>${i === 0 ? 'Current' : 'Previous'} contract</dt><dd>${amount}` +
    `<a class="ext" href="${STELLAR_CONTRACT_EXPLORER}${treasury}" target="_blank" rel="noreferrer noopener">` +
    `${icon('ext')}Explorer</a>${address}${note}</dd>`
  );
};

const table = (title: string, head: readonly string[], lines: readonly string[]): string =>
  lines.length === 0
    ? ''
    : `<section class="tbl"><h2>${title}</h2><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>` +
      `<tbody>${lines.join('')}</tbody></table></section>`;

function dayLines(rows: readonly PaymentRow[]): string[] {
  const days = new Map<number, { into: bigint; out: bigint }>();
  for (const { at, direction, row } of movements(arrivedRows(rows))) {
    const day = Math.floor(at / DAY) * DAY;
    const found = days.get(day) ?? { into: 0n, out: 0n };
    found[direction === 'Out' ? 'out' : 'into'] += row.amount;
    days.set(day, found);
  }
  let balance = 0n;
  return [...days]
    .toSorted(([a], [b]) => a - b)
    .map(([day, { into, out }]) => {
      balance += into - out;
      return (
        `<tr><td>${dayOf(day)}</td><td class="num">${usdc(into)}</td><td class="num">${usdc(out)}</td>` +
        `<td class="num"><b>${usdc(balance)}</b></td></tr>`
      );
    })
    .toReversed()
    .slice(0, RECENT);
}

const outLines = (rows: readonly PaymentRow[]): string[] =>
  movements(arrivedRows(rows))
    .filter(({ direction }) => direction === 'Out')
    .slice(0, RECENT)
    .map(
      ({ row, at }) =>
        `<tr><td>${dateOf(at)}</td><td class="num">${usdc(row.amount)}</td><td>${statusBadge(row, true)}</td></tr>`,
    );

export function treasuryList(
  deployments: Deployments,
  { minAmount }: Treasury,
  rows: readonly PaymentRow[] = [],
  saved?: number,
  chain?: readonly ChainBalance[],
  booked: readonly string[] = [],
): string {
  const { receiver, usdc: token, deployedAt } = deployments;
  const { balance } = totals(rows);
  const ids: readonly (readonly [label: string, value: string])[] = [
    ['Receiver contract', receiver.id],
    ['USDC token', token],
  ];
  const idRows = ids
    .map(([label, value]) => `<dt>${label}</dt><dd class="addr">${copyHtml(value, `${label.toLowerCase()} ID`)}</dd>`)
    .join('');
  const contracts = treasuriesOf(deployments)
    .filter(
      (item, i) =>
        i === 0 || booked.includes(item.treasury) || chain?.some(({ treasury }) => treasury === item.treasury),
    )
    .map((item, i, listed) => contractRow(item, i, chain, listed.length === 1 ? balance : undefined))
    .join('');
  return (
    `<div class="tre"><div class="card"><div class="det"><div class="kpi-h">${icon('vault')}Balance ${asOfHtml(saved)}</div>` +
    `<div class="kpi-v">${amountHtml(balance)}<small>USDC</small></div>` +
    `<dl class="kv cols"><dt>Network</dt><dd>Stellar testnet</dd><dt>Accepts</dt><dd>${ACCEPTS}</dd>` +
    `<dt>Minimum deposit</dt><dd>${amountHtml(minAmount)} USDC</dd></dl>` +
    `<details class="dt"><summary>${icon('chev')}Contract</summary><dl class="kv"><dt>Deployed (UTC)</dt>` +
    `<dd>${dateOf(Date.parse(deployedAt) / 1000)}</dd>${contracts}${idRows}</dl></details></div></div>` +
    table('Balance by day', ['Day (UTC)', 'In', 'Out', 'Balance'], dayLines(rows)) +
    table('Money out', ['Date (UTC)', 'Amount', 'Status'], outLines(rows)) +
    `</div>`
  );
}
