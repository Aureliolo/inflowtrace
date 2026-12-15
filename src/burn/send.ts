import { createPublicClient, createWalletClient, http, parseAbi, type Hex, type Transport } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS } from './chains.ts';
import type { BurnCall } from './plan.ts';

const erc20 = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
]);
const tokenMessenger = parseAbi([
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
]);

export interface SendOptions {
  env?: Record<string, string | undefined>;
  /** Defaults to the chain's public RPC, or BASE_RPC_URL style overrides through rpcUrl. */
  rpcUrl?: string;
  transport?: Transport;
}

/** Approves if needed, simulates, then burns. Returns the burn transaction hash. */
export async function sendBurn(call: BurnCall, options: SendOptions = {}): Promise<Hex> {
  const key = (options.env ?? process.env)['EVM_PRIVATE_KEY'];
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('EVM_PRIVATE_KEY must be set to a 0x-prefixed 32-byte hex key');
  const account = privateKeyToAccount(key as Hex);
  const chain = CHAINS[call.chain];
  const transport = options.transport ?? http(options.rpcUrl);
  const publicClient = createPublicClient({ chain: chain.viemChain, transport });
  const wallet = createWalletClient({ account, chain: chain.viemChain, transport });

  const allowance = await publicClient.readContract({
    address: chain.usdc,
    abi: erc20,
    functionName: 'allowance',
    args: [account.address, chain.tokenMessenger],
  });
  if (allowance < call.amount) {
    const approval = await wallet.writeContract({
      address: chain.usdc,
      abi: erc20,
      functionName: 'approve',
      args: [chain.tokenMessenger, call.amount],
    });
    await publicClient.waitForTransactionReceipt({ hash: approval });
  }
  const { request } = await publicClient.simulateContract({
    account,
    address: chain.tokenMessenger,
    abi: tokenMessenger,
    functionName: 'depositForBurnWithHook',
    args: [call.amount, call.destinationDomain, call.mintRecipient, call.burnToken, call.destinationCaller, call.maxFee, call.minFinalityThreshold, call.hookData],
  });
  return wallet.writeContract(request);
}
