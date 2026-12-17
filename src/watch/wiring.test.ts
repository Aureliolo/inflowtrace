import { describe, expect, it } from 'vitest';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { watchRpcName } from './wiring.ts';

describe('watchRpcName', () => {
  it('gives each chain its own setting, never the shared EVM_RPC_URL', () => {
    const names = (Object.keys(CHAINS) as ChainName[]).map(watchRpcName);
    expect(names).toEqual(['EVM_RPC_URL_ETHEREUM_SEPOLIA', 'EVM_RPC_URL_BASE_SEPOLIA']);
  });
});
