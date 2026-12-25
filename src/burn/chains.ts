import type { Hex } from 'viem';
import { arbitrumSepolia, avalancheFuji, baseSepolia, optimismSepolia, sepolia } from 'viem/chains';
import { STELLAR_DECIMALS, STELLAR_DOMAIN, STELLAR_USDC_ISSUER, TESTNET_USDC } from '../cctp.ts';

export { STELLAR_DECIMALS, STELLAR_DOMAIN };

export const USDC_ASSET = `USDC:${STELLAR_USDC_ISSUER.testnet}`;
export const STELLAR_EXPLORER = 'https://stellar.expert/explorer/testnet/tx/';
export const STELLAR_CONTRACT_EXPLORER = 'https://stellar.expert/explorer/testnet/contract/';

export const CHAINS = {
  'ethereum-sepolia': {
    viemChain: sepolia,
    label: 'Ethereum Sepolia',
    domain: 0,
    usdc: TESTNET_USDC[0],
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    explorer: 'https://sepolia.etherscan.io/tx/',
    explorerName: 'Etherscan',
    rpc: 'https://ethereum-sepolia-rpc.publicnode.com',
    backup: 'https://sepolia.gateway.tenderly.co',
    logRange: 1000n,
    recentBlocks: 50n,
  },
  'base-sepolia': {
    viemChain: baseSepolia,
    label: 'Base Sepolia',
    domain: 6,
    usdc: TESTNET_USDC[6],
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    explorer: 'https://sepolia.basescan.org/tx/',
    explorerName: 'BaseScan',
    rpc: 'https://base-sepolia-rpc.publicnode.com',
    // The public RPC refuses eth_getLogs over 200 blocks.
    logRange: 200n,
    recentBlocks: 3000n,
  },
  'arbitrum-sepolia': {
    viemChain: arbitrumSepolia,
    label: 'Arbitrum Sepolia',
    domain: 3,
    usdc: TESTNET_USDC[3],
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    explorer: 'https://sepolia.arbiscan.io/tx/',
    explorerName: 'Arbiscan',
    rpc: 'https://arbitrum-sepolia-rpc.publicnode.com',
    logRange: 10_000n,
    recentBlocks: 7200n,
  },
  'op-sepolia': {
    viemChain: optimismSepolia,
    label: 'OP Sepolia',
    domain: 2,
    usdc: TESTNET_USDC[2],
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    explorer: 'https://sepolia-optimism.etherscan.io/tx/',
    explorerName: 'Etherscan',
    rpc: 'https://optimism-sepolia-rpc.publicnode.com',
    logRange: 10_000n,
    recentBlocks: 900n,
  },
  'avalanche-fuji': {
    viemChain: avalancheFuji,
    label: 'Avalanche Fuji',
    domain: 1,
    usdc: TESTNET_USDC[1],
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    explorer: 'https://testnet.snowtrace.io/tx/',
    explorerName: 'Snowtrace',
    rpc: 'https://avalanche-fuji-c-chain-rpc.publicnode.com',
    // viem's default Fuji RPC refuses eth_getLogs over 100 blocks.
    defaultLogRange: 100n,
    logRange: 10_000n,
    recentBlocks: 900n,
  },
} as const satisfies Record<
  string,
  {
    viemChain: object;
    label: string;
    domain: number;
    usdc: Hex;
    tokenMessenger: Hex;
    messageTransmitter: Hex;
    explorer: string;
    explorerName: string;
    rpc: string;
    backup?: string;
    defaultLogRange?: bigint;
    logRange: bigint;
    recentBlocks: bigint;
  }
>;

export type ChainName = keyof typeof CHAINS;

export function chainOfDomain(domain: unknown): ChainName | undefined {
  return (Object.keys(CHAINS) as ChainName[]).find((name) => CHAINS[name].domain === domain);
}

export const USDC_DECIMALS = 6;

export const toCctpAmount = (stellarAmount: bigint): bigint =>
  stellarAmount / 10n ** BigInt(STELLAR_DECIMALS - USDC_DECIMALS);
