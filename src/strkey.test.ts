import { StrKey, encodeMuxedContractAddress } from '@stellar/stellar-sdk/base';
import { describe, expect, it } from 'vitest';
import { isValidContract, muxedContractAddress } from './strkey.ts';

const CONTRACT = 'CDHYX4EQACINBOFBWWHE723RY6XKXGTRNIOQGQZQKR4I4FFRKOG2JVJ7';

describe('strkey', () => {
  it.each([0n, 43n, 2n ** 63n, 2n ** 64n - 1n])('encodes customer %s like the SDK', (id) => {
    expect(muxedContractAddress(CONTRACT, id)).toBe(encodeMuxedContractAddress(CONTRACT, String(id)));
  });
  it('agrees with the SDK on which contract addresses are valid', () => {
    const bad = [
      CONTRACT.slice(0, -1) + 'A',
      CONTRACT.toLowerCase(),
      'C',
      '',
      StrKey.encodeEd25519PublicKey(Buffer.alloc(32)),
      CONTRACT + 'A',
    ];
    for (const address of [CONTRACT, ...bad]) expect(isValidContract(address)).toBe(StrKey.isValidContract(address));
    expect(isValidContract(CONTRACT)).toBe(true);
  });
  it('refuses to build a W address on something that is not a contract', () => {
    expect(() => muxedContractAddress('nope', 1n)).toThrow('contract');
  });
});
