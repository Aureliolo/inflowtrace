import { describe, expect, it } from 'vitest';
import { displayAddress, isSupportedChain } from './address.ts';

describe('displayAddress', () => {
  it('prints an EVM address in EIP-55 checksum case whatever case it arrives in', () => {
    const checksum = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
    expect(displayAddress(checksum.toLowerCase())).toBe(checksum);
    expect(displayAddress(checksum)).toBe(checksum);
  });
  it('leaves a Stellar address as it is', () => {
    expect(displayAddress('GDKUEB62DFEXPXHUNLN75QV4FZ23KLK2RJBBQT7N7XAAAJHQ4PUNUPKW')).toBe('GDKUEB62DFEXPXHUNLN75QV4FZ23KLK2RJBBQT7N7XAAAJHQ4PUNUPKW');
  });
});

describe('isSupportedChain', () => {
  it('accepts Stellar and every CCTP domain the burn command sends from', () => {
    for (const chain of ['stellar', 0, 1, 2, 3, 6]) expect(isSupportedChain(chain)).toBe(true);
  });
  it('refuses a domain the burn command does not use', () => {
    for (const chain of [4, 5, 27, -1, 1.5, 'solana']) expect(isSupportedChain(chain)).toBe(false);
  });
});
