import { describe, expect, it } from 'vitest';
import { chainOfDomain } from './chains.ts';

describe('chainOfDomain', () => {
  it('names the two EVM source chains by CCTP domain', () => {
    expect(chainOfDomain(0)).toBe('ethereum-sepolia');
    expect(chainOfDomain(6)).toBe('base-sepolia');
  });
  it('returns nothing for Stellar, another domain or a non-number', () => {
    expect(chainOfDomain(27)).toBeUndefined();
    expect(chainOfDomain('stellar')).toBeUndefined();
  });
});
