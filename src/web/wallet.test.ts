import type { EIP1193Provider } from 'viem';
import { describe, expect, it } from 'vitest';
import { connect, isContract, useChain } from './wallet.ts';

const ACCOUNT = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';

function wallet(answers: Record<string, () => unknown>): { provider: EIP1193Provider; methods: string[] } {
  const methods: string[] = [];
  const request = ({ method }: { method: string }): Promise<unknown> => {
    methods.push(method);
    const answer = answers[method];
    if (!answer) return Promise.reject(new Error(`unexpected ${method}`));
    try {
      return Promise.resolve(answer());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
  return { provider: { request } as unknown as EIP1193Provider, methods };
}

const unknownChain = (): never => {
  throw Object.assign(new Error('Unrecognized chain ID.'), { code: 4902 });
};

describe('connect', () => {
  it('returns the first account the wallet gives', async () => {
    await expect(connect(wallet({ eth_requestAccounts: () => [ACCOUNT] }).provider)).resolves.toBe(ACCOUNT);
  });

  it('says so when the wallet gives none', async () => {
    await expect(connect(wallet({ eth_requestAccounts: () => [] }).provider)).rejects.toThrow('The wallet gave no account.');
  });
});

describe('isContract', () => {
  it('is true for an account with code', async () => {
    await expect(isContract(wallet({ eth_getCode: () => '0x6080604052' }).provider, ACCOUNT)).resolves.toBe(true);
  });

  it('is false for a plain account', async () => {
    await expect(isContract(wallet({ eth_getCode: () => '0x' }).provider, ACCOUNT)).resolves.toBe(false);
  });
});

describe('useChain', () => {
  it('switches the wallet to the chain', async () => {
    const { provider, methods } = wallet({ wallet_switchEthereumChain: () => null });
    await useChain(provider, 'base-sepolia');
    expect(methods).toEqual(['wallet_switchEthereumChain']);
  });

  it.each(['arbitrum-sepolia', 'op-sepolia', 'avalanche-fuji'] as const)('switches the wallet to %s', async (name) => {
    const { provider, methods } = wallet({ wallet_switchEthereumChain: () => null });
    await useChain(provider, name);
    expect(methods).toEqual(['wallet_switchEthereumChain']);
  });

  it('adds a chain the wallet does not know, then switches to it', async () => {
    let known = false;
    const { provider, methods } = wallet({
      wallet_switchEthereumChain: () => (known ? null : unknownChain()),
      wallet_addEthereumChain: () => {
        known = true;
        return null;
      },
    });
    await useChain(provider, 'ethereum-sepolia');
    expect(methods).toEqual(['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_switchEthereumChain']);
  });

  it('passes on any other refusal, so the burn is never sent on the wrong chain', async () => {
    const { provider } = wallet({
      wallet_switchEthereumChain: () => {
        throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      },
    });
    await expect(useChain(provider, 'base-sepolia')).rejects.toThrow('User rejected');
  });
});
