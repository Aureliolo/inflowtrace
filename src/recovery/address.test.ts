import { describe, expect, it } from 'vitest';
import { displayAddress, isSupportedChain, isValidSender, sameAddress } from './address.ts';
import { refundRefusal } from './decide.ts';

describe('sameAddress', () => {
  it('never matches a sender the ledger does not name, not even with itself', () => {
    expect(sameAddress('unknown (arrived through a mint)', 'unknown (arrived through a mint)')).toBe(false);
    expect(sameAddress('0xAB', '0xab')).toBe(true);
  });
});

describe('displayAddress', () => {
  it('prints an EVM address in EIP-55 checksum case whatever case it arrives in', () => {
    const checksum = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
    expect(displayAddress(checksum.toLowerCase())).toBe(checksum);
    expect(displayAddress(checksum)).toBe(checksum);
  });
  it('leaves a Stellar address as it is', () => {
    expect(displayAddress('GDKUEB62DFEXPXHUNLN75QV4FZ23KLK2RJBBQT7N7XAAAJHQ4PUNUPKW')).toBe(
      'GDKUEB62DFEXPXHUNLN75QV4FZ23KLK2RJBBQT7N7XAAAJHQ4PUNUPKW',
    );
  });
});

describe('isValidSender', () => {
  it.each([
    ['OP Sepolia', 2],
    ['Avalanche Fuji', 1],
    ['Arbitrum Sepolia', 3],
  ] as const)('takes an EVM address and no Stellar one as a %s sender', (_, domain) => {
    expect(isValidSender(domain, '0x9ef2513068b57e791e193d9bb176216ca7182fc6')).toBe(true);
    expect(isValidSender(domain, 'GDKUEB62DFEXPXHUNLN75QV4FZ23KLK2RJBBQT7N7XAAAJHQ4PUNUPKW')).toBe(false);
  });
});

describe('isSupportedChain', () => {
  it('accepts Stellar and every CCTP domain the burn command sends from', () => {
    for (const chain of ['stellar', 0, 1, 2, 3, 6]) expect(isSupportedChain(chain)).toBe(true);
  });
  it('refuses a domain the burn command does not use', () => {
    for (const chain of [4, 5, 27, -1, 1.5, 'solana']) expect(isSupportedChain(chain)).toBe(false);
    expect(refundRefusal(5, '0x9ef2513068b57e791e193d9bb176216ca7182fc6', 1_000_000n)).toContain('CCTP can refund to');
  });
});
