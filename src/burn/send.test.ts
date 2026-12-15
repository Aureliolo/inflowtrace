import { custom, decodeFunctionData, parseAbi, toHex, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { planBurn } from './plan.ts';
import { sendBurn } from './send.ts';

const KEY = '0x0123456789012345678901234567890123456789012345678901234567890123';
const HASH = `0x${'ab'.repeat(32)}` as const;
const RECEIVER = 'CC2C5QDACCF6QQE5NFFUHTPU4HSG4ELXEAXKQXHILY55BIPJ5OPCTDVW';
const call = (() => {
  const plan = planBurn({ chain: 'ethereum-sepolia', amount: '1', receiver: RECEIVER, customerId: 1n }, () => ({ ok: true, refusals: [], warnings: [] }));
  if (!plan.ok) throw new Error('plan refused');
  return plan.call;
})();
const erc20 = parseAbi(['function allowance(address,address) view returns (uint256)']);

function fakeChain(allowance: bigint) {
  const methods: string[] = [];
  const calls: Hex[] = [];
  const transport = custom({
    request({ method, params }: { method: string; params?: unknown }) {
      methods.push(method);
      const p = params as unknown[];
      switch (method) {
        case 'eth_chainId': return Promise.resolve('0xaa36a7');
        case 'eth_call': {
          const data = (p[0] as { data: Hex }).data;
          calls.push(data);
          return Promise.resolve(data.startsWith('0xdd62ed3e') ? toHex(allowance, { size: 32 }) : '0x');
        }
        case 'eth_getTransactionCount': return Promise.resolve('0x0');
        case 'eth_estimateGas': return Promise.resolve('0x30d40');
        case 'eth_maxPriorityFeePerGas': return Promise.resolve('0x1');
        case 'eth_gasPrice': return Promise.resolve('0x3b9aca00');
        case 'eth_getBlockByNumber': return Promise.resolve({ number: '0x1', baseFeePerGas: '0x3b9aca00', timestamp: '0x1', transactions: [] });
        case 'eth_sendRawTransaction': return Promise.resolve(HASH);
        case 'eth_getTransactionReceipt': return Promise.resolve({ transactionHash: HASH, status: '0x1', blockNumber: '0x1', blockHash: HASH, transactionIndex: '0x0', from: '0x0', to: '0x0', cumulativeGasUsed: '0x1', gasUsed: '0x1', effectiveGasPrice: '0x1', logs: [], logsBloom: '0x0', type: '0x2', contractAddress: null });
        default: return Promise.reject(new Error(`unexpected ${method}`));
      }
    },
  });
  return { transport, methods, calls };
}

describe('sendBurn', () => {
  it('approves when the allowance is short, then burns and returns the hash', async () => {
    const chain = fakeChain(0n);
    await expect(sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport })).resolves.toBe(HASH);
    expect(chain.methods.filter((m) => m === 'eth_sendRawTransaction')).toHaveLength(2);
    expect(decodeFunctionData({ abi: erc20, data: chain.calls[0] ?? '0x' }).functionName).toBe('allowance');
  });

  it('skips the approval when the allowance covers the burn', async () => {
    const chain = fakeChain(call.amount);
    await sendBurn(call, { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport });
    expect(chain.methods.filter((m) => m === 'eth_sendRawTransaction')).toHaveLength(1);
  });

  it.each([undefined, '', 'not-a-key'])('refuses a missing or malformed key (%s) without echoing it', async (key) => {
    const chain = fakeChain(0n);
    const attempt = sendBurn(call, { env: { EVM_PRIVATE_KEY: key }, transport: chain.transport });
    await expect(attempt).rejects.toThrow(/EVM_PRIVATE_KEY/);
    await attempt.catch((e: unknown) => { expect(String(e)).not.toContain('not-a-key'); });
    expect(chain.methods).toEqual([]);
  });
});
