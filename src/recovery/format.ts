const UNIT = 10_000_000n;

/** Two decimals, or more only when the amount has them. */
export function formatUsdc(units: bigint): string {
  return `${String(units / UNIT)}.${String(units % UNIT).padStart(7, '0').replace(/0+$/, '').padEnd(2, '0')}`;
}

/** A long hash or address cut to its ends. */
export const short = (text: string): string => `${text.slice(0, 10)}...${text.slice(-6)}`;

export function formatAmount(units: bigint): string {
  return `${String(units / UNIT)}.${String(units % UNIT).padStart(7, '0')}`;
}
