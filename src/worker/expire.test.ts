import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import sandboxKey from '../../docs/sandbox-approver.json' with { type: 'json' };
import type { RpcFetch } from '../scan/rpc.ts';
import { config, stray } from '../web/testing.ts';
import { liveExpire, LOOKBACK_LEDGERS, MAX_EXPIRED, STALE_SECONDS, expireStale, type ExpireDeps } from './expire.ts';

const settler = vi.hoisted(() => vi.fn());
vi.mock('../refund/stellar.ts', async (original) => {
  const real = await original<typeof import('../refund/stellar.ts')>();
  return { ...real, createSettler: (...args: Parameters<typeof real.createSettler>) => (settler(...args), real.createSettler(...args)) };
});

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
  const calls: { url: string; body: string }[] = [];
  const read: RpcFetch = (url, init) => {
    calls.push({ url, body: init.body });
    const result = init.body.includes('getHealth') ? { oldestLedger: 10, latestLedger: 100_000 } : { events: [], cursor: '100000-0', latestLedger: 100_000 };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
  };
  beforeEach(() => {
    calls.length = 0;
    settler.mockClear();
  });

  it('reads the sandbox treasury and never the main one', async () => {
    expect(await liveExpire(withSandbox, {}, read).strays()).toEqual([]);
    const sent = calls.map((c) => c.body).join('\n');
    expect(sent).toContain(sandboxId);
    expect(sent).not.toContain(config.deployments.treasury.id);
  });

  it('scans only the recent ledgers that can hold an open stray', async () => {
    await liveExpire(withSandbox, {}, read).strays();
    const events = calls.map((c) => JSON.parse(c.body) as { method: string; params?: { startLedger?: number } }).find((c) => c.method === 'getEvents');
    expect(events?.params?.startLedger).toBe(100_000 - LOOKBACK_LEDGERS);
  });

  it('reads from the configured Stellar RPC', async () => {
    await liveExpire(withSandbox, { STELLAR_RPC_URL: 'https://stellar.test' }, read).strays();
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set(['https://stellar.test']));
  });

  it('signs with the public sandbox approver on the sandbox treasury', () => {
    liveExpire(withSandbox);
    const [options] = settler.mock.calls[0] as [{ treasury: string; signer: Keypair }];
    expect(options.treasury).toBe(sandboxId);
    expect(options.signer.publicKey()).toBe(Keypair.fromSecret(sandboxKey.secret).publicKey());
  });

  it('refuses to run without a recorded sandbox', () => {
    expect(() => liveExpire({ ...config, deployments: pair })).toThrow('No sandbox is recorded.');
  });
});
