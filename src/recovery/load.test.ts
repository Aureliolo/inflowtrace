import { describe, expect, it } from 'vitest';
import { parseDeposits } from './load.ts';
import { evmSender } from './fixtures.ts';

const file = (changes: Record<string, unknown>): string =>
  JSON.stringify([{ txHash: 't', ledgerTime: 1, sourceChain: 6, sender: evmSender, amount: '1', asset: 'x', destination: 'x', memo: null, hookCustomerId: null, ...changes }]);

describe('parseDeposits', () => {
  it('refuses an integer given as a JSON number', () => {
    expect(() => parseDeposits(file({ hookCustomerId: 0 }).replace('0', '9007199254740993'))).toThrow();
  });
  it('refuses an empty, negative or oversized integer string', () => {
    for (const amount of ['', '-5', '18446744073709551616']) expect(() => parseDeposits(file({ amount }))).toThrow();
  });
  it('keeps a u64 id exact', () => {
    expect(parseDeposits(file({ hookCustomerId: '9007199254740993' }))[0]?.hookCustomerId).toBe(9007199254740993n);
  });
  it('refuses a source chain that is not supported', () => {
    for (const sourceChain of [999, -1, 1.5, 'solana']) expect(() => parseDeposits(file({ sourceChain }))).toThrow();
  });
});
