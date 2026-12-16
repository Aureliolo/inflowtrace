import { CHAINS } from '../burn/chains.ts';
import type { SourceChain } from './types.ts';

const UNIT = 10_000_000n;

/** Two decimals, or more only when the amount has them. */
export function formatUsdc(units: bigint): string {
  return `${String(units / UNIT)}.${String(units % UNIT).padStart(7, '0').replace(/0+$/, '').padEnd(2, '0')}`;
}

/** A long hash or address cut to its ends. */
export const short = (text: string): string => `${text.slice(0, 10)}...${text.slice(-6)}`;

/** A long hash cut to its first and last 6 characters. Short values stay whole. */
export const hash6 = (text: string): string => (text.length > 20 ? `${text.slice(0, 6)}...${text.slice(-6)}` : text);

export function chainLabel(domain: SourceChain): string {
  if (domain === 'stellar') return 'Stellar';
  const name = Object.entries(CHAINS).find(([, chain]) => chain.domain === domain)?.[0];
  return name === undefined ? String(domain) : name.replace(/(^|-)(\w)/g, (_, gap: string, letter: string) => `${gap && ' '}${letter.toUpperCase()}`);
}

export function formatAmount(units: bigint): string {
  return `${String(units / UNIT)}.${String(units % UNIT).padStart(7, '0')}`;
}
