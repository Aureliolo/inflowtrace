import { describe, expect, it } from 'vitest';
import type { Hex } from 'viem';
import { deskItems } from '../desk/items.ts';
import { alice, bob, deposit, treasury } from '../recovery/fixtures.ts';
import type { TimedReader } from '../watch/reader.ts';
import { homeHtml, routes } from './home.ts';
import { IrisUnavailable, addSourceLinks, arrivedVia, type IrisLookup } from './iris.ts';
import { paymentRows } from './payments.ts';
import { readTransit } from './transit.ts';

const arrivedTx: Hex = `0x${'a1'.repeat(32)}`;
const strayTx: Hex = `0x${'b2'.repeat(32)}`;
const mint = `0x${'c3'.repeat(32)}`;
const now = 1_700_100_000;

const reader = (burns: { tx: Hex; block: bigint }[]): TimedReader => ({
  head: () => Promise.resolve(5000n),
  burns: (from, to) =>
    Promise.resolve(
      burns
        .filter((b) => b.block >= from && b.block <= to)
        .map((b) => ({ tx: b.tx, block: b.block, amount: 2_000_000n })),
    ),
  time: () => Promise.resolve(now - 60),
});
const idle = { 'arbitrum-sepolia': reader([]), 'op-sepolia': reader([]), 'avalanche-fuji': reader([]) };
const readers = { ...idle, 'ethereum-sepolia': reader([{ tx: arrivedTx, block: 4900n }]), 'base-sepolia': reader([]) };
const down: IrisLookup = () => Promise.reject(new IrisUnavailable('429'));
const up: IrisLookup = (_domain, query) =>
  Promise.resolve(
    'transactionHash' in query && query.transactionHash === arrivedTx
      ? { destinationMintTxHash: mint, nonce: '0xabc' }
      : undefined,
  );

function booked() {
  const chain = {
    network: 'testnet' as const,
    ledger: 1,
    eventId: '1-0',
    cctp: { sourceDomain: 0, nonce: '0xabc', sender: 's' },
  };
  return deskItems({ deposits: [deposit({ sourceChain: 0, chain })], records: [], customers: [alice, bob], treasury });
}

async function desk(lookup: IrisLookup, burnTx?: Hex) {
  const items = await addSourceLinks(
    booked(),
    burnTx === undefined ? lookup : () => Promise.resolve({ sourceTxHash: burnTx }),
  );
  const transit = await readTransit(readers, arrivedVia(items, lookup));
  const rows = paymentRows(items, treasury, [alice, bob], transit, now);
  return { transit, rows, home: homeHtml({ rows, transit, now, period: '7d' }), routes: routes(rows, transit, now) };
}

describe('a burn that already arrived while Iris does not answer', () => {
  it('reports the network as unknown, never as clear, when Iris does not answer', async () => {
    const passing = await desk(up);
    const failing = await desk(down);
    expect(passing.transit.failed).toEqual([]);
    expect(failing.transit.burns).toEqual([]);
    expect(failing.transit.failed).toEqual([0]);
    expect(failing.rows).toEqual(passing.rows);
    expect(failing.routes[0]?.state).toBe('none');
    expect(failing.home).not.toBe(passing.home);
  });

  it('knows the burn from the desk, without Iris, once its Sent from link is there', async () => {
    const outage = await desk(down, arrivedTx);
    expect(outage.transit.burns).toEqual([]);
    expect(outage.rows.every((row) => row.status !== 'In transit' && row.status !== 'Delayed')).toBe(true);
  });

  it('still lists a burn Iris says has no mint', async () => {
    const stray = { ...idle, 'ethereum-sepolia': reader([{ tx: strayTx, block: 4900n }]), 'base-sepolia': reader([]) };
    const transit = await readTransit(stray, arrivedVia([], up));
    expect(transit.burns.map((burn) => burn.tx)).toEqual([strayTx]);
  });
});
