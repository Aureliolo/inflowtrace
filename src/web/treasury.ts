import { CHAINS } from '../burn/chains.ts';
import type { Deployments } from '../deploy/record.ts';
import { amountHtml } from '../demo/page.ts';
import { chainLabel } from '../recovery/format.ts';
import type { Treasury } from '../recovery/types.ts';
import { icon } from './icons.ts';
import { customerCell } from './stray-rows.ts';
import { asOfHtml, dateOf, rowAmount, statusBadge, totals, type PaymentRow } from './payments.ts';
import { copyHtml } from './shared.ts';

const ACCEPTS = [...Object.values(CHAINS).map((chain) => chainLabel(chain.domain)), 'Stellar'].join(', ');

const MOVEMENTS = 5;

function movementsHtml(rows: readonly PaymentRow[]): string {
  if (rows.length === 0) return '<div class="empty"><b>No movements yet</b></div>';
  const body = rows.slice(0, MOVEMENTS).map((row) => `<tr><td class="num"><b>${rowAmount(row)}</b></td><td>${statusBadge(row.status)}</td><td>${customerCell(row)}</td><td class="hide-sm muted">${dateOf(row.time)}</td></tr>`).join('');
  return `<table><thead><tr><th>Amount</th><th>Status</th><th>Customer</th><th class="hide-sm">Date (UTC)</th></tr></thead><tbody>${body}</tbody></table>`;
}

export function treasuryList({ treasury: deployedTreasury, receiver, usdc, deployedAt }: Deployments, { minAmount }: Treasury, rows: readonly PaymentRow[] = [], saved?: number): string {
  const ids: readonly (readonly [label: string, value: string])[] = [['Treasury contract', deployedTreasury.id], ['Receiver contract', receiver.id], ['USDC token', usdc]];
  const idRows = ids.map(([label, value]) => `<dt>${label}</dt><dd class="addr">${copyHtml(value, `${label.toLowerCase()} ID`)}</dd>`).join('');
  return `<div class="card"><div class="det"><div class="kpi-h">${icon('vault')}Balance ${asOfHtml(saved)}</div><div class="kpi-v">${amountHtml(totals(rows).balance)}<small>USDC</small></div>
<dl class="kv cols"><dt>Network</dt><dd>Stellar testnet</dd><dt>Accepts</dt><dd>${ACCEPTS}</dd><dt>Minimum deposit</dt><dd>${amountHtml(minAmount)} USDC</dd><dt>Deployed (UTC)</dt><dd>${dateOf(Date.parse(deployedAt) / 1000)}</dd></dl>
<dl class="kv">${idRows}</dl></div></div>
<section class="panel" aria-label="Recent movements"><div class="ph"><h2>Recent movements</h2><a href="#payments" data-go="payments">View all</a></div><div class="tbl">${movementsHtml(rows)}</div></section>`;
}
