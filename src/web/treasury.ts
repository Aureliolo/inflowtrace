import { CHAINS } from '../burn/chains.ts';
import type { Deployments } from '../deploy/record.ts';
import { amountHtml, escapeHtml } from '../demo/page.ts';
import { chainLabel } from '../recovery/format.ts';
import type { Treasury } from '../recovery/types.ts';
import { icon } from './icons.ts';
import { dateOf } from './payments.ts';

const ACCEPTS = [...Object.values(CHAINS).map((chain) => chainLabel(chain.domain)), 'Stellar'].join(', ');

export function treasuryList({ treasury: deployedTreasury, usdc, deployedAt }: Deployments, { minAmount }: Treasury): string {
  const mono = (value: string): string => `<dd><span class="mono">${escapeHtml(value)}</span></dd>`;
  return `<div class="card"><div class="det"><dl class="kv cols"><dt>Network</dt><dd>Stellar testnet</dd><dt>Accepts</dt><dd>${ACCEPTS}</dd><dt>Minimum deposit</dt><dd>${amountHtml(minAmount)} USDC</dd><dt>Deployed (UTC)</dt><dd>${dateOf(Date.parse(deployedAt) / 1000)}</dd></dl>
<details class="dt dis"><summary>${icon('chev')}Details</summary><dl class="kv"><dt>Treasury address</dt>${mono(deployedTreasury.id)}<dt>USDC token</dt>${mono(usdc)}</dl></details></div></div>`;
}
