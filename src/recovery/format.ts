import { CHAINS } from '../burn/chains.ts';
import type { SourceChain } from './types.ts';
import { UNIT, formatUsdc } from './usdc.ts';

export { formatUsdc };

export const formatExact = (units: bigint): string =>
  `${String(units / UNIT)}.${String(units % UNIT).padStart(7, '0')}`;

export const exactIfRounded = (units: bigint, shown: string): string | undefined =>
  Number(formatExact(units)) === Number(shown) ? undefined : formatExact(units);

export function formatRounded(units: bigint): string {
  const cents = (units + 50_000n) / 100_000n;
  return `${String(cents / 100n)}.${String(cents % 100n).padStart(2, '0')}`;
}

const FOUR = 1000n;

export function underMinimum(units: bigint): string {
  const cut = units - (units % FOUR);
  return cut === 0n ? formatUsdc(units) : `${String(cut / UNIT)}.${String((cut % UNIT) / FOUR).padStart(4, '0')}`;
}

export function moneyText(units: bigint, minimum: bigint): string {
  if (units < minimum) return underMinimum(units);
  return formatRounded(units) === '0.00' && units > 0n ? formatUsdc(units) : formatRounded(units);
}

export const short = (text: string): string => `${text.slice(0, 10)}...${text.slice(-6)}`;

export const compactId = (text: string): string =>
  /^\d+-\d+$/.test(text) ? text.replace(/(^|-)0+(?=\d)/g, '$1') : text;

export const hash6 = (text: string): string => {
  const id = compactId(text);
  return id.length > 20 ? `${id.slice(0, 6)}...${id.slice(-6)}` : id;
};

export function chainLabel(domain: SourceChain): string {
  if (domain === 'stellar') return 'Stellar';
  return Object.values(CHAINS).find((chain) => chain.domain === domain)?.label ?? String(domain);
}

export const joinList = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;

export function formatAmount(units: bigint): string {
  return `${String(units / UNIT)}.${String(units % UNIT).padStart(7, '0')}`;
}
