import { custom, decodeFunctionData, getAddress, parseAbi, parseTransaction, toHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { BurnSentError } from '../burn/send.ts';
import { depositAddress } from './address.ts';
import { NODE_STUBS, receiptOf } from './rpc-stubs.ts';
import { evmSweeps, MIN_SWEEP, MIN_SWEEP_GAS } from './sweep.ts';

const HASH = `0x${'ab'.repeat(32)}` as const;
const factory = {
  address: getAddress('0xabababababababababababababababababababab'),
  initCodeHash: '0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd',
} as const;
const account = privateKeyToAccount('0x0123456789012345678901234567890123456789012345678901234567890123');
const factoryAbi = parseAbi(['function sweep(uint64 customerId) returns (uint256 amount)']);

function fakeChain(balance: bigint, status = '0x1', eth = 10n ** 18n, readable = true, fails = '') {
  const calls: { to: string; data: Hex }[] = [];
  const sent: Hex[] = [];
  const transport = custom({
    request({ method, params }: { method: string; params?: unknown }) {
      const [first] = (params ?? []) as unknown[];
      if (method === 'eth_call') calls.push(first as { to: string; data: Hex });
      if (method === 'eth_sendRawTransaction') sent.push(first as Hex);
      const answers: Record<string, unknown> = {
        ...NODE_STUBS,
        eth_call: toHex(balance, { size: 32 }),
        eth_getBalance: toHex(eth),
        eth_sendRawTransaction: HASH,
        eth_blockNumber: '0x1',
        ...(readable
          ? { eth_getTransactionReceipt: receiptOf(HASH, status) }
          : { eth_getTransactionByHash: { hash: HASH } }),
      };
      if (method === fails) return Promise.reject(new Error('timed out'));
      return method in answers ? Promise.resolve(answers[method]) : Promise.reject(new Error(`unexpected ${method}`));
    },
  });
  return { transport, calls, sent };
}

const sweeps = (chain: ReturnType<typeof fakeChain>) =>
  evmSweeps({ chain: 'ethereum-sepolia', factory, customerIds: [43n], account, transport: chain.transport });

describe('MIN_SWEEP', () => {
  it('leaves at least the desk minimum after the largest fast fee, and not one unit less would', () => {
    const net = (gross: bigint): bigint => gross - (gross * 10n + 9_999n) / 10_000n;
    expect(net(MIN_SWEEP)).toBeGreaterThanOrEqual(1_000_000n);
    expect(net(MIN_SWEEP - 1n)).toBeLessThan(1_000_000n);
  });
});

describe('evmSweeps', () => {
  it("reads the USDC balance of the customer's own deposit address", async () => {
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
    expect(decodeFunctionData({ abi: factoryAbi, data: tx.data ?? '0x' })).toEqual({
      functionName: 'sweep',
      args: [43n],
    });
  });

  it('reports enough gas at the floor and not one wei under it', async () => {
    await expect(sweeps(fakeChain(0n, '0x1', MIN_SWEEP_GAS)).enoughGas?.()).resolves.toBe(true);
    await expect(sweeps(fakeChain(0n, '0x1', MIN_SWEEP_GAS - 1n)).enoughGas?.()).resolves.toBe(false);
  });

  it('says the sweep may have been sent when its receipt cannot be read', async () => {
    await expect(sweeps(fakeChain(0n, '0x1', 10n ** 18n, false)).sweep(43n)).rejects.toBeInstanceOf(BurnSentError);
  });

  it('says the sweep may have been sent when the answer to the send is lost', async () => {
    const chain = fakeChain(0n, '0x1', 10n ** 18n, true, 'eth_sendRawTransaction');
    await expect(sweeps(chain).sweep(43n)).rejects.toBeInstanceOf(BurnSentError);
  });

  it('does not say the sweep may have been sent when it fails before the send', async () => {
    const chain = fakeChain(0n, '0x1', 10n ** 18n, true, 'eth_estimateGas');
    const failed = await sweeps(chain)
      .sweep(43n)
      .catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(BurnSentError);
    expect(chain.sent).toEqual([]);
  });

  it('throws when the sweep is mined as a failure', async () => {
    await expect(sweeps(fakeChain(0n, '0x0')).sweep(43n)).rejects.toThrow(`The sweep transaction ${HASH} reverted.`);
  });
});
