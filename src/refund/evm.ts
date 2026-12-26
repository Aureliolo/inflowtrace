import { createPublicClient, createWalletClient, http, parseAbi, type Hex, type Transport } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { evmKey, receiptUnread } from '../burn/send.ts';

const transmitter = parseAbi([
  'function receiveMessage(bytes message, bytes attestation) returns (bool)',
  'function usedNonces(bytes32 nonce) view returns (uint256)',
]);

export interface ReceiveOptions {
  env?: Record<string, string | undefined>;
  rpcUrl?: string | undefined;
  transport?: Transport;
}

export async function receivedOnEvm(chainName: ChainName, message: string, rpcUrl?: string): Promise<boolean> {
  const chain = CHAINS[chainName];
  const used = await createPublicClient({ chain: chain.viemChain, transport: http(rpcUrl) }).readContract({
    address: chain.messageTransmitter,
    abi: transmitter,
    functionName: 'usedNonces',
    args: [`0x${message.slice(26, 90)}`],
  });
  return used !== 0n;
}

export async function receiveOnEvm(
  chainName: ChainName,
  message: Hex,
  attestation: Hex,
  options: ReceiveOptions = {},
): Promise<Hex> {
  const account = privateKeyToAccount(evmKey(options.env ?? process.env));
  const chain = CHAINS[chainName];
  const transport = options.transport ?? http(options.rpcUrl);
  const publicClient = createPublicClient({ chain: chain.viemChain, transport });
  const { request } = await publicClient.simulateContract({
    account,
    address: chain.messageTransmitter,
    abi: transmitter,
    functionName: 'receiveMessage',
    args: [message, attestation],
  });
  const hash = await createWalletClient({ account, chain: chain.viemChain, transport }).writeContract(request);
  const receipt = await publicClient.waitForTransactionReceipt({ hash }).catch(receiptUnread('receive', hash));
  if (receipt.status !== 'success') throw new Error(`The receive transaction ${hash} reverted.`);
  return hash;
}
