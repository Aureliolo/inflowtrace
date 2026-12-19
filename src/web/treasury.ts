import type { Deployments } from '../deploy/record.ts';
import { amountHtml, escapeHtml } from '../demo/page.ts';
import type { Customer, Treasury } from '../recovery/types.ts';
import { copyButton } from './shared.ts';

const deployed = (iso: string): string =>
  `${new Date(iso).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} UTC`;

const payLink = (payPage: string, customerId: bigint): string => `${payPage}?id=${String(customerId)}&amount=`;

export function treasuryList({ receiver, treasury: deployedTreasury, usdc, deployedAt }: Deployments, { minAmount }: Treasury, customers: readonly Customer[], payPage: string): string {
  const mono = (value: string): string => `<dd class="mono">${escapeHtml(value)}</dd>`;
  const links = customers.map((c) => `<li><span>${escapeHtml(c.label)} (id ${String(c.id)})</span>${copyButton(payLink(payPage, c.id), 'Copy pay link', `Copy the pay link for ${c.label}`)}</li>`);
  return `<dl class="kv"><dt>Receiver</dt>${mono(receiver.id)}<dt>Treasury</dt>${mono(deployedTreasury.id)}<dt>USDC</dt>${mono(usdc)}<dt>Deployed</dt><dd>${deployed(deployedAt)}</dd><dt>Smallest amount</dt><dd>${amountHtml(minAmount)} USDC</dd><dt>Network</dt><dd>Stellar testnet</dd></dl>
<h2>Pay links</h2>
<p class="muted">Send a customer their link. The payer fills in the amount.</p>
<ul class="paylinks">${links.join('')}</ul>`;
}
