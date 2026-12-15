import { describe, expect, it } from 'vitest';
import { displayAddress } from './address.ts';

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
