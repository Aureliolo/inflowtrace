import { depositAddress } from '../deposit/address.ts';
import type { Deployments } from '../deploy/record.ts';
import { escapeHtml } from '../demo/page.ts';
import type { Customer } from '../recovery/types.ts';
import { muxedContractAddress } from '../strkey.ts';
import { icon } from './icons.ts';
import { asOfHtml, customerCell, dateOf, usdc, type PaymentRow } from './payments.ts';
import { copyHtml, shortId } from './shared.ts';
import { who } from './stray-rows.ts';

export function customersHtml({ customerIds, depositFactory, treasury }: Deployments, customers: readonly Customer[], rows: readonly PaymentRow[], saved?: number): string {
  const issued = customers.filter((c) => customerIds === undefined || customerIds.includes(String(c.id)));
  if (issued.length === 0) return `<div class="tbl"><div class="empty">${icon('wallet')}<b>No customers yet</b></div></div>`;
  const body = issued.map((c, i) => {
    const paid = rows.filter((row) => row.customerId === c.id && row.status === 'Credited');
    const total = paid.reduce((sum, row) => sum + row.amount, 0n);
    const last = Math.max(0, ...paid.map((row) => row.time));
    const eth = depositFactory === undefined ? undefined : depositAddress(depositFactory, c.id);
    const id = `c${String(i)}`;
    const search = `Customer ${String(c.id)} ${c.label} ${eth ?? ''}`;
    const name = who(c.id, customers);
    return `<tr data-search="${escapeHtml(search)}" data-cid="${String(c.id)}"><td><button class="xb" type="button" aria-expanded="false" aria-controls="${id}">${icon('chev')}${customerCell(name)}</button></td><td class="hide-sm mono">${eth === undefined ? '—' : shortId(eth)}</td><td class="num">${paid.length === 0 ? '<span class="muted">No payments yet</span>' : `<b>${usdc(total)}</b>`}</td><td class="hide-sm muted">${last > 0 ? dateOf(last) : '—'}</td></tr><tr class="ex" id="${id}" hidden><td colspan="4"><dl class="kv">${eth === undefined ? '' : `<dt>Ethereum address</dt><dd class="addr">${copyHtml(eth, 'Ethereum address')}</dd>`}<dt>Deposit address for Customer ${String(c.id)}</dt><dd class="addr">${copyHtml(muxedContractAddress(treasury.id, c.id), 'Stellar address')}<a href="#treasury" data-go="treasury">Routes into the treasury ${shortId(treasury.id)}</a></dd></dl></td></tr>`;
  });
  return `${saved === undefined ? '' : `<p class="recon">${asOfHtml(saved)} Totals are from the last saved data.</p>`}<div class="tbl"><table><thead><tr><th>Customer</th><th class="hide-sm">Deposit address</th><th>Credited</th><th class="hide-sm">Last payment (UTC)</th></tr></thead><tbody>${body.join('')}</tbody></table><div class="pg"><span class="count">Showing 1-${String(issued.length)} of ${String(issued.length)}</span><span class="acts"><button class="btn" type="button" disabled>Previous</button><button class="btn" type="button" disabled>Next</button></span></div></div>`;
}
