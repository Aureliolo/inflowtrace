import { CHAINS, STELLAR_CONTRACT_EXPLORER } from '../burn/chains.ts';
import { treasuriesOf, type Deployments } from '../deploy/record.ts';
import { amountHtml } from '../demo/page.ts';
import { chainLabel, joinList } from '../recovery/format.ts';
import type { Treasury } from '../recovery/types.ts';
import { icon } from './icons.ts';
import { asOfHtml, dateOf, totals, type ChainBalance, type PaymentRow } from './payments.ts';
import { copyHtml } from './shared.ts';

const ACCEPTS = joinList([...Object.values(CHAINS).map((chain) => chainLabel(chain.domain)), 'Stellar']);

const contractRow = (
  { treasury }: { treasury: string },
  i: number,
  chain: readonly ChainBalance[] | undefined,
): string => {
  const read = chain?.find((item) => item.treasury === treasury);
  const amount = read === undefined ? '' : `${amountHtml(read.balance)} USDC `;
  const note =
    i === 0 ? '' : '<div class="kpi-c">The older treasury keeps its balance. New payments go to the current one.</div>';
  return (
    `<dt>${i === 0 ? 'Current' : 'Previous'} contract</dt><dd>${amount}` +
    `<a class="ext" href="${STELLAR_CONTRACT_EXPLORER}${treasury}" target="_blank" rel="noreferrer noopener">` +
    `${icon('ext')}Explorer</a>${note}</dd>`
  );
};

export function treasuryList(
  deployments: Deployments,
  { minAmount }: Treasury,
  rows: readonly PaymentRow[] = [],
  saved?: number,
  chain?: readonly ChainBalance[],
  booked: readonly string[] = [],
): string {
  const { treasury: deployedTreasury, receiver, usdc, deployedAt } = deployments;
  const ids: readonly (readonly [label: string, value: string])[] = [
    ['Treasury contract', deployedTreasury.id],
    ['Receiver contract', receiver.id],
    ['USDC token', usdc],
  ];
  const idRows = ids
    .map(([label, value]) => `<dt>${label}</dt><dd class="addr">${copyHtml(value, `${label.toLowerCase()} ID`)}</dd>`)
    .join('');
  return (
    `<div class="card"><div class="det"><div class="kpi-h">${icon('vault')}Balance ${asOfHtml(saved)}</div>` +
    `<div class="kpi-v">${amountHtml(totals(rows).balance)}<small>USDC</small></div>
<dl class="kv cols"><dt>Network</dt><dd>Stellar testnet</dd><dt>Accepts</dt><dd>${ACCEPTS}</dd>` +
    `<dt>Minimum deposit</dt><dd>${amountHtml(minAmount)} USDC</dd><dt>Deployed (UTC)</dt><dd>` +
    `${dateOf(Date.parse(deployedAt) / 1000)}</dd>` +
    treasuriesOf(deployments)
      .filter(
        (item, i) =>
          i === 0 || booked.includes(item.treasury) || chain?.some(({ treasury }) => treasury === item.treasury),
      )
      .map((item, i) => contractRow(item, i, chain))
      .join('') +
    `</dl>
<details class="dt"><summary>${icon('chev')}Contract IDs</summary><dl class="kv">${idRows}</dl></details></div>` +
    `</div>`
  );
}
