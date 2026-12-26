import { escapeHtml } from '../desk/html.ts';
import type { Payment } from '../memos/horizon.ts';
import { digitsText, oddMemos, usualLength, type OddMemo } from '../memos/odd.ts';
import { printable } from '../memos/owner.ts';
import type { SenderRead } from '../memos/rows.ts';
import { dateOf } from './payments.ts';

const panel = (title: string, lede: string, table = ''): string =>
  `<section class="panel t" aria-label="${title}"><div class="ph"><div><h2>${title}</h2>` +
  `<p class="lede">${lede}</p></div></div>${table}</section>`;

const muted = (text: string): string => `<div class="muted sm">${text}</div>`;

function noteHtml({ usual, digits, oneTypo }: OddMemo): string {
  const length =
    digits === undefined
      ? ''
      : muted(`${digitsText(digits.has)}. Almost every number here has ${String(digits.usual)}.`);
  if (usual === undefined) return length;
  const seen =
    digits === undefined
      ? `In the deposits read, this sender's only number was ${usual}`
      : `This sender's only ${String(digits.usual)} digit number before was ${usual}${oneTypo ? ', one typo away' : ''}`;
  return length + muted(`${seen}. Confirm before crediting.`);
}

export function oddMemosHtml(
  deposits: readonly Payment[],
  money: (units: bigint) => string,
  link: (path: string, text: string) => string,
  sentBy?: ReadonlyMap<bigint, SenderRead>,
): string {
  const found = oddMemos(deposits, sentBy);
  if (found === undefined) return '';
  const length = usualLength(deposits);
  const unseen = length === undefined ? '' : ' A wrong digit that keeps the length is not seen.';
  const title = length === undefined ? 'Memos that are not a number' : 'Memos that do not fit';
  if (found.length === 0) {
    const digits = length === undefined ? '' : ` with ${digitsText(length)}`;
    return panel(title, `None. Every text or ID memo read is a number${digits}.${unseen}`);
  }
  const rows = found
    .toSorted((a, b) => Number(b.deposit.token - a.deposit.token))
    .map((row) => {
      const { deposit } = row;
      const received = `${dateOf(Date.parse(deposit.time) / 1000)} UTC`;
      const from = link(`account/${deposit.sender}`, deposit.sender);
      const transaction = link(`tx/${deposit.hash}`, deposit.hash);
      return (
        `<tr><td class="hide-sm muted">${received}</td><td><span class="num">${money(deposit.amount)} ${deposit.asset}</span>` +
        `<div class="show-sm muted sm">${received}<br>From ${from}<br>Transaction ${transaction}</div></td>` +
        `<td class="hide-sm">${from}</td><td>"${escapeHtml(printable(deposit.memo ?? ''))}"${noteHtml(row)}</td>` +
        `<td class="hide-sm">${transaction}</td></tr>`
      );
    });
  const unusual = length === undefined ? '' : ', or have an unusual number of digits';
  return panel(
    title,
    `Almost every memo here is a number. These are not${unusual}. This account's owner may already have credited these deposits.${unseen}`,
    `<table><thead><tr><th class="hide-sm">Received</th><th>Amount</th><th class="hide-sm">From</th><th>Memo</th>` +
      `<th class="hide-sm">Transaction</th></tr></thead><tbody>${rows.join('')}</tbody></table>`,
  );
}
