import { CHAINS } from '../burn/chains.ts';
import type { SourceChain } from './types.ts';

const UNIT = 10_000_000n;

/** Two decimals, or more only when the amount has them. */
export function formatUsdc(units: bigint): string {
  return `${String(units / UNIT)}.${String(units % UNIT).padStart(7, '0').replace(/0+$/, '').padEnd(2, '0')}`;
}

/** A long hash or address cut to its ends. */
export const short = (text: string): string => `${text.slice(0, 10)}...${text.slice(-6)}`;

/** An event id is two numbers padded with zeros, so only the zeros are dropped and the digits that differ stay. */
export const compactId = (text: string): string => (/^\d+-\d+$/.test(text) ? text.replace(/(^|-)0+(?=\d)/g, '$1') : text);

/** A long hash cut to its first and last 6 characters. Short values stay whole. */
export const hash6 = (text: string): string => {
  const id = compactId(text);
  return id.length > 20 ? `${id.slice(0, 6)}...${id.slice(-6)}` : id;
};

export function chainLabel(domain: SourceChain): string {
  if (domain === 'stellar') return 'Stellar';
  const name = Object.entries(CHAINS).find(([, chain]) => chain.domain === domain)?.[0];
  return name === undefined ? String(domain) : name.replace(/(^|-)(\w)/g, (_, gap: string, letter: string) => `${gap && ' '}${letter.toUpperCase()}`);
}

export function formatAmount(units: bigint): string {
  return `${String(units / UNIT)}.${String(units % UNIT).padStart(7, '0')}`;
}
