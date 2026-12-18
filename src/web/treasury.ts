import type { Deployments } from '../deploy/record.ts';
import { amountHtml, escapeHtml } from '../demo/page.ts';
import type { Treasury } from '../recovery/types.ts';

const deployed = (iso: string): string =>
  `${new Date(iso).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} UTC`;

export function treasuryList({ receiver, treasury: deployedTreasury, usdc, deployedAt }: Deployments, { minAmount }: Treasury, network: string): string {
  const mono = (value: string): string => `<dd class="mono">${escapeHtml(value)}</dd>`;
  return `<dl class="kv"><dt>Receiver</dt>${mono(receiver.id)}<dt>Treasury</dt>${mono(deployedTreasury.id)}<dt>USDC</dt>${mono(usdc)}<dt>Deployed</dt><dd>${deployed(deployedAt)}</dd><dt>Smallest amount</dt><dd>${amountHtml(minAmount)} USDC</dd><dt>Network</dt><dd>${escapeHtml(network)}</dd></dl>`;
}
