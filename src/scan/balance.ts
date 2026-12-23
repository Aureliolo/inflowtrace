import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import { rpcCall, type RpcFetch } from './rpc.ts';

async function readPersistent(fetchFn: RpcFetch, rpcUrl: string, contract: string, key: xdr.ScVal): Promise<unknown> {
  const ledgerKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
  const { entries } = (await rpcCall(fetchFn, rpcUrl, 'getLedgerEntries', { keys: [ledgerKey.toXdr('base64')] })) as {
    entries: { xdr: string }[] | null;
  };
  const [entry] = entries ?? [];
  if (!entry) return undefined;
  const data = xdr.LedgerEntryData.fromXdr(entry.xdr, 'base64');
  if (data.type !== 'contractData') throw new Error('The RPC returned something other than a contract data entry.');
  return scValToNative(data.contractData.val);
}

export async function readBalance(fetchFn: RpcFetch, rpcUrl: string, asset: string, holder: string): Promise<bigint> {
  const value = await readPersistent(
    fetchFn,
    rpcUrl,
    asset,
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), new Address(holder).toScVal()]),
  );
  return value === undefined ? 0n : (value as { amount: bigint }).amount;
}
