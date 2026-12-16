import { createPublicClient, createWalletClient, parseAbi, type Account, type Hex, type Transport } from 'viem';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { MAX_FAST_BPS } from '../burn/fee.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { depositAddress, type DepositFactory } from './address.ts';

const erc20 = parseAbi(['function balanceOf(address account) view returns (uint256)']);
const factoryAbi = parseAbi(['function sweep(uint64 customerId) returns (uint256 amount)']);

const BPS = 10_000n;

/** The smallest balance worth sweeping, in USDC base units: the desk's minimum plus the most Circle's fast fee can take, so what arrives is never dust. */
export const MIN_SWEEP = ((MIN_ATTRIBUTABLE / 10n) * BPS + (BPS - BigInt(MAX_FAST_BPS)) - 1n) / (BPS - BigInt(MAX_FAST_BPS));

/** The deposit addresses of the issued customers on one chain. */
export interface DepositSweeps {
  chain: ChainName;
  /** The ids issued on the treasury. Nothing else is ever swept, since a sweep for any other id would arrive as a stray. */
  customerIds: readonly bigint[];
  balance: (customerId: bigint) => Promise<bigint>;
  /** Burns the whole balance of the customer's deposit address. Returns the transaction hash. */
  sweep: (customerId: bigint) => Promise<Hex>;
}

export interface SweepOptions {
  chain: ChainName;
  factory: Pick<DepositFactory, 'address' | 'initCodeHash'>;
  customerIds: readonly bigint[];
  /** Pays the gas of each sweep. */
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
    sweep: async (customerId) => {
      const { request } = await client.simulateContract({ account, address: factory.address, abi: factoryAbi, functionName: 'sweep', args: [customerId] });
      const hash = await wallet.writeContract(request);
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`The sweep transaction ${hash} reverted.`);
      return hash;
    },
  };
}
