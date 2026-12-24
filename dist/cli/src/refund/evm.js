import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS } from "../burn/chains.js";
import { evmKey } from "../burn/send.js";
const transmitter = parseAbi(['function receiveMessage(bytes message, bytes attestation) returns (bool)']);
export async function receiveOnEvm(chainName, message, attestation, options = {}) {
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
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success')
        throw new Error(`The receive transaction ${hash} reverted.`);
    return hash;
}
