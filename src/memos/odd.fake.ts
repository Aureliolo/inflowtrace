import type { Payment } from './horizon.ts';

export const ALICE = 'GALICE';

let made = 0;

export function payment(memo: string, sender = ALICE, amount = 10_000_000n): Payment {
  made += 1;
  const time = '2026-12-13T06:00:00Z';
  return { token: BigInt(made), time, sender, amount, asset: 'USDC', memo, hash: `odd${String(made)}` };
}

export const numbered = (count: number, digits = 9): Payment[] =>
  Array.from({ length: count }, (_, i) => payment(String(10 ** (digits - 1) + (i % 50)), `GNOISE${String(i % 20)}`));

export const lengths = (counts: [digits: number, count: number][]): Payment[] =>
  counts.flatMap(([digits, count]) => numbered(count, digits));
