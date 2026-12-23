import { describe, expect, it, vi } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { deposit } from '../recovery/fixtures.ts';
import { loadDesk } from './desk-model.ts';
import { config } from './testing.ts';

const factory = config.deployments.depositFactory;
const stray = deposit({
  sourceChain: 0,
  sender: factory ? depositAddress(factory, 999n) : '',
  hookCustomerId: 999n,
  asset: config.treasury.assets[0] ?? '',
});

vi.mock('../scan/scan.ts', () => ({
  scan: () => Promise.resolve({ deposits: [stray], fromLedger: 1, latestLedger: 2 }),
}));

describe('loadDesk with a recorded deposit factory', () => {
  it('does not suggest a refund for a deposit address stray', async () => {
    const view = await loadDesk(() => Promise.reject(new Error('unused')), config);
    expect(view.items[0]).toMatchObject({ status: 'stray', choice: { kind: 'review' } });
  });
});
