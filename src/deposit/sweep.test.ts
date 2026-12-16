import { custom, decodeFunctionData, getAddress, parseAbi, parseTransaction, toHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { depositAddress } from './address.ts';
import { evmSweeps, MIN_SWEEP } from './sweep.ts';

const HASH = `0x${'ab'.repeat(32)}` as const;
const factory = { address: getAddress('0xabababababababababababababababababababab'), initCodeHash: '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd' } as const;
const account = privateKeyToAccount('0x0123456789012345678901234567890123456789012345678901234567890123');
const factoryAbi = parseAbi(['function sweep(uint64 customerId) returns (uint256 amount)']);

function fakeChain(balance: bigint, status = '0x1') {
  const calls: { to: string; data: Hex }[] = [];
  const sent: Hex[] = [];
  const transport = custom({
    request({ method, params }: { method: string; params?: unknown }) {
      const p = params as unknown[];
      switch (method) {
        case 'eth_chainId': return Promise.resolve('0xaa36a7');
        case 'eth_call': {
          const { to, data } = p[0] as { to: string; data: Hex };
          calls.push({ to, data });
          return Promise.resolve(toHex(balance, { size: 32 }));
        }
        case 'eth_getTransactionCount': return Promise.resolve('0x0');
        case 'eth_estimateGas': return Promise.resolve('0x30d40');
        case 'eth_maxPriorityFeePerGas': return Promise.resolve('0x1');
        case 'eth_gasPrice': return Promise.resolve('0x3b9aca00');
        case 'eth_getBlockByNumber': return Promise.resolve({ number: '0x1', baseFeePerGas: '0x3b9aca00', timestamp: '0x1', transactions: [] });
        case 'eth_sendRawTransaction': sent.push(p[0] as Hex); return Promise.resolve(HASH);
        case 'eth_getTransactionReceipt': return Promise.resolve({ transactionHash: HASH, status, blockNumber: '0x1', blockHash: HASH, transactionIndex: '0x0', from: '0x0', to: '0x0', cumulativeGasUsed: '0x1', gasUsed: '0x1', effectiveGasPrice: '0x1', logs: [], logsBloom: '0x0', type: '0x2', contractAddress: null });
        default: return Promise.reject(new Error(`unexpected ${method}`));
      }
    },
  });
  return { transport, calls, sent };
}

const sweeps = (chain: ReturnType<typeof fakeChain>) => evmSweeps({ chain: 'ethereum-sepolia', factory, customerIds: [43n], account, transport: chain.transport });

describe('MIN_SWEEP', () => {
  it('leaves at least the desk minimum after the largest fast fee, and not one unit less would', () => {
    const net = (gross: bigint): bigint => gross - (gross * 10n + 9_999n) / 10_000n;
    expect(net(MIN_SWEEP)).toBeGreaterThanOrEqual(1_000_000n);
    expect(net(MIN_SWEEP - 1n)).toBeLessThan(1_000_000n);
  });
});

describe('evmSweeps', () => {
  it('reads the USDC balance of the customer\'s own deposit address', async () => {
    const chain = fakeChain(5_000_000n);
    await expect(sweeps(chain).balance(43n)).resolves.toBe(5_000_000n);
    expect(chain.calls[0]?.data.toLowerCase()).toContain(depositAddress(factory, 43n).slice(2).toLowerCase());
    expect(chain.calls[0]?.to.toLowerCase()).toBe('0x1c7d4b196cb0c7b01d743fbc6116a902379c7238');
  });

  it('calls sweep on the factory for the id and returns the hash', async () => {
    const chain = fakeChain(0n);
    await expect(sweeps(chain).sweep(43n)).resolves.toBe(HASH);
    const [raw] = chain.sent;
    const tx = parseTransaction(raw ?? '0x');
    expect(tx.to?.toLowerCase()).toBe(factory.address.toLowerCase());
    expect(decodeFunctionData({ abi: factoryAbi, data: tx.data ?? '0x' })).toEqual({ functionName: 'sweep', args: [43n] });
  });

  it('throws when the sweep is mined as a failure', async () => {
    await expect(sweeps(fakeChain(0n, '0x0')).sweep(43n)).rejects.toThrow(`The sweep transaction ${HASH} reverted.`);
  });
});
