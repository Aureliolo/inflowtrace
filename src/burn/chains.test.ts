import { describe, expect, it } from 'vitest';
import { CHAINS, chainOfDomain } from './chains.ts';

const NEW = [
  {
    chain: 'arbitrum-sepolia',
    field: 'arbitrumDepositFactory',
    id: 421614,
    label: 'Arbitrum Sepolia',
    domain: 3,
    usdc: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d',
  },
  {
    chain: 'op-sepolia',
    field: 'opDepositFactory',
    id: 11155420,
    label: 'OP Sepolia',
    domain: 2,
    usdc: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7',
  },
  {
    chain: 'avalanche-fuji',
    field: 'avalancheDepositFactory',
    id: 43113,
    label: 'Avalanche Fuji',
    domain: 1,
    usdc: '0x5425890298aed601595a70AB815c96711a31Bc65',
  },
] as const;

describe('chainOfDomain', () => {
  it('names Ethereum Sepolia and Base Sepolia by CCTP domain', () => {
    expect(chainOfDomain(0)).toBe('ethereum-sepolia');
    expect(chainOfDomain(6)).toBe('base-sepolia');
  });
  it.each(NEW)('names $label by CCTP domain $domain', ({ chain, domain }) => {
    expect(chainOfDomain(domain)).toBe(chain);
  });
  it('returns nothing for Stellar, another domain or a non-number', () => {
    expect(chainOfDomain(27)).toBeUndefined();
    expect(chainOfDomain('stellar')).toBeUndefined();
  });
});

describe('CHAINS', () => {
  it('gives Ethereum Sepolia a second address over https', () => {
    expect(CHAINS['ethereum-sepolia'].backup).toMatch(/^https:\/\/[a-z.]+\.tenderly\.co$/);
  });

  it.each(NEW)(
    '$label carries its chain id, USDC, the shared CCTP V2 contracts and a public RPC',
    ({ chain, id, label, usdc }) => {
      const entry = CHAINS[chain];
      expect(entry.label).toBe(label);
      expect(entry.viemChain.id).toBe(id);
      expect(entry.usdc).toBe(usdc);
      expect(entry.tokenMessenger).toBe(CHAINS['base-sepolia'].tokenMessenger);
      expect(entry.messageTransmitter).toBe(CHAINS['base-sepolia'].messageTransmitter);
      expect(entry.rpc).toMatch(/^https:\/\/[a-z-]+\.publicnode\.com$/);
    },
  );
});
