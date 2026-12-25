import { describe, expect, it, vi } from 'vitest';
import { fakeLive } from '../live/fake.ts';
import type { Live } from '../live/live.ts';
import { RECEIVE_REFUND_USAGE, runReceiveRefund } from './receive.ts';

const BURN = 'b'.repeat(64);

function setup(settle: 'success' | 'recorded' | 'failed' | 'unknown' = 'success', overrides: Partial<Live> = {}) {
  const client = {
    settle: vi.fn(() => Promise.resolve(settle)),
    settleRefund: vi.fn(() => Promise.resolve({ hash: 'x', settled: true })),
    attest: vi.fn(() => Promise.resolve({ message: '0x0102', attestation: '0x03' })),
    received: vi.fn(() => Promise.resolve(false)),
    receive: vi.fn(() => Promise.resolve(`0x${'e'.repeat(64)}`)),
  };
  return {
    client,
    run: (args: string[]) => runReceiveRefund(args, fakeLive({ refundClient: () => client, ...overrides })),
  };
}

describe('inflowtrace receive-refund', () => {
  it('attests the treasury burn and receives it on the chain given', async () => {
    const { client, run } = setup();
    const result = await run(['--chain', 'ethereum-sepolia', BURN]);
    expect(result.code).toBe(0);
    expect(client.receive).toHaveBeenCalledExactlyOnceWith('ethereum-sepolia', {
      message: '0x0102',
      attestation: '0x03',
    });
    expect(result.out).toContain(`https://sepolia.etherscan.io/tx/0x${'e'.repeat(64)}`);
  });

  it('refuses a hash that did not settle and receives nothing', async () => {
    const { client, run } = setup('failed');
    expect((await run(['--chain', 'base-sepolia', BURN])).out).toContain('is not a settled Stellar transaction');
    expect(client.receive).not.toHaveBeenCalled();
  });

  it('gives the usage for a missing or malformed hash or an unknown chain', async () => {
    const { run } = setup();
    for (const args of [
      ['--chain', 'base-sepolia'],
      ['--chain', 'base-sepolia', '0xabc'],
      ['--chain', 'mainnet', BURN],
    ]) {
      const result = await run(args);
      expect(result.code).toBe(2);
      expect(result.out).toContain(RECEIVE_REFUND_USAGE);
    }
  });

  it('stops before sending when a key is missing', async () => {
    const { client, run } = setup('success', {
      preflight: () => {
        throw new Error('EVM_PRIVATE_KEY is not set.');
      },
    });
    expect((await run(['--chain', 'base-sepolia', BURN])).out).toContain('Cannot start: EVM_PRIVATE_KEY is not set.');
    expect(client.settle).not.toHaveBeenCalled();
  });
});
