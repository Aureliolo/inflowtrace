import type { Address } from 'viem';
import { U64_MAX } from '../cctp.ts';
import { depositAddress as create2Address, type DepositFactory } from './address.ts';

const INIT_CODE_HASH = '0x1e1c47189b987ed4a0f95a3674d4c615ab177bb059bba5e0ec187345729297df';

const FACTORIES = {
  'ethereum-sepolia': '0x49ca200a86a8ce822177661ec7fbf613beb4f106',
  'base-sepolia': '0xf69d52b6a8f6cefd56817b580b1af9a62cddf72d',
  'arbitrum-sepolia': '0xa9843ace49abee5d1ec1c292bab83e7ec7307914',
  'op-sepolia': '0xa9843ace49abee5d1ec1c292bab83e7ec7307914',
  'avalanche-fuji': '0xa9843ace49abee5d1ec1c292bab83e7ec7307914',
} as const;

export type DepositNetwork = keyof typeof FACTORIES;
export type OwnFactory = Pick<DepositFactory, 'address' | 'initCodeHash'>;

export function depositAddress(customerId: bigint, from: DepositNetwork | OwnFactory): Address {
  if (typeof customerId !== 'bigint' || customerId < 0n || customerId > U64_MAX)
    throw new TypeError('customerId must be a bigint from 0 to 2^64 - 1, such as 43n.');
  if (typeof from === 'string') {
    if (!Object.hasOwn(FACTORIES, from))
      throw new TypeError(`network must be one of ${Object.keys(FACTORIES).join(', ')}.`);
    return create2Address({ address: FACTORIES[from], initCodeHash: INIT_CODE_HASH }, customerId);
  }
  if (!/^0x[0-9a-f]{64}$/i.test(from.initCodeHash)) throw new TypeError('initCodeHash must be 0x and 64 hex digits.');
  return create2Address(from, customerId);
}
