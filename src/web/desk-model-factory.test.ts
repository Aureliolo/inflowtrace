import { describe, expect, it, vi } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { deposit } from '../recovery/fixtures.ts';
import type * as Scan from '../scan/scan.ts';
import { loadDesk } from './desk-model.ts';
import { config } from './testing.ts';

const factory = config.deployments.depositFactory;
const stray = deposit({
  sourceChain: 0,
  sender: factory ? depositAddress(factory, 999n) : '',
  hookCustomerId: 999n,
  asset: config.treasury.assets[0] ?? '',
});

const settled = { kind: 'refund', txHash: 'd'.repeat(64) } as const;
const gone = deposit({
  txHash: 'c'.repeat(64),
  chain: { network: 'testnet', ledger: 1, eventId: 'e', cctp: { sourceDomain: 0, nonce: '0x01', sender: '0x02' } },
});

vi.mock('../scan/scan.ts', async () => ({
  ...(await vi.importActual<typeof Scan>('../scan/scan.ts')),
  scan: () =>
    Promise.resolve({
      deposits: [stray],
      settlements: new Map([['0:0x01', settled]]),
      fromLedger: 1,
      latestLedger: 2,
    }),
}));

describe('loadDesk with a saved arrival the RPC has dropped', () => {
  it('still applies a settlement the RPC reads', async () => {
    const view = await loadDesk(() => Promise.reject(new Error('unused')), config, undefined, undefined, [gone]);
    expect(view.deposits.find((d) => d.txHash === gone.txHash)?.chain?.settled).toEqual(settled);
  });
});

describe('loadDesk with a recorded deposit factory', () => {
  it('does not suggest a refund for a deposit address stray', async () => {
    const view = await loadDesk(() => Promise.reject(new Error('unused')), config);
    expect(view.items[0]).toMatchObject({ status: 'stray', choice: { kind: 'review' } });
  });
});
