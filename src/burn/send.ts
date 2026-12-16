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

export interface SendOptions {
  env?: Record<string, string | undefined>;
  /** Defaults to the chain's public RPC. */
  rpcUrl?: string | undefined;
  transport?: Transport;
  /** Wait between allowance reads after approving. */
  pollMs?: number;
}

export interface SubmitOptions {
  transport: Transport;
  pollMs?: number | undefined;
  /** Called with each transaction hash as soon as it is sent, before it is mined. */
  onStep?: ((step: 'approve' | 'burn', hash: Hex) => void) | undefined;
}

const ALLOWANCE_READS = 20;

/** The signing key from EVM_PRIVATE_KEY, checked for shape. */
export function evmKey(env: Record<string, string | undefined>): Hex {
  const key = env['EVM_PRIVATE_KEY'];
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('EVM_PRIVATE_KEY must be set to a 0x-prefixed 32-byte hex key');
  return key as Hex;
}

/** Approves if needed, simulates, then burns. Returns the burn transaction hash. The account is a local key or a wallet's address. */
export async function submitBurn(call: BurnCall, account: Account | Address, options: SubmitOptions): Promise<Hex> {
  const owner = typeof account === 'string' ? account : account.address;
  const chain = CHAINS[call.chain];
  const { transport } = options;
  const publicClient = createPublicClient({ chain: chain.viemChain, transport });
  const wallet = createWalletClient({ account, chain: chain.viemChain, transport });

  const readAllowance = () =>
    publicClient.readContract({ address: chain.usdc, abi: erc20, functionName: 'allowance', args: [owner, chain.tokenMessenger] });
  if ((await readAllowance()) < call.amount) {
    const approval = await wallet.writeContract({
      address: chain.usdc,
      abi: erc20,
      functionName: 'approve',
      args: [chain.tokenMessenger, call.amount],
    });
    options.onStep?.('approve', approval);
    await publicClient.waitForTransactionReceipt({ hash: approval });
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
  // Waiting here keeps a following burn from reading an allowance this one has not yet spent.
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`The burn transaction ${hash} reverted.`);
  return hash;
}

/** Burns with the key in EVM_PRIVATE_KEY. */
export async function sendBurn(call: BurnCall, options: SendOptions = {}): Promise<Hex> {
  const account = privateKeyToAccount(evmKey(options.env ?? process.env));
  return submitBurn(call, account, { transport: options.transport ?? http(options.rpcUrl), pollMs: options.pollMs });
}
