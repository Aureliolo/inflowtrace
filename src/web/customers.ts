import { depositAddress } from '../deposit/address.ts';
import type { Deployments } from '../deploy/record.ts';
import { escapeHtml } from '../demo/page.ts';
import type { Customer } from '../recovery/types.ts';
import { muxedContractAddress } from '../strkey.ts';
import { icon } from './icons.ts';
import { dateOf, usdc, type PaymentRow } from './payments.ts';
import { shortId } from './shared.ts';

const copy = (address: string, what: string): string => `<span class="mono">${escapeHtml(address)}</span><button class="btn icb" type="button" data-copy="${escapeHtml(address)}" aria-label="Copy ${what} address">${icon('copy')}</button>`;

export function customersHtml({ customerIds, depositFactory, treasury }: Deployments, customers: readonly Customer[], rows: readonly PaymentRow[]): string {
  const issued = customers.filter((c) => customerIds === undefined || customerIds.includes(String(c.id)));
  if (issued.length === 0) return `<div class="tbl"><div class="empty">${icon('wallet')}<b>No customers yet</b></div></div>`;
  const body = issued.map((c, i) => {
    const paid = rows.filter((row) => row.customerId === c.id && row.status === 'Credited');
    const total = paid.reduce((sum, row) => sum + row.amount, 0n);
    const last = Math.max(0, ...paid.map((row) => row.time));
    const eth = depositFactory === undefined ? undefined : depositAddress(depositFactory, c.id);
    const id = `c${String(i)}`;
    const search = `Customer ${String(c.id)} ${eth ?? ''}`;
    return `<tr data-search="${escapeHtml(search)}" data-cid="${String(c.id)}"><td><button class="xb" type="button" aria-expanded="false" aria-controls="${id}">${icon('chev')}Customer ${String(c.id)}</button></td><td class="hide-sm mono">${eth === undefined ? '—' : shortId(eth)}</td><td class="num">${paid.length === 0 ? '<span class="muted">No payments yet</span>' : `<b>${usdc(total)}</b>`}</td><td class="hide-sm muted">${last > 0 ? dateOf(last) : '—'}</td></tr><tr class="ex" id="${id}" hidden><td colspan="4"><dl class="kv">${eth === undefined ? '' : `<dt>Ethereum address</dt><dd class="addr">${copy(eth, 'Ethereum')}</dd>`}<dt>Stellar address</dt><dd class="addr">${copy(muxedContractAddress(treasury.id, c.id), 'Stellar')}</dd></dl></td></tr>`;
  });
  return `<div class="tbl"><table><thead><tr><th>Customer</th><th class="hide-sm">Deposit address</th><th>Credited</th><th class="hide-sm">Last payment (UTC)</th></tr></thead><tbody>${body.join('')}</tbody></table><div class="pg"><span class="count">Showing 1-${String(issued.length)} of ${String(issued.length)}</span><span class="acts"><button class="btn" type="button" disabled>Previous</button><button class="btn" type="button" disabled>Next</button></span></div></div>`;
}
