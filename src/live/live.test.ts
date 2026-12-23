import { readFileSync } from 'node:fs';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import type { ChainName } from '../burn/chains.ts';
import { receiveOnEvm } from '../refund/evm.ts';
import { sendBurn } from '../burn/send.ts';
import { realLive } from './live.ts';

vi.mock('../burn/send.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../burn/send.ts')>()),
  sendBurn: vi.fn(() => Promise.resolve('0x01')),
}));
vi.mock('../refund/evm.ts', () => ({ receiveOnEvm: vi.fn(() => Promise.resolve('0x02')) }));

const env = {
  EVM_RPC_URL_BASE_SEPOLIA: 'http://base.invalid',
  EVM_RPC_URL_OP_SEPOLIA: 'http://op.invalid',
  STELLAR_SECRET_KEY: Keypair.random().secret(),
};
const live = realLive(env, () => readFileSync('data/deployments.json', 'utf8'), 'data/deployments.json');

describe('realLive', () => {
  it.each([
    ['base-sepolia', 'http://base.invalid'],
    ['op-sepolia', 'http://op.invalid'],
  ] as const)('burns from %s over its own RPC', async (chain, url) => {
    await live.sendBurn({ chain } as never);
    expect(vi.mocked(sendBurn).mock.lastCall?.[1]?.rpcUrl).toBe(url);
  });

  it.each([
    ['base-sepolia', 'http://base.invalid'],
    ['op-sepolia', 'http://op.invalid'],
  ] as const)('receives a refund on %s over its own RPC', async (chain: ChainName, url) => {
    await live.refundClient().receive(chain, { message: '0x', attestation: '0x' });
    expect(vi.mocked(receiveOnEvm).mock.lastCall?.[3]?.rpcUrl).toBe(url);
  });
});
