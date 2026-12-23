import { CHAINS, type ChainName } from '../burn/chains.ts';
import { depositAddress } from '../deposit/address.ts';
import { depositFactoryOn, type Deployments } from '../deploy/record.ts';
import { escapeHtml } from '../demo/page.ts';
import type { Customer } from '../recovery/types.ts';
import { muxedContractAddress } from '../strkey.ts';
import { icon } from './icons.ts';
import { asOfHtml, dateOf, usdc, type PaymentRow } from './payments.ts';
import { copyHtml, shortId } from './shared.ts';
import { customerCell, who } from './stray-rows.ts';

const CHAIN_LIST = Object.keys(CHAINS) as ChainName[];
const COUNTED: ReadonlySet<PaymentRow['status']> = new Set(['Matched', 'Credited']);

export function customersHtml(
  deployments: Deployments,
  customers: readonly Customer[],
  rows: readonly PaymentRow[],
  saved?: number,
): string {
  const { customerIds, treasury } = deployments;
  const issued = customers.filter((c) => customerIds === undefined || customerIds.includes(String(c.id)));
  if (issued.length === 0)
    return `<div class="tbl"><div class="empty">${icon('wallet')}<b>No customers yet</b></div></div>`;
  const body = issued.map((c, i) => {
    const paid = rows.filter((row) => row.customerId === c.id && COUNTED.has(row.status));
    const total = paid.reduce((sum, row) => sum + row.amount, 0n);
    const last = Math.max(0, ...paid.map((row) => row.time));
    const addresses = CHAIN_LIST.map((chain) => {
      const factory = depositFactoryOn(deployments, chain);
      return factory === undefined ? undefined : depositAddress(factory, c.id);
    });
    const stellar = muxedContractAddress(treasury.id, c.id);
    const id = `c${String(i)}`;
    const search = `Customer ${String(c.id)} ${c.label} ${addresses.join(' ')}`;
    const name = who(c.id, customers);
    const cell = (address: string | undefined): string =>
      `<td class="hide-sm mono">${address === undefined ? '—' : shortId(address)}</td>`;
    const detail = (label: string, address: string | undefined, extra = ''): string =>
      address === undefined ? '' : `<dt>${label}</dt><dd class="addr">${copyHtml(address, label)}${extra}</dd>`;
    return (
      `<tr data-search="${escapeHtml(search)}" data-cid="${String(c.id)}"><td>` +
      `<button class="xb" type="button" aria-expanded="false" aria-controls="${id}">` +
      `${icon('chev')}${customerCell(name)}</button></td>${cell(stellar)}<td class="num">` +
      (paid.length === 0 ? '<span class="muted">No payments yet</span>' : `<b>${usdc(total)}</b>`) +
      `</td><td class="hide-sm muted">${last > 0 ? dateOf(last) : '—'}</td></tr><tr class="ex" id="${id}" hidden>` +
      `<td colspan="4"><dl class="kv">` +
      CHAIN_LIST.map((chain, n) => detail(`${CHAINS[chain].label} deposit address`, addresses[n])).join('') +
      detail(
        'Stellar address',
        stellar,
        `<a href="#treasury" data-go="treasury">Routes into the treasury ${shortId(treasury.id)}</a>`,
      ) +
      `</dl></td></tr>`
    );
  });
  return (
    (saved === undefined ? '' : `<p class="recon">${asOfHtml(saved)} Totals are from the last saved data.</p>`) +
    `<div class="tbl"><table class="cust"><thead><tr><th>Customer</th><th class="hide-sm">Stellar address</th>` +
    `<th>Matched</th><th class="hide-sm">Last payment (UTC)</th></tr></thead><tbody>${body.join('')}</tbody></table>` +
    `<div class="empty" data-none hidden><b>No customers match</b>` +
    `<button class="btn" type="button" data-clear-search>Clear search</button></div></div>`
  );
}
