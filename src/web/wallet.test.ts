import type { EIP1193Provider } from 'viem';
import { describe, expect, it } from 'vitest';
import { connect, isContract, useChain } from './wallet.ts';

const ACCOUNT = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';

function wallet(answers: Record<string, () => unknown>): {
  provider: EIP1193Provider;
  methods: string[];
  params: unknown[];
} {
  const methods: string[] = [];
  const params: unknown[] = [];
  const request = ({ method, params: sent }: { method: string; params?: unknown }): Promise<unknown> => {
    methods.push(method);
    params.push(sent);
    const answer = answers[method];
    if (!answer) return Promise.reject(new Error(`unexpected ${method}`));
    try {
      return Promise.resolve(answer());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
  return { provider: { request } as unknown as EIP1193Provider, methods, params };
}

const unknownChain = (): never => {
  throw Object.assign(new Error('Unrecognized chain ID.'), { code: 4902 });
};

describe('connect', () => {
  it('returns the first account the wallet gives', async () => {
    await expect(connect(wallet({ eth_requestAccounts: () => [ACCOUNT] }).provider)).resolves.toBe(ACCOUNT);
  });

  it('says so when the wallet gives none', async () => {
    await expect(connect(wallet({ eth_requestAccounts: () => [] }).provider)).rejects.toThrow(
      'The wallet gave no account.',
    );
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
  it.each([
    ['ethereum-sepolia', '0xaa36a7'],
    ['base-sepolia', '0x14a34'],
    ['arbitrum-sepolia', '0x66eee'],
    ['op-sepolia', '0xaa37dc'],
    ['avalanche-fuji', '0xa869'],
  ] as const)('switches the wallet to %s by its chain id', async (name, chainId) => {
    const { provider, methods, params } = wallet({ wallet_switchEthereumChain: () => null });
    await useChain(provider, name);
    expect(methods).toEqual(['wallet_switchEthereumChain']);
    expect(params).toEqual([[{ chainId }]]);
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
