import { Address, xdr } from '@stellar/stellar-sdk';
import { readPersistent } from './entries.ts';
import type { RpcFetch } from './rpc.ts';

export async function readBalance(fetchFn: RpcFetch, rpcUrl: string, asset: string, holder: string): Promise<bigint> {
  const [value] = await readPersistent(fetchFn, rpcUrl, asset, [
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), new Address(holder).toScVal()]),
  ]);
  return value === undefined ? 0n : (value as { amount: bigint }).amount;
}
