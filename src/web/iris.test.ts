import { describe, expect, it, vi } from 'vitest';
import { deskItems, type DeskItem } from '../desk/items.ts';
import { alice, bob, deposit, treasury } from '../recovery/fixtures.ts';
import type { Settled } from '../recovery/types.ts';
import type { FetchFn } from '../relayer/attestation.ts';
import {
  IrisUnavailable,
  addSourceLinks,
  arrivedVia,
  cachedLookup,
  circleFetch,
  circleLine,
  irisLookup,
  pacedFetch,
  type IrisLookup,
} from './iris.ts';
import { fakeStorage } from './testing.ts';

const burn = `0x${'12'.repeat(32)}`;
const mint = `0x${'34'.repeat(32)}`;
const answer = (body: unknown, ok = true): FetchFn =>
  vi.fn(() => Promise.resolve({ ok, status: ok ? 200 : 404, json: () => Promise.resolve(body) }));

function items(settled?: Settled): DeskItem[] {
  const chain = {
    network: 'testnet' as const,
    ledger: 1,
    eventId: '1-0',
    cctp: { sourceDomain: 0, nonce: '0xabc', sender: 's' },
    ...(settled && { settled }),
  };
  return deskItems({ deposits: [deposit({ sourceChain: 0, chain })], records: [], customers: [alice, bob], treasury });
}
const labels = (list: DeskItem[]): string[] => (list[0]?.links ?? []).map((l) => l.label);

