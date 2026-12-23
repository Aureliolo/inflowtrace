export const UNIT = 10_000_000n;

export function formatUsdc(units: bigint): string {
  return `${String(units / UNIT)}.${String(units % UNIT)
    .padStart(7, '0')
    .replace(/0+$/, '')
    .padEnd(2, '0')}`;
}
