import { escapeHtml } from '../demo/page.ts';
import type { Payment } from '../memos/horizon.ts';
import { oddMemos } from '../memos/odd.ts';
import { printable } from '../memos/owner.ts';
import { dateOf } from './payments.ts';

const TITLE = 'Memos that are not a number';

const panel = (lede: string, table = ''): string =>
  `<section class="panel t" aria-label="${TITLE}"><div class="ph"><div><h2>${TITLE}</h2>` +
  `<p class="lede">${lede}</p></div></div>${table}</section>`;

export function oddMemosHtml(
  deposits: readonly Payment[],
  money: (units: bigint) => string,
  link: (path: string, text: string) => string,
): string {
  const found = oddMemos(deposits);
  if (found === undefined) return '';
  if (found.length === 0) return panel('None. Every text or ID memo read is a number.');
  const rows = found
    .toSorted((a, b) => Number(b.deposit.token - a.deposit.token))
    .map(({ deposit, usual }) => {
      const received = `${dateOf(Date.parse(deposit.time) / 1000)} UTC`;
      const from = link(`account/${deposit.sender}`, deposit.sender);
      const transaction = link(`tx/${deposit.hash}`, deposit.hash);
      const same =
        usual === undefined
          ? ''
          : `<div class="muted sm">In the deposits read, this sender's only number was ${usual}. Confirm before crediting.</div>`;
      return (
        `<tr><td class="hide-sm muted">${received}</td><td><span class="num">${money(deposit.amount)} ${deposit.asset}</span>` +
        `<div class="show-sm muted sm">${received}<br>From ${from}<br>Transaction ${transaction}</div></td>` +
        `<td class="hide-sm">${from}</td><td>"${escapeHtml(printable(deposit.memo ?? ''))}"${same}</td>` +
        `<td class="hide-sm">${transaction}</td></tr>`
      );
    });
  return panel(
    "Almost every memo here is a number. These are not. This account's owner may already have credited these deposits.",
    `<table><thead><tr><th class="hide-sm">Received</th><th>Amount</th><th class="hide-sm">From</th><th>Memo</th>` +
      `<th class="hide-sm">Transaction</th></tr></thead><tbody>${rows.join('')}</tbody></table>`,
  );
}