describe('addSourceLinks for a booked Stellar payment', () => {
  it('asks Iris for no source burn, since a Stellar payment has none', async () => {
    const chain = {
      network: 'testnet' as const,
      ledger: 1,
      eventId: '1-0',
      cctp: { sourceDomain: 27, nonce: '0xabc', sender: 's' },
    };
    const list = deskItems({
      deposits: [deposit({ sourceChain: 'stellar', chain })],
      records: [],
      customers: [alice, bob],
      treasury,
    });
    const lookup = vi.fn<IrisLookup>(() => Promise.resolve(undefined));
    expect(await addSourceLinks(list, lookup)).toEqual(list);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('irisLookup', () => {
  it('asks Iris for a nonce on the source domain and reads the source burn', async () => {
    const fetchFn = answer({
      sourceTxHash: burn,
      messages: [{ eventNonce: '1', decodedMessage: { destinationDomain: 27 } }],
    });
    expect(await irisLookup(fetchFn, 'https://iris.test')(0, { nonce: '0xabc' })).toEqual({
      sourceTxHash: burn,
      destinationDomain: 27,
    });
    expect(fetchFn).toHaveBeenCalledWith('https://iris.test/v2/messages/0?nonce=0xabc');
  });

  it('asks Iris for a transaction hash and reads the mint', async () => {
    const fetchFn = answer({ messages: [{ destinationMintTxHash: mint, decodedMessage: { destinationDomain: 0 } }] });
    expect(await irisLookup(fetchFn, 'https://iris.test')(27, { transactionHash: 'ab' })).toEqual({
      destinationMintTxHash: mint,
      destinationDomain: 0,
    });
    expect(fetchFn).toHaveBeenCalledWith('https://iris.test/v2/messages/27?transactionHash=ab');
  });

  it('reads the message key of a burn that is not minted yet', async () => {
    const body = { messages: [{ eventNonce: '0xabc', decodedMessage: { destinationDomain: 27 } }] };
    expect(await irisLookup(answer(body))(0, { transactionHash: 'ab' })).toEqual({
      nonce: '0xabc',
      destinationDomain: 27,
    });
    expect(await irisLookup(answer(body))(0, { nonce: '0xabc' })).toBeUndefined();
  });

  it('reads an empty answer and a 404 as not found', async () => {
    expect(
      await irisLookup(answer({ messages: [{ destinationMintTxHash: '0x' }] }))(0, { nonce: 'n' }),
    ).toBeUndefined();
    expect(await irisLookup(answer({}, false))(0, { nonce: 'n' })).toBeUndefined();
  });

  it('throws for a refusal and a network failure, which say nothing about the burn', async () => {
    const refused: FetchFn = () => Promise.resolve({ ok: false, status: 429, json: () => Promise.resolve({}) });
    await expect(irisLookup(refused)(0, { nonce: 'n' })).rejects.toBeInstanceOf(IrisUnavailable);
    await expect(irisLookup(() => Promise.reject(new Error('offline')))(0, { nonce: 'n' })).rejects.toBeInstanceOf(
      IrisUnavailable,
    );
  });
});

describe('pacedFetch', () => {
  const reply = (status: number): ReturnType<FetchFn> =>
    Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve({}) });

  it('never has more than its limit of requests open', async () => {
    let open = 0;
    let peak = 0;
    const slow: FetchFn = async () => {
      open += 1;
      peak = Math.max(peak, open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      return reply(200);
    };
    const paced = pacedFetch(slow, { limit: 2, waits: [] });
    await Promise.all(Array.from({ length: 10 }, () => paced('u')));
    expect(peak).toBe(2);
  });

  it('tries again after a 429 and after a refusal the browser reports as a thrown fetch', async () => {
    const fetchFn = vi
      .fn<FetchFn>()
      .mockResolvedValueOnce(await reply(429))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(await reply(200));
    expect((await pacedFetch(fetchFn, { waits: [1, 1] })('u')).status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('gives up after its waits and hands back the last answer or failure', async () => {
    const limited = vi.fn<FetchFn>(() => reply(429));
    expect((await pacedFetch(limited, { waits: [1] })('u')).status).toBe(429);
    expect(limited).toHaveBeenCalledTimes(2);
    await expect(
      pacedFetch(vi.fn<FetchFn>().mockRejectedValue(new TypeError('Failed to fetch')), { waits: [1] })('u'),
    ).rejects.toThrow('Failed to fetch');
  });
});

describe('cachedLookup', () => {
  const memory = (): Pick<Storage, 'getItem' | 'setItem'> => fakeStorage();

  it('asks once for a burn it found and again for one it did not', async () => {
    const inner = vi.fn<IrisLookup>().mockResolvedValueOnce(undefined).mockResolvedValue({ sourceTxHash: burn });
    const lookup = cachedLookup(inner, memory());
    expect(await lookup(0, { nonce: 'n' })).toBeUndefined();
    expect(await lookup(0, { nonce: 'n' })).toEqual({ sourceTxHash: burn });
    expect(await lookup(0, { nonce: 'n' })).toEqual({ sourceTxHash: burn });
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('shares one request between identical lookups at once and caches nothing for a failure', async () => {
    const inner = vi
      .fn<IrisLookup>()
      .mockRejectedValueOnce(new IrisUnavailable('429'))
      .mockResolvedValue({ sourceTxHash: burn });
    const lookup = cachedLookup(inner, memory());
    const [a, b] = await Promise.allSettled([lookup(0, { nonce: 'n' }), lookup(0, { nonce: 'n' })]);
    expect([a.status, b.status]).toEqual(['rejected', 'rejected']);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(await lookup(0, { nonce: 'n' })).toEqual({ sourceTxHash: burn });
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('gives the answer when the browser store is full', async () => {
    const lookup = cachedLookup(() => Promise.resolve({ sourceTxHash: burn }), {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(await lookup(0, { nonce: 'n' })).toEqual({ sourceTxHash: burn });
  });

  it('keeps a refund only once its mint is known', async () => {
    const inner = vi
      .fn<IrisLookup>()
      .mockResolvedValueOnce({ sourceTxHash: burn })
      .mockResolvedValue({ destinationMintTxHash: mint });
    const lookup = cachedLookup(inner, memory());
    await lookup(27, { transactionHash: 't' });
    await lookup(27, { transactionHash: 't' });
    await lookup(27, { transactionHash: 't' });
    expect(inner).toHaveBeenCalledTimes(2);
  });
});

describe('arrivedVia', () => {
  const linked = async (): Promise<DeskItem[]> =>
    addSourceLinks(items(), () => Promise.resolve({ sourceTxHash: burn }));

  it('says arrived for a burn the desk already links, without asking Iris', async () => {
    const lookup = vi.fn<IrisLookup>();
    expect(await arrivedVia(await linked(), lookup)(0, burn.toUpperCase().replace('0X', '0x'))).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('knows a landed burn by its message key while Iris does not answer', async () => {
    const lookup = vi
      .fn<IrisLookup>()
      .mockResolvedValueOnce({ nonce: '0xABC' })
      .mockRejectedValue(new IrisUnavailable('429'));
    expect(await arrivedVia([], lookup)(0, burn)).toBe(false);
    expect(await arrivedVia(items(), lookup)(0, burn)).toBe(true);
  });

  it('asks Iris for any other burn, and says unknown when Iris does not answer', async () => {
    const minted: IrisLookup = () => Promise.resolve({ destinationMintTxHash: mint });
    expect(await arrivedVia([], minted)(0, burn)).toBe(false);
    const landed = items().map((item) => ({ ...item, deposit: { ...item.deposit, txHash: mint.slice(2) } }));
    expect(await arrivedVia(landed, minted)(0, burn)).toBe(true);
    expect(await arrivedVia([], () => Promise.resolve(undefined))(0, burn)).toBe(false);
    expect(await arrivedVia([], () => Promise.reject(new IrisUnavailable('429')))(0, burn)).toBeUndefined();
  });
});

describe('addSourceLinks', () => {
  it('links the source burn on its explorer ahead of the receive', async () => {
    const [item] = await addSourceLinks(items(), () => Promise.resolve({ sourceTxHash: burn }));
    expect(item?.links[0]).toEqual({
      label: 'Sent from Ethereum Sepolia',
      value: burn,
      url: `https://sepolia.etherscan.io/tx/${burn}`,
    });
  });

  it('says the source burn is not found yet when Iris has nothing', async () => {
    const list = await addSourceLinks(items(), () => Promise.resolve(undefined));
    expect(list[0]?.links[0]).toEqual({ label: 'Sending transaction', value: 'not found yet' });
  });

  it('links the refund receive on the source chain, or says it is not found yet', async () => {
    const settled: Settled = { kind: 'refund', txHash: 'cd'.repeat(32) };
    const found = await addSourceLinks(items(settled), (domain) =>
      Promise.resolve(domain === 27 ? { destinationMintTxHash: mint, destinationDomain: 0 } : { sourceTxHash: burn }),
    );
    expect(found[0]?.links.at(-1)).toEqual({
      label: 'Refund receive on Ethereum Sepolia',
      value: mint,
      url: `https://sepolia.etherscan.io/tx/${mint}`,
    });
    const missing = await addSourceLinks(items(settled), (domain) =>
      Promise.resolve(domain === 27 ? undefined : { sourceTxHash: burn }),
    );
    expect(missing[0]?.links.at(-1)).toEqual({ label: 'Refund receive', value: 'not found yet' });
  });

  it('leaves a link out when Iris does not answer, instead of saying not found', async () => {
    const down = (): Promise<never> => Promise.reject(new IrisUnavailable('429'));
    expect(labels(await addSourceLinks(items(), down))).toEqual(labels(items()));
    const settled: Settled = { kind: 'refund', txHash: 'cd'.repeat(32) };
    expect(labels(await addSourceLinks(items(settled), down))).toEqual(labels(items(settled)));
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

describe('circleFetch', () => {
  const ok = { status: 404, ok: false, json: () => Promise.resolve({}) };
  const limited = { status: 429, ok: false, json: () => Promise.resolve({}) };
  const askAll = async (fetch: FetchFn): Promise<number> => {
    const lookup = irisLookup(fetch);
    const asked = await Promise.allSettled(Array.from({ length: 34 }, (_, i) => lookup(0, { nonce: String(i) })));
    return asked.filter((answer) => answer.status === 'rejected').length;
  };

  it('gives up on a Circle that hangs after one timeout for all the reads', async () => {
    const hung = vi.fn<FetchFn>().mockRejectedValue(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    const circle = circleFetch(hung, [0, 0]);
    expect(await askAll(circle.fetch)).toBe(34);
    expect(hung).toHaveBeenCalledTimes(3);
    expect(circle.silent()).toBe(true);
  });

  it('asks a few times against a 429, not once for every read', async () => {
    const busy = vi.fn<FetchFn>().mockResolvedValue(limited);
    const circle = circleFetch(busy, [0, 0]);
    expect(await askAll(circle.fetch)).toBe(34);
    expect(busy.mock.calls.length).toBeLessThan(12);
    expect(circle.silent()).toBe(true);
  });

  const timedOut = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });

  it('loses only the read that is slow, not the ones queued behind it', async () => {
    let slow = 0;
    const fetchFn = vi.fn<FetchFn>().mockImplementation((url) => {
      if (url.endsWith('=5') && slow === 0) {
        slow += 1;
        return Promise.reject(timedOut());
      }
      return Promise.resolve(ok);
    });
    const circle = circleFetch(fetchFn, [0, 0]);
    expect(await askAll(circle.fetch)).toBe(0);
    expect(circle.silent()).toBe(false);
  });

  it('retries a read that times out once and then loses that one alone', async () => {
    const fetchFn = vi
      .fn<FetchFn>()
      .mockImplementation((url) => (url.endsWith('=5') ? Promise.reject(timedOut()) : Promise.resolve(ok)));
    const circle = circleFetch(fetchFn, [0, 0]);
    expect(await askAll(circle.fetch)).toBe(1);
    expect(fetchFn).toHaveBeenCalledTimes(35);
    expect(circle.silent()).toBe(false);
  });

  it('keeps one limit of requests for two circles that share a queue', async () => {
    let open = 0;
    let peak = 0;
    const fetchFn: FetchFn = async () => {
      open += 1;
      peak = Math.max(peak, open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      return ok;
    };
    const line = circleLine();
    const desk = circleFetch(fetchFn, [], line);
    const test = circleFetch(fetchFn, [], line);
    await Promise.all([askAll(desk.fetch), askAll(test.fetch)]);
    expect(peak).toBe(3);
  });

  it('gives up for both circles on a shared line after one timeout, and only on the one that lost a read', async () => {
    const hung = vi.fn<FetchFn>().mockRejectedValue(timedOut());
    const line = circleLine();
    const desk = circleFetch(hung, [0, 0], line);
    const test = circleFetch(hung, [0, 0], line);
    const idle = circleFetch(hung, [0, 0], line);
    await Promise.all([askAll(desk.fetch), askAll(test.fetch)]);
    expect(hung).toHaveBeenCalledTimes(3);
    expect([desk.silent(), test.silent(), idle.silent()]).toEqual([true, true, false]);
  });

  it('asks again once renewed and is not silent when Circle answers', async () => {
    const fetchFn = vi.fn<FetchFn>().mockRejectedValue(new TypeError('Failed to fetch'));
    const circle = circleFetch(fetchFn, [0, 0]);
    await askAll(circle.fetch);
    fetchFn.mockResolvedValue(ok);
    circle.renew();
    expect(await askAll(circle.fetch)).toBe(0);
    expect(circle.silent()).toBe(false);
  });
});
