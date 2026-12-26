import { type Address, type Hex } from 'viem';
export interface DepositFactory {
    address: Address;
    initCodeHash: Hex;
    deployTx: Hex;
}
export declare function depositAddress(factory: Pick<DepositFactory, 'address' | 'initCodeHash'>, customerId: bigint): Address;
