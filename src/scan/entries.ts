import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import { rpcCall, type RpcFetch } from './rpc.ts';

// getLedgerEntries takes at most 200 keys a call.
const KEYS = 200;

export async function readPersistent(
  fetchFn: RpcFetch,
  rpcUrl: string,
  contract: string,
  keys: readonly xdr.ScVal[],
): Promise<unknown[]> {
  const wanted = keys.map((key) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(contract).toScAddress(),
        key,
        durability: xdr.ContractDataDurability.persistent,
      }),
    ).toXdr('base64'),
  );
  const found = new Map<string, unknown>();
  for (let at = 0; at < wanted.length; at += KEYS) {
    const chunk = wanted.slice(at, at + KEYS);
    const answer = (await rpcCall(fetchFn, rpcUrl, 'getLedgerEntries', { keys: chunk })) as
      { entries?: { key: string; xdr: string }[] | null; latestLedger?: number } | null | undefined;
    const entries = answer?.entries ?? [];
    if (!Array.isArray(entries) || (answer?.entries === undefined && answer?.latestLedger === undefined))
      throw new Error('The RPC answered getLedgerEntries with something that is not a list of entries.');
    for (const entry of entries) {
      const data = xdr.LedgerEntryData.fromXdr(entry.xdr, 'base64');
      if (data.type !== 'contractData') throw new Error('The RPC returned something other than a contract data entry.');
      found.set((chunk.length === 1 ? chunk[0] : undefined) ?? entry.key, scValToNative(data.contractData.val));
    }
  }
  return wanted.map((key) => found.get(key));
}
