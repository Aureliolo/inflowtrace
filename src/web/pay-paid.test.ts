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

const both = {
  ...config,
  customers: config.customers.map((c) =>
    c.id === 43n ? { ...c, openInvoices: ['INV-1', 'INV-2'].map((reference) => ({ reference, amount: billed })) } : c,
  ),
};

describe('a pay link for an invoice', () => {
  it('says which invoice is paid and when', async () => {
    expect(await alreadyPaid(rpc, config, 43n, billed, undefined, [payment])).toEqual({
      reference: 'INV-4301',
      date: expect.stringContaining('Dec') as unknown,
    });
  });

  it('names an open invoice without a date of payment', async () => {
    expect(await alreadyPaid(rpc, config, 43n, billed, undefined, [])).toEqual({ reference: 'INV-4301' });
  });

  it.each([
    ['a top-up', 20_000_000n],
    ['a recurring charge', 13_500_000n],
  ])('reads nothing for %s', async (_, units) => {
    const fetchFn = vi.fn(rpc);
    expect(await alreadyPaid(fetchFn, config, 43n, units, undefined, [payment])).toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('speaks of the invoice the link names when two share an amount', async () => {
    expect(await alreadyPaid(rpc, both, 43n, billed, 'INV-1', [payment])).toMatchObject({ reference: 'INV-1' });
    expect(await alreadyPaid(rpc, both, 43n, billed, 'INV-2', [payment])).toEqual({ reference: 'INV-2' });
  });

  it('takes the due invoice over a paid one of the same amount when the link names none', async () => {
    expect(await alreadyPaid(rpc, both, 43n, billed, undefined, [payment])).toEqual({ reference: 'INV-2' });
    const twice = [payment, { ...payment, txHash: 'c'.repeat(64), ledgerTime: payment.ledgerTime + 60 }];
    expect(await alreadyPaid(rpc, both, 43n, billed, undefined, twice)).toMatchObject({
      reference: 'INV-2',
      date: expect.stringContaining('Dec') as unknown,
    });
  });

  it('says nothing when the read fails', async () => {
    const down: RpcFetch = () => Promise.reject(new Error('down'));
    expect(await alreadyPaid(down, config, 43n, billed, undefined, [payment])).toBeUndefined();
  });
});
