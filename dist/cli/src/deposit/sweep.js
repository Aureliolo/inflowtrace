import { createPublicClient, createWalletClient, parseAbi, } from 'viem';
import { CHAINS } from "../burn/chains.js";
import { MAX_FAST_BPS } from "../burn/fee.js";
import { MIN_ATTRIBUTABLE } from "../minimum.js";
import { depositAddress } from "./address.js";
const erc20 = parseAbi(['function balanceOf(address account) view returns (uint256)']);
const factoryAbi = parseAbi(['function sweep(uint64 customerId) returns (uint256 amount)']);
const BPS = 10000n;
export const MIN_SWEEP = ((MIN_ATTRIBUTABLE / 10n) * BPS + (BPS - BigInt(MAX_FAST_BPS)) - 1n) / (BPS - BigInt(MAX_FAST_BPS));
export const MIN_SWEEP_GAS = 5000000000000000n;
export const hasGas = async (client, address) => (await client.getBalance({ address })) >= MIN_SWEEP_GAS;
export function evmSweeps({ chain: name, factory, customerIds, account, transport }) {
    const chain = CHAINS[name];
    const client = createPublicClient({ chain: chain.viemChain, transport });
    const wallet = createWalletClient({ account, chain: chain.viemChain, transport });
    return {
        chain: name,
        customerIds,
        balance: (customerId) => client.readContract({
            address: chain.usdc,
            abi: erc20,
            functionName: 'balanceOf',
            args: [depositAddress(factory, customerId)],
        }),
        enoughGas: () => hasGas(client, account.address),
        sweep: async (customerId) => {
            const { request } = await client.simulateContract({
                account,
                address: factory.address,
                abi: factoryAbi,
                functionName: 'sweep',
                args: [customerId],
            });
            const hash = await wallet.writeContract(request);
            const receipt = await client.waitForTransactionReceipt({ hash });
            if (receipt.status !== 'success')
                throw new Error(`The sweep transaction ${hash} reverted.`);
            return hash;
        },
    };
}
