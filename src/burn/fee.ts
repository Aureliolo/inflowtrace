import { FAST_FINALITY } from '../cctp.ts';
import { IRIS_SANDBOX, type FetchFn } from '../relayer/attestation.ts';

export { FAST_FINALITY };
export const MAX_FAST_BPS = 10;
const PPM = 1_000_000n;
const MAX_FEE_PPM = BigInt(MAX_FAST_BPS * 100);
// Circle advises 10 to 20 percent over the fee, and refunds what the mint does not use.
const BUFFER_PERCENT = 120n;

export interface FastBurnAmounts {
  amount: bigint;
  maxFee: bigint;
}

export async function fetchFastFeeBps(
  fetchFn: FetchFn,
  sourceDomain: number,
  destinationDomain: number,
  baseUrl = IRIS_SANDBOX,
): Promise<number> {
  const route = `${String(sourceDomain)}/${String(destinationDomain)}`;
  const response = await fetchFn(`${baseUrl}/v2/burn/USDC/fees/${route}`);
  if (!response.ok) throw new Error(`Iris answered ${String(response.status)} for the fast transfer fee of ${route}.`);
  const body = await response.json();
  const entry = (Array.isArray(body) ? body : []).find(
    (item) => (item as { finalityThreshold?: unknown } | null)?.finalityThreshold === FAST_FINALITY,
  ) as { minimumFee?: unknown } | undefined;
  const bps = entry?.minimumFee;
  if (typeof bps !== 'number' || !Number.isFinite(bps) || bps < 0)
    throw new Error(`Circle offers no fast transfer fee for ${route}. Send without --fast.`);
  if (bps > MAX_FAST_BPS)
    throw new Error(
      `Refused: Circle asks ${String(bps)} basis points for a fast transfer, above the ${String(MAX_FAST_BPS)} this tool pays. Send without --fast.`,
    );
  return bps;
}

export function grossUp(want: bigint, feeBps: number): FastBurnAmounts {
  const ppm = BigInt(Math.round(feeBps * 100));
  const limitOf = (amount: bigint): bigint => {
    const buffered = (((amount * ppm) / PPM) * BUFFER_PERCENT + 99n) / 100n;
    const ceiling = (amount * MAX_FEE_PPM) / PPM;
    return buffered < ceiling ? buffered : ceiling;
  };
  const worstPpm100 = ppm * BUFFER_PERCENT < MAX_FEE_PPM * 100n ? ppm * BUFFER_PERCENT : MAX_FEE_PPM * 100n;
  let amount = (((want > 0n ? want : 1n) - 1n) * PPM * 100n) / (PPM * 100n - worstPpm100);
  while (amount - limitOf(amount) < want) amount += 1n;
  return { amount, maxFee: limitOf(amount) };
}
