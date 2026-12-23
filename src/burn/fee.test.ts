import { describe, expect, it } from 'vitest';
import type { FetchResponse } from '../relayer/attestation.ts';
import { fetchFastFeeBps, grossUp } from './fee.ts';

const reply = (status: number, body: unknown): FetchResponse => ({
  status,
  ok: status < 400,
  json: () => Promise.resolve(body),
});
const feesOf = (body: unknown, status = 200) => {
  const urls: string[] = [];
  return {
    urls,
    fetchFn: (url: string) => {
      urls.push(url);
      return Promise.resolve(reply(status, body));
    },
  };
};

describe('grossUp', () => {
  it('grosses 1 USDC up at 1.3 basis points so 1 USDC is minted even at the fee limit', () => {
    expect(grossUp(1_000_000n, 1.3)).toEqual({ amount: 1_000_156n, maxFee: 156n });
  });

  it('adds nothing when Circle charges nothing', () => {
    expect(grossUp(1_000_000n, 0)).toEqual({ amount: 1_000_000n, maxFee: 0n });
  });

  it.each([
    [1_000_000n, 1],
    [1_000_000n, 1.3],
    [7_654_321n, 1.3],
    [1_000_001n, 10],
    [123n, 2.5],
  ])(
    'is the smallest amount that leaves %s even when a fee of %s basis points is charged at the full limit',
    (want, bps) => {
      const { amount, maxFee } = grossUp(want, bps);
      const ppm = BigInt(Math.round(bps * 100));
      const quote = (gross: bigint) => (gross * ppm) / 1_000_000n;
      const limit = (gross: bigint) => {
        const buffered = (quote(gross) * 12n + 9n) / 10n;
        const ceiling = (gross * 1000n) / 1_000_000n;
        return buffered < ceiling ? buffered : ceiling;
      };
      expect(maxFee).toBe(limit(amount));
      expect(amount - maxFee).toBeGreaterThanOrEqual(want);
      expect(amount - 1n - limit(amount - 1n)).toBeLessThan(want);
    },
  );

  it('never lets the fee limit pass the 10 basis points the refusal names', () => {
    const { amount, maxFee } = grossUp(1_000_000n, 10);
    expect(maxFee * 10_000n).toBeLessThanOrEqual(amount * 10n);
    expect(maxFee).toBeGreaterThanOrEqual((amount * 10n) / 10_000n);
  });
});

describe('fetchFastFeeBps', () => {
  it('reads the fee of the fast threshold for the route', async () => {
    const s = feesOf([
      { finalityThreshold: 1000, minimumFee: 1.3 },
      { finalityThreshold: 2000, minimumFee: 0 },
    ]);
    await expect(fetchFastFeeBps(s.fetchFn, 6, 27)).resolves.toBe(1.3);
    expect(s.urls).toEqual(['https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/6/27']);
  });

  it('refuses a fee above the ceiling', async () => {
    const s = feesOf([{ finalityThreshold: 1000, minimumFee: 50 }]);
    await expect(fetchFastFeeBps(s.fetchFn, 0, 27)).rejects.toThrow(/Refused: Circle asks 50 basis points/);
  });

  it.each([
    [[{ finalityThreshold: 2000, minimumFee: 0 }]],
    [{}],
    [[{ finalityThreshold: 1000, minimumFee: 'free' }]],
    [[{ finalityThreshold: 1000, minimumFee: -1 }]],
  ])('refuses an answer with no usable fast fee (%j)', async (body) => {
    await expect(fetchFastFeeBps(feesOf(body).fetchFn, 0, 27)).rejects.toThrow(/offers no fast transfer fee/);
  });

  it('says so when Iris errors', async () => {
    await expect(fetchFastFeeBps(feesOf({}, 500).fetchFn, 0, 27)).rejects.toThrow('Iris answered 500');
  });
});
