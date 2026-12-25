import { describe, expect, it, vi } from 'vitest';
import { parseDeployments } from '../deploy/record.ts';
import deployments from '../../data/deployments.json' with { type: 'json' };
import { limitOf } from '../web/approvals.ts';
import { runScheduled } from './relayer.ts';
import { RECEIPT_TIMEOUT_MS, SendLock } from './send-lock.ts';

const live = vi.hoisted(() => vi.fn());
vi.mock('./refill.ts', async (original) => ({ ...(await original<typeof import('./refill.ts')>()), liveRefill: live }));

describe('the scheduled sandbox refill', () => {
  it('times out its receipt waits before the shared lock expires', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    live.mockReturnValue({ waiting: () => Promise.resolve(true), balance: () => Promise.resolve(0n), send: vi.fn() });
    const record = parseDeployments(JSON.stringify(deployments));
    const open = { idFromName: () => 'id', get: () => ({ fetch: () => Promise.resolve(Response.json(true)) }) };
    await runScheduled(
      { EVM_PRIVATE_KEY: '0x01', STELLAR_SECRET_KEY: 'S', SEND_GATE: open } as unknown as Parameters<
        typeof runScheduled
      >[0],
      0,
      { ...record, sandbox: record },
      () => Promise.resolve(),
      undefined,
      () => ({ strays: () => Promise.resolve([]), refund: vi.fn() }),
      () => ({
        events: () => Promise.resolve([]),
        hooks: new SendLock({ get: () => Promise.resolve(undefined), put: () => Promise.resolve() }),
        targets: [],
        now: () => 0,
      }),
    );
    expect(live).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ list: expect.any(Function) as unknown }),
      RECEIPT_TIMEOUT_MS,
      limitOf(record),
    );
    log.mockRestore();
  });
});
