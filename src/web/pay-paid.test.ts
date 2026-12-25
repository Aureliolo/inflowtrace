import { describe, expect, it, vi } from 'vitest';
import { deposit } from '../recovery/fixtures.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import { muxedContractAddress } from '../strkey.ts';
import { alreadyPaid } from './pay-paid.ts';
import { config, emptyRpc as rpc } from './testing.ts';

const billed = 11_000_220n;
const payment = {
  ...deposit({
    amount: billed,
    asset: config.treasury.assets[0] ?? '',
    destination: muxedContractAddress(config.deployments.treasury.id, 43n),
    ledgerTime: 1_797_333_998,
  }),
  chain: { network: 'testnet' as const, ledger: 50, eventId: 'e' },
};

describe('a pay link for an invoice', () => {
  it('says which invoice is paid and when', async () => {
    expect(await alreadyPaid(rpc, config, 43n, billed, [payment])).toEqual({
      reference: 'INV-4301',
      date: expect.stringContaining('Dec') as unknown,
    });
  });

  it('says nothing while the invoice is open', async () => {
    expect(await alreadyPaid(rpc, config, 43n, billed, [])).toBeUndefined();
  });

  it.each([
    ['a top-up', 20_000_000n],
    ['a recurring charge', 13_500_000n],
  ])('reads nothing for %s', async (_, units) => {
    const fetchFn = vi.fn(rpc);
    expect(await alreadyPaid(fetchFn, config, 43n, units, [payment])).toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('says nothing when the read fails', async () => {
    const down: RpcFetch = () => Promise.reject(new Error('down'));
    expect(await alreadyPaid(down, config, 43n, billed, [payment])).toBeUndefined();
  });
});
