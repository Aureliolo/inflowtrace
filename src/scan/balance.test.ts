import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { readBalance } from './balance.ts';
import type { RpcFetch } from './rpc.ts';

const asset = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP';
const holder = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';

function entry(amount: bigint): string {
  const val = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('amount'), val: nativeToScVal(amount, { type: 'i128' }) }),
  ]);
  const data = new xdr.ContractDataEntry({
    ext: xdr.ExtensionPoint.v0(),
    contract: new Address(asset).toScAddress(),
    key: xdr.ScVal.scvVoid(),
    durability: xdr.ContractDataDurability.persistent,
    val,
  });
  return xdr.LedgerEntryData.contractData(data).toXdr('base64');
}

const answer =
  (entries: { xdr: string }[] | null): RpcFetch =>
  () =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: { entries } }) });

describe('the asset balance read', () => {
  it('reads the holder balance from its ledger entry', async () => {
    expect(await readBalance(answer([{ xdr: entry(49_999_200n) }]), 'https://rpc.test', asset, holder)).toBe(
      49_999_200n,
    );
  });

  it('asks for the balance entry of that holder in that asset', async () => {
    let body = '';
    await readBalance((url, init) => ((body = init.body), answer(null)(url, init)), 'https://rpc.test', asset, holder);
    expect(body).toContain('getLedgerEntries');
  });

  it('reads zero when the holder has no entry', async () => {
    expect(await readBalance(answer(null), 'https://rpc.test', asset, holder)).toBe(0n);
    expect(await readBalance(answer([]), 'https://rpc.test', asset, holder)).toBe(0n);
  });
});
