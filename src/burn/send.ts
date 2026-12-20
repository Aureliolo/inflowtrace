import { createPublicClient, createWalletClient, http, parseAbi, type Account, type Address, type Hex, type Transport } from 'viem';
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

export class BurnRevertedError extends Error {}

export class BurnSentError extends Error {
  override name = 'BurnSentError';
}

export interface SendOptions {
  env?: Record<string, string | undefined>;
  rpcUrl?: string | undefined;
  transport?: Transport;
  pollMs?: number;
}

export interface SubmitOptions {
  transport: Transport;
  pollMs?: number | undefined;
  receiptTimeoutMs?: number | undefined;
  onStep?: ((step: 'approve' | 'burn', hash: Hex) => void) | undefined;
  onAllowance?: ((enough: boolean) => void) | undefined;
}

const ALLOWANCE_READS = 20;

export function evmKey(env: Record<string, string | undefined>): Hex {
  const key = env['EVM_PRIVATE_KEY'];
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('EVM_PRIVATE_KEY must be set to a 0x-prefixed 32-byte hex key');
  return key as Hex;
}

export async function submitBurn(call: BurnCall, account: Account | Address, options: SubmitOptions): Promise<Hex> {
  const owner = typeof account === 'string' ? account : account.address;
  const chain = CHAINS[call.chain];
  const { transport } = options;
  const publicClient = createPublicClient({ chain: chain.viemChain, transport });
  const wallet = createWalletClient({ account, chain: chain.viemChain, transport });

  const readAllowance = () =>
    publicClient.readContract({ address: chain.usdc, abi: erc20, functionName: 'allowance', args: [owner, chain.tokenMessenger] });
  const enough = (await readAllowance()) >= call.amount;
  options.onAllowance?.(enough);
  if (!enough) {
    const approval = await wallet.writeContract({
      address: chain.usdc,
      abi: erc20,
      functionName: 'approve',
      args: [chain.tokenMessenger, call.amount],
    });
    options.onStep?.('approve', approval);
    await publicClient.waitForTransactionReceipt({ hash: approval, timeout: options.receiptTimeoutMs });
    // A load-balanced RPC can answer the next simulation from a node that has not seen the approval yet.
    for (let read = 0; (await readAllowance()) < call.amount; read += 1) {
      if (read === ALLOWANCE_READS) throw new Error('The approval was mined but the RPC still shows no allowance.');
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 2000));
    }
  }
  const { request } = await publicClient.simulateContract({
    account,
    address: chain.tokenMessenger,
    abi: tokenMessenger,
    functionName: 'depositForBurnWithHook',
    args: [call.amount, call.destinationDomain, call.mintRecipient, call.burnToken, call.destinationCaller, call.maxFee, call.minFinalityThreshold, call.hookData],
  });
  const hash = await wallet.writeContract(request);
  options.onStep?.('burn', hash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: options.receiptTimeoutMs }).catch((cause: unknown) => {
    throw new BurnSentError(`The burn transaction ${hash} was sent but its receipt could not be read: ${cause instanceof Error ? cause.message : 'unknown error'}`, { cause });
  });
  if (receipt.status !== 'success') throw new BurnRevertedError(`The burn transaction ${hash} reverted.`);
  return hash;
}

export async function sendBurn(call: BurnCall, options: SendOptions = {}): Promise<Hex> {
  const account = privateKeyToAccount(evmKey(options.env ?? process.env));
  return submitBurn(call, account, { transport: options.transport ?? http(options.rpcUrl), pollMs: options.pollMs });
}
