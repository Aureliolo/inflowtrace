import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  parseAbi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type Transport,
} from 'viem';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { MAX_FAST_BPS } from '../burn/fee.ts';
import { receiptUnread, sendSigned } from '../burn/send.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { depositAddress, type DepositFactory } from './address.ts';

const erc20 = parseAbi(['function balanceOf(address account) view returns (uint256)']);
const factoryAbi = parseAbi(['function sweep(uint64 customerId) returns (uint256 amount)']);

const BPS = 10_000n;

export const MIN_SWEEP =
  ((MIN_ATTRIBUTABLE / 10n) * BPS + (BPS - BigInt(MAX_FAST_BPS)) - 1n) / (BPS - BigInt(MAX_FAST_BPS));

export const MIN_SWEEP_GAS = 5_000_000_000_000_000n;

export const hasGas = async (
  client: { getBalance: (args: { address: Address }) => Promise<bigint> },
  address: Address,
): Promise<boolean> => (await client.getBalance({ address })) >= MIN_SWEEP_GAS;

export interface DepositSweeps {
  chain: ChainName;
  customerIds: readonly bigint[];
  balance: (customerId: bigint) => Promise<bigint>;
  sweep: (customerId: bigint) => Promise<Hex>;
  enoughGas?: () => Promise<boolean>;
  postponed?: (error: unknown) => boolean;
}

export interface SweepOptions {
  chain: ChainName;
  factory: Pick<DepositFactory, 'address' | 'initCodeHash'>;
  customerIds: readonly bigint[];
  account: Account;
  transport: Transport;
}

export function evmSweeps({ chain: name, factory, customerIds, account, transport }: SweepOptions): DepositSweeps {
  const chain = CHAINS[name];
  const client = createPublicClient({ chain: chain.viemChain, transport });
  const viemChain: Chain = chain.viemChain;
  const wallet = createWalletClient({ account, chain: viemChain, transport });
  return {
    chain: name,
    customerIds,
    balance: (customerId) =>
      client.readContract({
        address: chain.usdc,
        abi: erc20,
        functionName: 'balanceOf',
        args: [depositAddress(factory, customerId)],
      }),
    enoughGas: () => hasGas(client, account.address),
    sweep: async (customerId) => {
      const call = { abi: factoryAbi, functionName: 'sweep', args: [customerId] } as const;
      await client.simulateContract({ account, address: factory.address, ...call });
      const signed = await wallet.signTransaction(
        await wallet.prepareTransactionRequest({ account, to: factory.address, data: encodeFunctionData(call) }),
      );
      const hash = await sendSigned('sweep', client, signed);
      const receipt = await client.waitForTransactionReceipt({ hash }).catch(receiptUnread('sweep', hash));
      if (receipt.status !== 'success') throw new Error(`The sweep transaction ${hash} reverted.`);
      return hash;
    },
  };
}
