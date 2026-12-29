import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type Transport,
} from 'viem';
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

export const receiptUnread =
  (what: string, hash: Hex) =>
  (cause: unknown): never => {
    throw new BurnSentError(
      `The ${what} transaction ${hash} was sent but its receipt could not be read: ${cause instanceof Error ? cause.message : 'unknown error'}`,
      { cause },
    );
  };

export const sendSigned = (
  what: string,
  client: { sendRawTransaction: (args: { serializedTransaction: Hex }) => Promise<Hex> },
  signed: Hex,
): Promise<Hex> =>
  client.sendRawTransaction({ serializedTransaction: signed }).catch((cause: unknown) => {
    throw new BurnSentError(
      `The ${what} transaction ${keccak256(signed)} may have been sent: ${cause instanceof Error ? cause.message : 'unknown error'}`,
      { cause },
    );
  });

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
  approveAmount?: bigint | undefined;
  onStep?: ((step: 'approve' | 'burn', hash: Hex) => void) | undefined;
  onAllowance?: ((enough: boolean) => void) | undefined;
  onBurnRequest?: (() => void) | undefined;
  sent?: (() => Promise<void>) | undefined;
}

const ALLOWANCE_READS = 20;
const BURN_TRIES = 4;

export function evmKey(env: Record<string, string | undefined>): Hex {
  const key = env['EVM_PRIVATE_KEY'];
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key))
    throw new Error('EVM_PRIVATE_KEY must be set to a 0x-prefixed 32-byte hex key');
  return key as Hex;
}

export async function submitBurn(call: BurnCall, account: Account | Address, options: SubmitOptions): Promise<Hex> {
  const owner = typeof account === 'string' ? account : account.address;
  const chain = CHAINS[call.chain];
  const viemChain: Chain = chain.viemChain;
  const { transport } = options;
  const publicClient = createPublicClient({ chain: chain.viemChain, transport });
  const wallet = createWalletClient({ account, chain: viemChain, transport });

  const pause = () => new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 2000));
  const readAllowance = () =>
    publicClient.readContract({
      address: chain.usdc,
      abi: erc20,
      functionName: 'allowance',
      args: [owner, chain.tokenMessenger],
    });
  const enough = (await readAllowance()) >= call.amount;
  options.onAllowance?.(enough);
  const local = typeof account !== 'string' && account.type === 'local';
  const pendingCount = () => publicClient.getTransactionCount({ address: owner, blockTag: 'pending' });
  let approvalNonce: number | undefined;
  if (!enough) {
    approvalNonce = local ? await pendingCount() : undefined;
    const approve = {
      abi: erc20,
      functionName: 'approve',
      args: [
        chain.tokenMessenger,
        options.approveAmount !== undefined && options.approveAmount > call.amount
          ? options.approveAmount
          : call.amount,
      ],
    } as const;
    const approval = local
      ? await sendSigned(
          'approval',
          publicClient,
          await wallet.signTransaction(
            await wallet.prepareTransactionRequest({
              account,
              to: chain.usdc,
              data: encodeFunctionData(approve),
              ...(approvalNonce !== undefined && { nonce: approvalNonce }),
            }),
          ),
        )
      : await wallet.writeContract({ address: chain.usdc, ...approve });
    options.onStep?.('approve', approval);
    await publicClient
      .waitForTransactionReceipt({ hash: approval, timeout: options.receiptTimeoutMs })
      .catch(receiptUnread('approval', approval));
    // A load-balanced RPC can answer the next simulation from a node that has not seen the approval yet.
    for (let read = 0; (await readAllowance()) < call.amount; read += 1) {
      if (read === ALLOWANCE_READS) throw new Error('The approval was mined but the RPC still shows no allowance.');
      await pause();
    }
  }
  const burn = {
    abi: tokenMessenger,
    functionName: 'depositForBurnWithHook',
    args: [
      call.amount,
      call.destinationDomain,
      call.mintRecipient,
      call.burnToken,
      call.destinationCaller,
      call.maxFee,
      call.minFinalityThreshold,
      call.hookData,
    ],
  } as const;
  let hash: Hex;
  for (let tries = 1; ; tries += 1) {
    let walletAsked = false;
    try {
      const { request } = await publicClient.simulateContract({ account, address: chain.tokenMessenger, ...burn });
      options.onBurnRequest?.();
      if (!local) {
        walletAsked = true;
        hash = await wallet.writeContract(request);
      } else {
        const nonce = approvalNonce === undefined ? undefined : Math.max(await pendingCount(), approvalNonce + 1);
        const signed = await wallet.signTransaction(
          await wallet.prepareTransactionRequest({
            account,
            to: chain.tokenMessenger,
            data: encodeFunctionData(burn),
            ...(nonce !== undefined && { nonce }),
          }),
        );
        hash = await sendSigned('burn', publicClient, signed);
      }
      break;
    } catch (error) {
      if (enough || walletAsked || error instanceof BurnSentError || tries === BURN_TRIES) throw error;
      await pause();
    }
  }
  options.onStep?.('burn', hash);
  await options.sent?.();
  const receipt = await publicClient
    .waitForTransactionReceipt({ hash, timeout: options.receiptTimeoutMs })
    .catch(receiptUnread('burn', hash));
  if (receipt.status !== 'success') throw new BurnRevertedError(`The burn transaction ${hash} reverted.`);
  return hash;
}

export async function sendBurn(call: BurnCall, options: SendOptions = {}): Promise<Hex> {
  const account = privateKeyToAccount(evmKey(options.env ?? process.env));
  return submitBurn(call, account, { transport: options.transport ?? http(options.rpcUrl), pollMs: options.pollMs });
}
