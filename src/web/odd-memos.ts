import { escapeHtml } from '../desk/html.ts';
import type { Payment } from '../memos/horizon.ts';
import { digitsText, oddMemos, usualLength, type OddMemo } from '../memos/odd.ts';
import { printable } from '../memos/owner.ts';
import type { SenderRead } from '../memos/rows.ts';

function notesOf({ usual, digits, oneTypo }: OddMemo): string[] {
  const length =
    digits === undefined ? [] : [`${digitsText(digits.has)}. Almost every number here has ${String(digits.usual)}.`];
  if (usual === undefined) return length;
  const seen =
    digits === undefined
      ? `In the deposits read, this sender's only number was ${usual}`
      : `This sender's only ${String(digits.usual)} digit number before was ${usual}${oneTypo ? ', one typo away' : ''}`;
  return [...length, `${seen}. Confirm before crediting.`];
}

export interface OddList {
  readonly title: string;
  readonly lede: string;
  readonly rows: readonly { readonly deposit: Payment; readonly fact: string; readonly notes: readonly string[] }[];
}

export function oddList(deposits: readonly Payment[], sentBy?: ReadonlyMap<bigint, SenderRead>): OddList | undefined {
  const found = oddMemos(deposits, sentBy);
  if (found === undefined) return undefined;
  const length = usualLength(deposits);
  const unseen = length === undefined ? '' : ' A wrong digit that keeps the length is not seen.';
  const title = length === undefined ? 'Memos that are not a number' : 'Memos that do not fit';
  if (found.length === 0) {
    const digits = length === undefined ? '' : ` with ${digitsText(length)}`;
    return { title, lede: `None. Every text or ID memo read is a number${digits}.${unseen}`, rows: [] };
  }
  const unusual = length === undefined ? '' : ', or have an unusual number of digits';
  const rows = found
    .toSorted((a, b) => Number(b.deposit.token - a.deposit.token))
    .map((row) => ({
      deposit: row.deposit,
      fact: `Memo "${escapeHtml(printable(row.deposit.memo ?? ''))}"`,
      notes: notesOf(row),
    }));
  return {
    title,
    lede: `Almost every memo here is a number. These are not${unusual}. This account's owner may already have credited these deposits.${unseen}`,
    rows,
  };
}
