import { StrKey } from '@stellar/stellar-sdk/base';
import { bytesToHex, createPublicClient, hexToBytes, http, parseAbiItem, type Hex, type Transport } from 'viem';
import { CHAINS, STELLAR_DOMAIN, type ChainName } from '../burn/chains.ts';
import { parseCustomerHook } from '../guard/hook.ts';
import { ZERO_BYTES32 } from '../relayer/attestation.ts';

export const DEPOSIT_FOR_BURN = parseAbiItem(
  'event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)',
);

export interface Burn {
  tx: Hex;
  block: bigint;
  amount: bigint;
  customerId?: bigint;
  sender?: string;
}

export interface ChainReader {
  head: () => Promise<bigint>;
  burns: (from: bigint, to: bigint) => Promise<Burn[]>;
}

export type TimedReader = ChainReader & { time: (block: bigint) => Promise<number> };

export const receiverBytes32 = (receiver: string): Hex => bytesToHex(StrKey.decodeContract(receiver));

export function evmReader(
  name: ChainName,
  receiver: Hex,
  options: { rpcUrl?: string | undefined; transport?: Transport } = {},
): TimedReader {
  const chain = CHAINS[name];
  const client = createPublicClient({ chain: chain.viemChain, transport: options.transport ?? http(options.rpcUrl) });
  return {
    head: () => client.getBlockNumber(),
    time: async (blockNumber) => Number((await client.getBlock({ blockNumber })).timestamp),
    burns: async (fromBlock, toBlock) => {
      const logs = await client.getLogs({ address: chain.tokenMessenger, event: DEPOSIT_FOR_BURN, fromBlock, toBlock });
      return (
        logs
          // Only our receiver can call the mint for a burn that names a caller, so any other caller can never be delivered.
          .filter(({ args }) => {
            const caller = args.destinationCaller?.toLowerCase();
            return (
              args.mintRecipient?.toLowerCase() === receiver.toLowerCase() &&
              args.destinationDomain === STELLAR_DOMAIN &&
              (caller === receiver.toLowerCase() || caller === ZERO_BYTES32)
            );
          })
          .map(({ args, transactionHash, blockNumber }) => {
            const customerId = parseCustomerHook(hexToBytes(args.hookData ?? '0x'));
            return {
              tx: transactionHash,
              block: blockNumber,
              amount: args.amount ?? 0n,
              ...(customerId !== undefined && { customerId }),
              ...(args.depositor !== undefined && { sender: args.depositor }),
            };
          })
      );
    },
  };
}
