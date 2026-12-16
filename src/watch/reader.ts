import { StrKey } from '@stellar/stellar-sdk/base';
import { bytesToHex, createPublicClient, hexToBytes, http, parseAbiItem, type Hex, type Transport } from 'viem';
import { CHAINS, STELLAR_DOMAIN, type ChainName } from '../burn/chains.ts';
import { parseCustomerHook } from '../guard/hook.ts';

const DEPOSIT_FOR_BURN = parseAbiItem(
  'event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)',
);

const ZERO_BYTES32 = `0x${'00'.repeat(32)}`;

export interface Burn {
  tx: Hex;
  block: bigint;
  amount: bigint;
  /** Absent when the hook data is not our 8-byte customer id. */
  customerId?: bigint;
}

export interface ChainReader {
  head: () => Promise<bigint>;
  /** The burns to our receiver in the blocks from..to, both included. */
  burns: (from: bigint, to: bigint) => Promise<Burn[]>;
}

/** The receiver contract id as the bytes32 that CCTP names as mintRecipient. */
export const receiverBytes32 = (receiver: string): Hex => bytesToHex(StrKey.decodeContract(receiver));

export function evmReader(name: ChainName, receiver: Hex, options: { rpcUrl?: string | undefined; transport?: Transport } = {}): ChainReader {
  const chain = CHAINS[name];
  const client = createPublicClient({ chain: chain.viemChain, transport: options.transport ?? http(options.rpcUrl) });
  return {
    head: () => client.getBlockNumber(),
    burns: async (fromBlock, toBlock) => {
      const logs = await client.getLogs({ address: chain.tokenMessenger, event: DEPOSIT_FOR_BURN, fromBlock, toBlock });
      return logs
        // Only our receiver can call the mint for a burn that names a caller, so any other caller can never be delivered.
        .filter(({ args }) => {
          const caller = args.destinationCaller?.toLowerCase();
          return args.mintRecipient?.toLowerCase() === receiver.toLowerCase() && args.destinationDomain === STELLAR_DOMAIN && (caller === receiver.toLowerCase() || caller === ZERO_BYTES32);
        })
        .map(({ args, transactionHash, blockNumber }) => {
          const customerId = parseCustomerHook(hexToBytes(args.hookData ?? '0x'));
          return { tx: transactionHash, block: blockNumber, amount: args.amount ?? 0n, ...(customerId !== undefined && { customerId }) };
        });
    },
  };
}
