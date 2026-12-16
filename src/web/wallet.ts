import { createWalletClient, custom, type Address, type EIP1193Provider } from 'viem';
import { CHAINS, type ChainName } from '../burn/chains.ts';

const UNKNOWN_CHAIN = 4902;

/** Asks the wallet for its account. The wallet shows its own prompt. */
export async function connect(provider: EIP1193Provider): Promise<Address> {
  const [account] = await createWalletClient({ transport: custom(provider) }).requestAddresses();
  if (!account) throw new Error('The wallet gave no account.');
  return account;
}

/** True when the account has contract code, so a refund burned back to it lands at a contract. */
export async function isContract(provider: EIP1193Provider, account: Address): Promise<boolean> {
  const code = await provider.request({ method: 'eth_getCode', params: [account, 'latest'] });
  return typeof code === 'string' && code !== '0x';
}

/** Moves the wallet to the chain, adding it first when the wallet does not know it. */
export async function useChain(provider: EIP1193Provider, name: ChainName): Promise<void> {
  const { viemChain } = CHAINS[name];
  const wallet = createWalletClient({ transport: custom(provider) });
  try {
    await wallet.switchChain({ id: viemChain.id });
  } catch (error) {
    if ((error as { code?: unknown }).code !== UNKNOWN_CHAIN) throw error;
    await wallet.addChain({ chain: viemChain });
    await wallet.switchChain({ id: viemChain.id });
  }
}
