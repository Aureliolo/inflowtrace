import type { Hex } from 'viem';
import { baseSepolia, sepolia } from 'viem/chains';

export const STELLAR_DOMAIN = 27;

export const CHAINS = {
  'ethereum-sepolia': {
    viemChain: sepolia,
    domain: 0,
    usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
  },
  'base-sepolia': {
    viemChain: baseSepolia,
    domain: 6,
    usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
  },
} as const satisfies Record<string, { viemChain: object; domain: number; usdc: Hex; tokenMessenger: Hex }>;

export type ChainName = keyof typeof CHAINS;

export const USDC_DECIMALS = 6;
