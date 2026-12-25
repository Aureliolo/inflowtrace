import { StrKey } from '@stellar/stellar-sdk/base';
import { describe, expect, it, vi } from 'vitest';
import { DEPLOYMENTS, fakeLive } from '../live/fake.ts';
import type { Live } from '../live/live.ts';
import { STELLAR_TOKEN_MESSENGER_MINTER } from '../scan/message.ts';
import { RECEIVE_REFUND_USAGE, runReceiveRefund } from './receive.ts';

const BURN = 'b'.repeat(64);

function burnBy(contract: string): string {
  const message = Buffer.alloc(376);
  message.set(STELLAR_TOKEN_MESSENGER_MINTER, 44);
  message.set(StrKey.decodeContract(contract), 248);
  return `0x${message.toString('hex')}`;
}

const MESSAGE = burnBy(DEPLOYMENTS.treasury.id);

function setup(settle: 'success' | 'recorded' | 'failed' | 'unknown' = 'success', overrides: Partial<Live> = {}) {
  const client = {
    settle: vi.fn(() => Promise.resolve(settle)),
    settleRefund: vi.fn(() => Promise.resolve({ hash: 'x', settled: true })),
    attest: vi.fn(() => Promise.resolve({ message: MESSAGE, attestation: '0x03' })),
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
      message: MESSAGE,
      attestation: '0x03',
    });
    expect(result.out).toContain(`https://sepolia.etherscan.io/tx/0x${'e'.repeat(64)}`);
  });

  it('reports a refund that already arrived and does not receive it again', async () => {
    const { client, run } = setup();
    client.received.mockResolvedValue(true);
    const result = await run(['--chain', 'base-sepolia', BURN]);
    expect(result.code).toBe(0);
    expect(result.out).toContain('The refund had already been received on base-sepolia');
    expect(client.receive).not.toHaveBeenCalled();
  });

  it('refuses a burn the treasury did not send', async () => {
    const { client, run } = setup();
    client.attest.mockResolvedValue({ message: burnBy(DEPLOYMENTS.receiver.id), attestation: '0x03' });
    client.received.mockResolvedValue(true);
    const result = await run(['--chain', 'base-sepolia', BURN]);
    expect(result.code).toBe(1);
    expect(result.out).toContain('is not a burn by the treasury');
    expect(client.receive).not.toHaveBeenCalled();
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
