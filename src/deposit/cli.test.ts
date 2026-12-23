import { describe, expect, it } from 'vitest';
import { DEPLOYMENTS } from '../live/fake.ts';
import { depositAddress } from './address.ts';
import { runDepositAddress, wrongNetworkWarning } from './cli.ts';

const depositFactory = {
  address: `0x${'ab'.repeat(20)}`,
  initCodeHash: `0x${'cd'.repeat(32)}`,
  deployTx: `0x${'ef'.repeat(32)}`,
} as const;
const baseDepositFactory = {
  address: `0x${'12'.repeat(20)}`,
  initCodeHash: `0x${'34'.repeat(32)}`,
  deployTx: `0x${'56'.repeat(32)}`,
} as const;
const recorded = { ...DEPLOYMENTS, depositFactory, customerIds: ['7', '43'] };
const both = { ...recorded, baseDepositFactory };

describe('inflowtrace deposit-address', () => {
  it('prints the CREATE2 address of an issued customer', () => {
    expect(runDepositAddress(['43'], () => recorded)).toEqual({
      code: 0,
      out: `${depositAddress(depositFactory, 43n)}\n${wrongNetworkWarning('ethereum-sepolia')}`,
    });
  });

  it('prints the address of the recorded Base Sepolia factory with --network, and a different one from Ethereum Sepolia', () => {
    const base = runDepositAddress(['43', '--network', 'base-sepolia'], () => both);
    expect(base).toEqual({
      code: 0,
      out: `${depositAddress(baseDepositFactory, 43n)}\n${wrongNetworkWarning('base-sepolia')}`,
    });
    expect(base.out).not.toContain(depositAddress(depositFactory, 43n));
    expect(runDepositAddress(['--network', 'base-sepolia', '43'], () => both).code).toBe(0);
  });

  it('names both working networks and the one the address is for', () => {
    expect(runDepositAddress(['43'], () => both).out).toMatch(
      /work on Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia and Avalanche Fuji\. This one is for Ethereum Sepolia.*any other network is not swept/,
    );
    expect(runDepositAddress(['43', '--network', 'base-sepolia'], () => both).out).toContain(
      'This one is for Base Sepolia',
    );
  });

  it('says which network has no factory', () => {
    expect(runDepositAddress(['43', '--network', 'base-sepolia'], () => recorded)).toEqual({
      code: 1,
      out: expect.stringContaining('for base-sepolia') as string,
    });
  });

  it('rejects an unknown network with the usage', () => {
    const result = runDepositAddress(['43', '--network', 'solana'], () => both);
    expect(result.code).toBe(2);
    expect(result.out).toContain('The chain must be one of');
  });

  it('refuses an id the treasury has not issued', () => {
    const result = runDepositAddress(['44'], () => recorded);
    expect(result.code).toBe(1);
    expect(result.out).toContain('not issued');
  });

  it('says so when no factory is recorded', () => {
    expect(runDepositAddress(['43'], () => DEPLOYMENTS)).toEqual({
      code: 1,
      out: expect.stringContaining('No deposit factory') as string,
    });
  });

  it('rejects a bad id, a flag and extra arguments with the usage', () => {
    for (const args of [[], ['abc'], ['-1'], ['43', '7'], ['43', '--x']]) {
      const result = runDepositAddress(args, () => recorded);
      expect(result.code).toBe(2);
      expect(result.out).toContain('Usage: inflowtrace deposit-address <customerId> [--network');
    }
  });
});
