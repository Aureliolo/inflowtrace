import { encodePacked, getAddress, keccak256, pad, toHex } from 'viem';
import { describe, expect, it } from 'vitest';
import { depositAddress } from './address.ts';

const factory = {
  address: getAddress('0xabababababababababababababababababababab'),
  initCodeHash: '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd',
} as const;
const create2 = (id: bigint) =>
  getAddress(
    `0x${keccak256(encodePacked(['bytes1', 'address', 'bytes32', 'bytes32'], ['0xff', factory.address, pad(toHex(id), { size: 32 }), factory.initCodeHash])).slice(26)}`,
  );

describe('depositAddress', () => {
  it('is the CREATE2 address of the id under the factory', () => {
    expect(depositAddress(factory, 43n)).toBe(create2(43n));
    expect(depositAddress(factory, 0n)).toBe(create2(0n));
    expect(depositAddress(factory, 2n ** 64n - 1n)).toBe(create2(2n ** 64n - 1n));
  });

  it('differs per customer and per factory', () => {
    expect(depositAddress(factory, 43n)).not.toBe(depositAddress(factory, 44n));
    expect(
      depositAddress({ ...factory, address: getAddress('0x1212121212121212121212121212121212121212') }, 43n),
    ).not.toBe(depositAddress(factory, 43n));
  });
});
