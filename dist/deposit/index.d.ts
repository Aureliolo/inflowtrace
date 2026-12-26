import type { Address } from 'viem';
import { type DepositFactory } from './address.ts';
declare const FACTORIES: {
    readonly 'ethereum-sepolia': "0x49ca200a86a8ce822177661ec7fbf613beb4f106";
    readonly 'base-sepolia': "0xf69d52b6a8f6cefd56817b580b1af9a62cddf72d";
    readonly 'arbitrum-sepolia': "0xa9843ace49abee5d1ec1c292bab83e7ec7307914";
    readonly 'op-sepolia': "0xa9843ace49abee5d1ec1c292bab83e7ec7307914";
    readonly 'avalanche-fuji': "0xa9843ace49abee5d1ec1c292bab83e7ec7307914";
};
export type DepositNetwork = keyof typeof FACTORIES;
export type OwnFactory = Pick<DepositFactory, 'address' | 'initCodeHash'>;
export declare function depositAddress(customerId: bigint, from: DepositNetwork | OwnFactory): Address;
export {};
