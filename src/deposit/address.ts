import { getCreate2Address, pad, toHex, type Address, type Hex } from 'viem';

export interface DepositFactory {
  address: Address;
  initCodeHash: Hex;
  deployTx: Hex;
}

export function depositAddress(factory: Pick<DepositFactory, 'address' | 'initCodeHash'>, customerId: bigint): Address {
  return getCreate2Address({
    from: factory.address,
    salt: pad(toHex(customerId), { size: 32 }),
    bytecodeHash: factory.initCodeHash,
  });
}
