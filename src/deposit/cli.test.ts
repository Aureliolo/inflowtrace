import { describe, expect, it } from 'vitest';
import { DEPLOYMENTS } from '../live/fake.ts';
import { depositAddress } from './address.ts';
import { WRONG_NETWORK_WARNING, runDepositAddress } from './cli.ts';

const depositFactory = { address: `0x${'ab'.repeat(20)}`, initCodeHash: `0x${'cd'.repeat(32)}`, deployTx: `0x${'ef'.repeat(32)}` } as const;
const recorded = { ...DEPLOYMENTS, depositFactory, customerIds: ['7', '43'] };

describe('inflowtrace deposit-address', () => {
  it('prints the CREATE2 address of an issued customer', () => {
    expect(runDepositAddress(['43'], () => recorded)).toEqual({ code: 0, out: `${depositAddress(depositFactory, 43n)}\n${WRONG_NETWORK_WARNING}` });
  });

  it('warns on the output that the address exists on Ethereum Sepolia only', () => {
    expect(runDepositAddress(['43'], () => recorded).out).toMatch(/only on Ethereum Sepolia.*any other network is not swept/);
  });

  it('refuses an id the treasury has not issued', () => {
    const result = runDepositAddress(['44'], () => recorded);
    expect(result.code).toBe(1);
    expect(result.out).toContain('not issued');
  });

  it('says so when no factory is recorded', () => {
    expect(runDepositAddress(['43'], () => DEPLOYMENTS)).toEqual({ code: 1, out: expect.stringContaining('No deposit factory') as string });
  });

  it('rejects a bad id, a flag and extra arguments with the usage', () => {
    for (const args of [[], ['abc'], ['-1'], ['43', '7'], ['43', '--x']]) {
      const result = runDepositAddress(args, () => recorded);
      expect(result.code).toBe(2);
      expect(result.out).toContain('Usage: inflowtrace deposit-address <customerId>');
    }
  });
});
