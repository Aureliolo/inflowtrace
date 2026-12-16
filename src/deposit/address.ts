import { getCreate2Address, pad, toHex, type Address, type Hex } from 'viem';

/** The deposit factory on an EVM chain, as docs/deployments.json records it. */
export interface DepositFactory {
  address: Address;
  /** The init code hash of its Deposit contract, read from the factory when it was deployed. */
  initCodeHash: Hex;
  deployTx: Hex;
}

/** The deposit address of a customer. The factory computes the same CREATE2 address, so no chain read is needed. */
export function depositAddress(factory: Pick<DepositFactory, 'address' | 'initCodeHash'>, customerId: bigint): Address {
  return getCreate2Address({ from: factory.address, salt: pad(toHex(customerId), { size: 32 }), bytecodeHash: factory.initCodeHash });
}
