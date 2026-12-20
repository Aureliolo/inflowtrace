import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import type { RpcFetch } from '../scan/rpc.ts';
import { config, stray } from '../web/testing.ts';
import { liveExpire, MAX_EXPIRED, STALE_SECONDS, expireStale, type ExpireDeps } from './expire.ts';

const NOW = 1_797_400_000;
const tx = (c: string): string => c.repeat(64);
const at = (age: number, c: string) => stray({ txHash: tx(c), ledgerTime: NOW - age });

function deps(strays: ReturnType<typeof stray>[]): ExpireDeps & { refund: ReturnType<typeof vi.fn> } {
  return { strays: () => Promise.resolve(strays), refund: vi.fn(() => Promise.resolve({ ok: true as const, hash: 'h', url: 'u' })) };
}

describe('the sandbox expiry', () => {
  it('refunds only unmatched deposits older than an hour', async () => {
    const run = deps([at(STALE_SECONDS + 1, 'a'), at(STALE_SECONDS - 60, 'b'), at(10, 'c')]);
    await expireStale(run, NOW);
    expect(run.refund.mock.calls.map(([item]) => (item as ReturnType<typeof stray>).deposit.txHash)).toEqual([tx('a')]);
  });

  it('refunds no more than the bound per run, oldest first', async () => {
    const run = deps(['1', '2', '3', '4', '5'].map((c, n) => at(STALE_SECONDS + 100 * (n + 1), c)));
    const line = await expireStale(run, NOW);
    expect(run.refund).toHaveBeenCalledTimes(MAX_EXPIRED);
    expect(run.refund.mock.calls.map(([item]) => (item as ReturnType<typeof stray>).deposit.txHash)).toEqual([tx('5'), tx('4')]);
    expect(line).toBe('Sandbox expiry: refunded 2 of 2 unmatched deposits older than an hour.');
  });

  it('skips a deposit that cannot be refunded', async () => {
    const run = deps([stray({ txHash: tx('d'), ledgerTime: NOW - STALE_SECONDS - 1, sender: 'not an address' })]);
    await expireStale(run, NOW);
    expect(run.refund).not.toHaveBeenCalled();
  });

  it('counts only the refunds that went through', async () => {
    const run = deps([at(STALE_SECONDS + 1, 'a')]);
    run.refund.mockResolvedValueOnce({ ok: false, message: 'no' });
    expect(await expireStale(run, NOW)).toContain('refunded 0 of 1');
  });
});

describe('the live expiry', () => {
  const sandboxId = StrKey.encodeContract(Buffer.alloc(32, 7));
  const pair = { ...config.deployments };
  delete pair.history;
  delete pair.sandbox;
  const withSandbox = { ...config, deployments: { ...config.deployments, sandbox: { ...pair, treasury: { ...pair.treasury, id: sandboxId }, customerIds: ['7'] } } };

  it('reads the sandbox treasury and never the main one', async () => {
    const bodies: string[] = [];
    const read: RpcFetch = (_url, init) => {
      bodies.push(init.body);
      const { method } = JSON.parse(init.body) as { method: string };
      const result = method === 'getHealth' ? { oldestLedger: 10, latestLedger: 1000 } : { events: [], cursor: '1000-0', latestLedger: 1000 };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
    };
    expect(await liveExpire(withSandbox, read).strays()).toEqual([]);
    const sent = bodies.join('\n');
    expect(sent).toContain(sandboxId);
    expect(sent).not.toContain(config.deployments.treasury.id);
  });

  it('refuses to run without a recorded sandbox', () => {
    expect(() => liveExpire({ ...config, deployments: pair })).toThrow('No sandbox is recorded.');
  });
});
