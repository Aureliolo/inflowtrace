import { describe, expect, it, vi } from 'vitest';
import { deskItems, type DeskItem } from '../demo/demo.ts';
import { alice, bob, deposit, treasury } from '../recovery/fixtures.ts';
import type { Settled } from '../recovery/types.ts';
import type { FetchFn } from '../relayer/attestation.ts';
import { addSourceLinks, cachedLookup, irisLookup, type IrisLookup } from './iris.ts';

const burn = `0x${'12'.repeat(32)}`;
const mint = `0x${'34'.repeat(32)}`;
const answer = (body: unknown, ok = true): FetchFn => vi.fn(() => Promise.resolve({ ok, status: ok ? 200 : 404, json: () => Promise.resolve(body) }));

function items(settled?: Settled): DeskItem[] {
  const chain = { network: 'testnet' as const, ledger: 1, eventId: '1-0', cctp: { sourceDomain: 0, nonce: '0xabc', sender: 's' }, ...(settled && { settled }) };
  return deskItems({ deposits: [deposit({ sourceChain: 0, chain })], records: [], customers: [alice, bob], treasury });
}
const labels = (list: DeskItem[]): string[] => (list[0]?.links ?? []).map((l) => l.label);

describe('addSourceLinks for a booked Stellar payment', () => {
  it('asks Iris for no source burn, since a Stellar payment has none', async () => {
    const chain = { network: 'testnet' as const, ledger: 1, eventId: '1-0', cctp: { sourceDomain: 27, nonce: '0xabc', sender: 's' } };
    const list = deskItems({ deposits: [deposit({ sourceChain: 'stellar', chain })], records: [], customers: [alice, bob], treasury });
    const lookup = vi.fn<IrisLookup>(() => Promise.resolve(undefined));
    expect(await addSourceLinks(list, lookup)).toEqual(list);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('irisLookup', () => {
  it('asks Iris for a nonce on the source domain and reads the source burn', async () => {
    const fetchFn = answer({ sourceTxHash: burn, messages: [{ eventNonce: '1', decodedMessage: { destinationDomain: 27 } }] });
    expect(await irisLookup(fetchFn, 'https://iris.test')(0, { nonce: '0xabc' })).toEqual({ sourceTxHash: burn, destinationDomain: 27 });
    expect(fetchFn).toHaveBeenCalledWith('https://iris.test/v2/messages/0?nonce=0xabc');
  });

  it('asks Iris for a transaction hash and reads the mint', async () => {
    const fetchFn = answer({ messages: [{ destinationMintTxHash: mint, decodedMessage: { destinationDomain: 0 } }] });
    expect(await irisLookup(fetchFn, 'https://iris.test')(27, { transactionHash: 'ab' })).toEqual({ destinationMintTxHash: mint, destinationDomain: 0 });
    expect(fetchFn).toHaveBeenCalledWith('https://iris.test/v2/messages/27?transactionHash=ab');
  });

  it('reads nothing found, an error answer and a network failure as not found', async () => {
    expect(await irisLookup(answer({ messages: [{ destinationMintTxHash: '0x' }] }))(0, { nonce: 'n' })).toBeUndefined();
    expect(await irisLookup(answer({}, false))(0, { nonce: 'n' })).toBeUndefined();
    expect(await irisLookup(() => Promise.reject(new Error('offline')))(0, { nonce: 'n' })).toBeUndefined();
  });
});

describe('cachedLookup', () => {
  const memory = (): Pick<Storage, 'getItem' | 'setItem'> => {
    const map = new Map<string, string>();
    return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
  };

  it('asks once for a burn it found and again for one it did not', async () => {
    const inner = vi.fn<IrisLookup>().mockResolvedValueOnce(undefined).mockResolvedValue({ sourceTxHash: burn });
    const lookup = cachedLookup(inner, memory());
    expect(await lookup(0, { nonce: 'n' })).toBeUndefined();
    expect(await lookup(0, { nonce: 'n' })).toEqual({ sourceTxHash: burn });
    expect(await lookup(0, { nonce: 'n' })).toEqual({ sourceTxHash: burn });
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('keeps a refund only once its mint is known', async () => {
    const inner = vi.fn<IrisLookup>().mockResolvedValueOnce({ sourceTxHash: burn }).mockResolvedValue({ destinationMintTxHash: mint });
    const lookup = cachedLookup(inner, memory());
    await lookup(27, { transactionHash: 't' });
    await lookup(27, { transactionHash: 't' });
    await lookup(27, { transactionHash: 't' });
    expect(inner).toHaveBeenCalledTimes(2);
  });
});

describe('addSourceLinks', () => {
  it('links the source burn on its explorer ahead of the receive', async () => {
    const [item] = await addSourceLinks(items(), () => Promise.resolve({ sourceTxHash: burn }));
    expect(item?.links[0]).toEqual({ label: 'Sent from Ethereum Sepolia', value: burn, url: `https://sepolia.etherscan.io/tx/${burn}` });
  });

  it('says the source burn is not found yet when Iris has nothing', async () => {
    const list = await addSourceLinks(items(), () => Promise.resolve(undefined));
    expect(list[0]?.links[0]).toEqual({ label: 'Sending transaction', value: 'not found yet' });
  });

  it('links the refund receive on the source chain, or says it is not found yet', async () => {
    const settled: Settled = { kind: 'refund', txHash: 'cd'.repeat(32) };
    const found = await addSourceLinks(items(settled), (domain) => Promise.resolve(domain === 27 ? { destinationMintTxHash: mint, destinationDomain: 0 } : { sourceTxHash: burn }));
    expect(found[0]?.links.at(-1)).toEqual({ label: 'Refund receive on Ethereum Sepolia', value: mint, url: `https://sepolia.etherscan.io/tx/${mint}` });
    const missing = await addSourceLinks(items(settled), (domain) => Promise.resolve(domain === 27 ? undefined : { sourceTxHash: burn }));
    expect(missing[0]?.links.at(-1)).toEqual({ label: 'Refund receive', value: 'not found yet' });
  });

  it('asks nothing for a refund-free arrival beyond its burn and leaves hand-written deposits alone', async () => {
    const lookup = vi.fn<IrisLookup>(() => Promise.resolve(undefined));
    await addSourceLinks(items(), lookup);
    expect(lookup).toHaveBeenCalledTimes(1);
    const plain = deskItems({ deposits: [deposit()], records: [], customers: [alice, bob], treasury });
    expect(labels(await addSourceLinks(plain, lookup))).toEqual([]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});
