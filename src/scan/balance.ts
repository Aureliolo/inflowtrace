import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import { rpcCall, type RpcFetch } from './rpc.ts';

export async function readBalance(fetchFn: RpcFetch, rpcUrl: string, asset: string, holder: string): Promise<bigint> {
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(asset).toScAddress(), key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), new Address(holder).toScVal()]), durability: xdr.ContractDataDurability.persistent }));
  const { entries } = (await rpcCall(fetchFn, rpcUrl, 'getLedgerEntries', { keys: [key.toXdr('base64')] })) as { entries: { xdr: string }[] | null };
  const [entry] = entries ?? [];
  if (!entry) return 0n;
  const data = xdr.LedgerEntryData.fromXdr(entry.xdr, 'base64');
  if (data.type !== 'contractData') throw new Error('The RPC returned something other than a balance entry.');
  return (scValToNative(data.contractData.val) as { amount: bigint }).amount;
}
