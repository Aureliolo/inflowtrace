import { describe, expect, it } from 'vitest';
import { stubRpc } from '../deposit/rpc-urls.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { DEPLOYMENTS } from '../live/fake.ts';
import { stellarAccess, watchRpc, watchRpcName, watchWiring } from './wiring.ts';

const KEY = `0x${'11'.repeat(32)}`;
const factory = {
  address: `0x${'ab'.repeat(20)}`,
  initCodeHash: `0x${'cd'.repeat(32)}`,
  deployTx: `0x${'ef'.repeat(32)}`,
} as const;
const wiringOf = (record: typeof DEPLOYMENTS) =>
  watchWiring(
    { EVM_PRIVATE_KEY: KEY },
    () => record,
    () => {
      throw new Error('no stellar');
    },
  );

describe('watchRpcName', () => {
  it('gives each chain its own setting, never the shared EVM_RPC_URL', () => {
    const names = (Object.keys(CHAINS) as ChainName[]).map(watchRpcName);
    expect(names).toEqual([
      'EVM_RPC_URL_ETHEREUM_SEPOLIA',
      'EVM_RPC_URL_BASE_SEPOLIA',
      'EVM_RPC_URL_ARBITRUM_SEPOLIA',
      'EVM_RPC_URL_OP_SEPOLIA',
      'EVM_RPC_URL_AVALANCHE_FUJI',
    ]);
  });
});

describe('watchRpc', () => {
  it('uses the setting when given and the chain public RPC otherwise', () => {
    for (const chain of Object.keys(CHAINS) as ChainName[]) {
      expect(watchRpc({}, chain)).toBe(CHAINS[chain].rpc);
      expect(watchRpc({ [watchRpcName(chain)]: 'http://own.invalid' }, chain)).toBe('http://own.invalid');
    }
  });
});

describe('depositSweeps', () => {
  it('sends each network its sweeps through the RPC of its own setting', async () => {
    const urls = stubRpc();
    const env = {
      EVM_PRIVATE_KEY: KEY,
      EVM_RPC_URL_ETHEREUM_SEPOLIA: 'http://eth.invalid',
      EVM_RPC_URL_BASE_SEPOLIA: 'http://base.invalid',
    };
    const wiring = watchWiring(
      env,
      () => ({ ...DEPLOYMENTS, depositFactory: factory, baseDepositFactory: factory }),
      () => {
        throw new Error('no stellar');
      },
    );
    await wiring.depositSweeps('base-sepolia')?.enoughGas?.();
    await wiring.depositSweeps('ethereum-sepolia')?.enoughGas?.();
    expect(urls.map((url) => new URL(url).hostname)).toEqual(['base.invalid', 'eth.invalid']);
  });

  it('has sweeps only for the networks that have a recorded factory, for the issued ids', () => {
    const wiring = wiringOf({ ...DEPLOYMENTS, baseDepositFactory: factory, customerIds: ['7', '43'] });
    expect(wiring.depositSweeps('ethereum-sepolia')).toBeUndefined();
    const base = wiring.depositSweeps('base-sepolia');
    expect(base?.chain).toBe('base-sepolia');
    expect(base?.customerIds).toEqual([7n, 43n]);
    expect(wiringOf({ ...DEPLOYMENTS, depositFactory: factory }).depositSweeps('ethereum-sepolia')?.chain).toBe(
      'ethereum-sepolia',
    );
  });
});

describe('stellarAccess', () => {
  it('names the variable when the key is not a Stellar secret key', () => {
    expect(stellarAccess({}, () => 'GNOTASECRET')).toThrow('STELLAR_SECRET_KEY is not a Stellar secret key (S...).');
  });
});
