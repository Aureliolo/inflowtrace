import { custom, decodeFunctionData, parseAbi, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { CHAINS } from '../burn/chains.ts';
import { BurnSentError } from '../burn/send.ts';
import { NODE_STUBS } from '../deposit/rpc-stubs.ts';
import { receiveOnEvm } from './evm.ts';

const KEY = '0x0123456789012345678901234567890123456789012345678901234567890123';
const HASH = `0x${'cd'.repeat(32)}` as const;
const abi = parseAbi(['function receiveMessage(bytes message, bytes attestation) returns (bool)']);

const ok = `0x${'00'.repeat(31)}01`;
const receipt = (status: string) => ({
  transactionHash: HASH,
  status,
  blockNumber: '0x1',
  blockHash: HASH,
  transactionIndex: '0x0',
  from: '0x0',
  to: '0x0',
  cumulativeGasUsed: '0x1',
  gasUsed: '0x1',
  effectiveGasPrice: '0x1',
  logs: [],
  logsBloom: '0x0',
  type: '0x2',
  contractAddress: null,
});

function fakeChain(status = '0x1', readable = true, fails = '') {
  const calls: { to: string; data: Hex }[] = [];
  const answers: Record<string, unknown> = {
    ...NODE_STUBS,
    eth_sendRawTransaction: HASH,
    eth_blockNumber: '0x1',
    ...(readable ? { eth_getTransactionReceipt: receipt(status) } : { eth_getTransactionByHash: { hash: HASH } }),
    eth_call: ok,
  };
  const transport = custom({
    request({ method, params }: { method: string; params?: unknown }) {
      if (method === 'eth_call') calls.push((params as { to: string; data: Hex }[])[0] ?? { to: '', data: '0x' });
      if (method === fails) return Promise.reject(new Error('timed out'));
      return method in answers ? Promise.resolve(answers[method]) : Promise.reject(new Error(`unexpected ${method}`));
    },
  });
  return { transport, calls };
}

describe('receiveOnEvm', () => {
  it("calls receiveMessage on the chain's transmitter with the message and attestation and returns the hash", async () => {
    const chain = fakeChain();
    await expect(
      receiveOnEvm('ethereum-sepolia', '0x0102', '0x03', { env: { EVM_PRIVATE_KEY: KEY }, transport: chain.transport }),
    ).resolves.toBe(HASH);
    expect(chain.calls[0]?.to.toLowerCase()).toBe(CHAINS['ethereum-sepolia'].messageTransmitter.toLowerCase());
    expect(decodeFunctionData({ abi, data: chain.calls[0]?.data ?? '0x' }).args).toEqual(['0x0102', '0x03']);
  });

  it('throws when the receive reverts', async () => {
    await expect(
      receiveOnEvm('ethereum-sepolia', '0x01', '0x02', {
        env: { EVM_PRIVATE_KEY: KEY },
        transport: fakeChain('0x0').transport,
      }),
    ).rejects.toThrow('reverted');
  });

  it('says the receive may have been sent when its receipt cannot be read', async () => {
    await expect(
      receiveOnEvm('ethereum-sepolia', '0x01', '0x02', {
        env: { EVM_PRIVATE_KEY: KEY },
        transport: fakeChain('0x1', false).transport,
      }),
    ).rejects.toBeInstanceOf(BurnSentError);
  });

  it.each([
    ['eth_sendRawTransaction', true],
    ['eth_estimateGas', false],
  ])('says the receive may have been sent only when the send itself fails (%s)', async (method, maybe) => {
    const failed = await receiveOnEvm('ethereum-sepolia', '0x01', '0x02', {
      env: { EVM_PRIVATE_KEY: KEY },
      transport: fakeChain('0x1', true, method).transport,
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect(failed instanceof BurnSentError).toBe(maybe);
  });

  it('needs EVM_PRIVATE_KEY', async () => {
    await expect(receiveOnEvm('base-sepolia', '0x01', '0x02', { env: {} })).rejects.toThrow('EVM_PRIVATE_KEY');
  });
});
