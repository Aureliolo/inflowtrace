import { createPublicClient, createWalletClient, parseAbi, type Account, type Hex, type Transport } from 'viem';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { MAX_FAST_BPS } from '../burn/fee.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { depositAddress, type DepositFactory } from './address.ts';

const erc20 = parseAbi(['function balanceOf(address account) view returns (uint256)']);
const factoryAbi = parseAbi(['function sweep(uint64 customerId) returns (uint256 amount)']);

const BPS = 10_000n;

export const MIN_SWEEP = ((MIN_ATTRIBUTABLE / 10n) * BPS + (BPS - BigInt(MAX_FAST_BPS)) - 1n) / (BPS - BigInt(MAX_FAST_BPS));

export const MIN_SWEEP_GAS = 5_000_000_000_000_000n;

export interface DepositSweeps {
  chain: ChainName;
  customerIds: readonly bigint[];
  balance: (customerId: bigint) => Promise<bigint>;
  sweep: (customerId: bigint) => Promise<Hex>;
  enoughGas?: () => Promise<boolean>;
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
  const wallet = createWalletClient({ account, chain: chain.viemChain, transport });
  return {
    chain: name,
    customerIds,
    balance: (customerId) => client.readContract({ address: chain.usdc, abi: erc20, functionName: 'balanceOf', args: [depositAddress(factory, customerId)] }),
    enoughGas: async () => (await client.getBalance({ address: account.address })) >= MIN_SWEEP_GAS,
    sweep: async (customerId) => {
      const { request } = await client.simulateContract({ account, address: factory.address, abi: factoryAbi, functionName: 'sweep', args: [customerId] });
      const hash = await wallet.writeContract(request);
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`The sweep transaction ${hash} reverted.`);
      return hash;
    },
  };
}
