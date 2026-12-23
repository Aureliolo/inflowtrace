import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEPLOYMENTS } from '../live/fake.ts';
import { runDeployFactory } from './cli.ts';
import { stubRpc } from './rpc-urls.ts';

const env = {
  EVM_PRIVATE_KEY: `0x${'11'.repeat(32)}`,
  EVM_RPC_URL_ETHEREUM_SEPOLIA: 'http://eth.invalid',
  EVM_RPC_URL_BASE_SEPOLIA: 'http://base.invalid',
};
const artifact = JSON.stringify({
  abi: [
    {
      type: 'constructor',
      inputs: [
        { name: 'a', type: 'address' },
        { name: 'b', type: 'address' },
        { name: 'c', type: 'uint32' },
        { name: 'd', type: 'bytes32' },
        { name: 'e', type: 'uint256' },
        { name: 'f', type: 'uint256' },
      ],
      stateMutability: 'nonpayable',
    },
  ],
  bytecode: '0x6000',
});

function run(args: string[]) {
  const written: string[] = [];
  const io = {
    read: (path: string) => (path === 'artifact' ? artifact : JSON.stringify(DEPLOYMENTS)),
    write: (_path: string, text: string) => void written.push(text),
    env,
  };
  return { result: runDeployFactory(args, io, { deployments: 'deployments', artifact: 'artifact' }), written };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('inflowtrace deploy-factory', () => {
  it('deploys through the RPC of the network given by --network and records the matching field', async () => {
    const urls = stubRpc();
    const { result, written } = run(['--network', 'base-sepolia']);
    expect((await result).code).toBe(0);
    expect(new Set(urls.map((url) => new URL(url).hostname))).toEqual(new Set(['base.invalid']));
    expect(written[0]).toContain('baseDepositFactory');
  });

  it.each([
    ['arbitrum-sepolia', 'EVM_RPC_URL_ARBITRUM_SEPOLIA', 'arbitrumDepositFactory'],
    ['op-sepolia', 'EVM_RPC_URL_OP_SEPOLIA', 'opDepositFactory'],
    ['avalanche-fuji', 'EVM_RPC_URL_AVALANCHE_FUJI', 'avalancheDepositFactory'],
  ])('deploys on %s through %s and records %s', async (network, setting, field) => {
    const urls = stubRpc();
    const written: string[] = [];
    const io = {
      read: (path: string) => (path === 'artifact' ? artifact : JSON.stringify(DEPLOYMENTS)),
      write: (_path: string, text: string) => void written.push(text),
      env: { ...env, [setting]: 'http://chain.invalid' },
    };
    expect(
      (await runDeployFactory(['--network', network], io, { deployments: 'deployments', artifact: 'artifact' })).code,
    ).toBe(0);
    expect(new Set(urls.map((url) => new URL(url).hostname))).toEqual(new Set(['chain.invalid']));
    expect(written[0]).toContain(field);
  });

  it('defaults to Ethereum Sepolia', async () => {
    const urls = stubRpc();
    const { result, written } = run([]);
    expect((await result).code).toBe(0);
    expect(new Set(urls.map((url) => new URL(url).hostname))).toEqual(new Set(['eth.invalid']));
    expect(written[0]).not.toContain('baseDepositFactory');
  });

  it('refuses an unknown network', async () => {
    expect((await run(['--network', 'solana']).result).code).toBe(2);
  });
});
