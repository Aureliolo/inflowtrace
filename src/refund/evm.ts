import { createPublicClient, createWalletClient, http, parseAbi, type Hex, type Transport } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { evmKey } from '../burn/send.ts';

const transmitter = parseAbi(['function receiveMessage(bytes message, bytes attestation) returns (bool)']);

export interface ReceiveOptions {
  env?: Record<string, string | undefined>;
  /** Defaults to the chain's public RPC. */
  rpcUrl?: string | undefined;
  transport?: Transport;
}

/** Completes a burn on its destination chain, paying the gas from EVM_PRIVATE_KEY. Returns the receive transaction hash. */
export async function receiveOnEvm(chainName: ChainName, message: Hex, attestation: Hex, options: ReceiveOptions = {}): Promise<Hex> {
  const account = privateKeyToAccount(evmKey(options.env ?? process.env));
  const chain = CHAINS[chainName];
  const transport = options.transport ?? http(options.rpcUrl);
  const publicClient = createPublicClient({ chain: chain.viemChain, transport });
  const { request } = await publicClient.simulateContract({ account, address: chain.messageTransmitter, abi: transmitter, functionName: 'receiveMessage', args: [message, attestation] });
  const hash = await createWalletClient({ account, chain: chain.viemChain, transport }).writeContract(request);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`The receive transaction ${hash} reverted.`);
  return hash;
}
