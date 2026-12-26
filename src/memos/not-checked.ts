import { formatUsdc } from '../recovery/usdc.ts';
import type { Unchecked } from './horizon.ts';
import { printable } from './owner.ts';

const NAMED = 3;

const KINDS = {
  otherAsset: 'in another asset',
  under1: 'under 1 XLM or USDC',
  contract: 'sent by a contract',
} as const;

type Kind = keyof typeof KINDS;

interface Show {
  readonly text: (text: string) => string;
  readonly account: (id: string) => string;
  readonly transaction: (hash: string) => string;
}

const number = (units: bigint): string => {
  const [whole = '', cents = ''] = formatUsdc(units).split('.');
  return `${BigInt(whole).toLocaleString('en-GB')}.${cents}`;
};

const many = (count: number): string => `${count.toLocaleString('en-GB')} ${count === 1 ? 'deposit' : 'deposits'}`;

function assetName({ asset, issuer }: Unchecked, { text, account }: Show): string {
  const code = text(printable(asset));
  return issuer === undefined ? code : `${code} issued by ${account(issuer)}`;
}

function named(item: Unchecked & { kind: Kind }, show: Show): string {
  const from = item.sender === undefined ? '' : ` from ${show.account(item.sender)}`;
  const what = `${number(item.amount)} ${assetName(item, show)}${from}`;
  return `1 deposit ${KINDS[item.kind]} (${what}, transaction ${show.transaction(item.hash)})`;
}

function counted(items: readonly (Unchecked & { kind: Kind })[], show: Show): string {
  const assets = [...Map.groupBy(items, (item) => `${item.asset} ${item.issuer ?? ''}`).values()]
    .toSorted((a, b) => b.length - a.length)
    .flatMap((group) => group.slice(0, 1).map((first) => `${String(group.length)} ${assetName(first, show)}`));
  const kinds = Object.entries(KINDS)
    .filter(([kind]) => items.some((item) => item.kind === kind))
    .map(([, words]) => words);
  const last = kinds.pop() ?? '';
  const which = kinds.length === 0 ? last : `${kinds.join(', ')} or ${last}`;
  const more = assets.length - NAMED;
  const others = more > 0 ? ` and ${String(more)} other ${more === 1 ? 'asset' : 'assets'}` : '';
  return `${many(items.length)} ${which} (${assets.slice(0, NAMED).join(', ')}${others})`;
}

const hasKind = (item: Unchecked): item is Unchecked & { kind: Kind } => item.kind !== 'hashOrReturnMemo';

export function notCheckedText(left: readonly Unchecked[], show: Show): string {
  if (left.length === 0) return '';
  const items = left.filter(hasKind);
  const hashed = left.length - items.length;
  const parts = items.length > NAMED ? [counted(items, show)] : items.map((item) => named(item, show));
  if (hashed > 0) parts.push(`${many(hashed)} with a hash or return memo`);
  return `Not checked: ${parts.join(', ')}.`;
}
