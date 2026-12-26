import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  type Chain,
  type Hex,
  type Transport,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { evmKey, receiptUnread, sendSigned } from '../burn/send.ts';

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
  const call = { abi: transmitter, functionName: 'receiveMessage', args: [message, attestation] } as const;
  await publicClient.simulateContract({ account, address: chain.messageTransmitter, ...call });
  const viemChain: Chain = chain.viemChain;
  const wallet = createWalletClient({ account, chain: viemChain, transport });
  const signed = await wallet.signTransaction(
    await wallet.prepareTransactionRequest({
      account,
      to: chain.messageTransmitter,
      data: encodeFunctionData(call),
    }),
  );
  const hash = await sendSigned('receive', publicClient, signed);
  const receipt = await publicClient.waitForTransactionReceipt({ hash }).catch(receiptUnread('receive', hash));
  if (receipt.status !== 'success') throw new Error(`The receive transaction ${hash} reverted.`);
  return hash;
}
