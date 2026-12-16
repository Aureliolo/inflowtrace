import type { Hex } from 'viem';
import { baseSepolia, sepolia } from 'viem/chains';

export const STELLAR_DOMAIN = 27;

/** The testnet USDC asset, which is the only one the receiver and treasury handle. */
export const USDC_ASSET = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const STELLAR_EXPLORER = 'https://stellar.expert/explorer/testnet/tx/';

export const CHAINS = {
  'ethereum-sepolia': {
    viemChain: sepolia,
    domain: 0,
    usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    explorer: 'https://sepolia.etherscan.io/tx/',

    logRange: 1000n,
    // Where a first run starts, head minus this: about ten minutes of blocks, enough for a burn still waiting on its attestation.
    recentBlocks: 50n,
  },
  'base-sepolia': {
    viemChain: baseSepolia,
    domain: 6,
    usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    explorer: 'https://sepolia.basescan.org/tx/',
    // The public RPC refuses eth_getLogs over 200 blocks.
    logRange: 200n,
    recentBlocks: 300n,
  },
} as const satisfies Record<string, { viemChain: object; domain: number; usdc: Hex; tokenMessenger: Hex; messageTransmitter: Hex; explorer: string; logRange: bigint; recentBlocks: bigint }>;

export type ChainName = keyof typeof CHAINS;

/** The EVM chain a CCTP domain number stands for, if the product takes it. */
export function chainOfDomain(domain: unknown): ChainName | undefined {
  return (Object.keys(CHAINS) as ChainName[]).find((name) => CHAINS[name].domain === domain);
}

export const USDC_DECIMALS = 6;
