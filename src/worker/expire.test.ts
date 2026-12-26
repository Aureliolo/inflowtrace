import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import sandboxSender from '../../data/sandbox-sender.json' with { type: 'json' };
import { SANDBOX_TREASURY, config, stray, withSandboxTreasury } from '../web/testing.ts';
import { pqKeyId } from '../refund/pq.ts';
import { RECORDED } from '../refund/stellar.ts';
import { sharedStrays } from './strays.ts';
import {
  liveExpire,
  EXAMPLE_STALE_SECONDS,
  MAX_EXPIRED,
  STALE_SECONDS,
  expireStale,
  type ExpireDeps,
} from './expire.ts';

const settler = vi.hoisted(() => vi.fn());
const perform = vi.hoisted(() => vi.fn());
vi.mock('../web/actions.ts', async (original) => ({
  ...(await original<typeof import('../web/actions.ts')>()),
  perform,
}));
vi.mock('../refund/stellar.ts', async (original) => {
  const real = await original<typeof import('../refund/stellar.ts')>();
  return {
    ...real,
    createSettler: (...args: Parameters<typeof real.createSettler>) => (settler(...args), real.createSettler(...args)),
  };
});

const approver = Keypair.random();
const env = { TEST_MODE_APPROVER_SECRET: approver.secret() };
const NOW = 1_797_400_000;
const tx = (c: string): string => c.repeat(64);
const at = (age: number, c: string) => stray({ txHash: tx(c), ledgerTime: NOW - age });

function deps(strays: ReturnType<typeof stray>[]): ExpireDeps & { refund: ReturnType<typeof vi.fn> } {
  return {
    strays: () => Promise.resolve(strays),
    refund: vi.fn(() => Promise.resolve({ ok: true as const, hash: 'h', url: 'u' })),
  };
}

const refundedHashes = (run: ReturnType<typeof deps>): string[] =>
  run.refund.mock.calls.map(([item]) => (item as ReturnType<typeof stray>).deposit.txHash);

describe('the sandbox expiry', () => {
  it('refunds only unmatched deposits older than an hour', async () => {
    const run = deps([at(STALE_SECONDS + 1, 'a'), at(STALE_SECONDS - 60, 'b'), at(10, 'c')]);
    await expireStale(run, NOW);
    expect(refundedHashes(run)).toEqual([tx('a')]);
  });

  it('refunds no more than the bound per run, oldest first', async () => {
    const run = deps(['1', '2', '3', '4', '5'].map((c, n) => at(STALE_SECONDS + 100 * (n + 1), c)));
    const line = await expireStale(run, NOW);
    expect(run.refund).toHaveBeenCalledTimes(MAX_EXPIRED);
    expect(refundedHashes(run)).toEqual([tx('5'), tx('4')]);
    expect(line).toBe('Sandbox expiry: refunded 2 of 2 unmatched deposits older than an hour.');
  });

  it('keeps the only open deposit however old it is', async () => {
    const run = deps([at(STALE_SECONDS * 5, 'a')]);
    await expireStale(run, NOW);
    expect(run.refund).not.toHaveBeenCalled();
  });

  it('refunds only the older of two stale deposits', async () => {
    const run = deps([at(STALE_SECONDS + 10, 'a'), at(STALE_SECONDS + 500, 'b')]);
    await expireStale(run, NOW);
    expect(refundedHashes(run)).toEqual([tx('b')]);
  });

  it('counts a newer deposit that cannot be refunded as the newest open one', async () => {
    const run = deps([
      at(STALE_SECONDS + 500, 'a'),
      stray({ txHash: tx('n'), ledgerTime: NOW - STALE_SECONDS - 10, sender: 'not an address' }),
    ]);
    await expireStale(run, NOW);
    expect(refundedHashes(run)).toEqual([tx('a')]);
  });

  it('keeps the newest waiting deposit for ID 443, and refunds an older one', async () => {
    const example = (age: number, c: string, amount = 13_500_000n) =>
      stray({
        txHash: tx(c),
        ledgerTime: NOW - age,
        sender: sandboxSender.address,
        hookCustomerId: 443n,
        amount,
      });
    const run = deps([example(STALE_SECONDS + 500, 'a'), example(STALE_SECONDS + 10, 'b'), at(10, 'c')]);
    await expireStale(run, NOW);
    expect(refundedHashes(run)).toEqual([tx('a')]);

    const small = deps([example(STALE_SECONDS + 500, 'd', 10_000_000n), at(10, 'c')]);
    await expireStale(small, NOW);
    expect(refundedHashes(small)).toEqual([tx('d')]);
  });

  it('keeps the 1.35 USDC example beside a newer 2.00 USDC deposit for the same ID', async () => {
    const paid = (age: number, c: string, amount: bigint) =>
      stray({ txHash: tx(c), ledgerTime: NOW - age, sender: sandboxSender.address, hookCustomerId: 443n, amount });
    const run = deps([paid(3700, 'a', 13_500_000n), paid(3650, 'b', 20_000_000n), at(10, 'c')]);
    await expireStale(run, NOW);
    expect(refundedHashes(run)).toEqual([tx('b')]);
  });

  it('refunds an example nobody settled after five days, so the refill sends a new one', async () => {
    const example = (age: number) =>
      stray({
        txHash: tx('e'),
        ledgerTime: NOW - age,
        sender: sandboxSender.address,
        hookCustomerId: 443n,
        amount: 13_500_000n,
      });
    const young = deps([example(EXAMPLE_STALE_SECONDS - 60)]);
    await expireStale(young, NOW);
    expect(young.refund).not.toHaveBeenCalled();

    const old = deps([example(EXAMPLE_STALE_SECONDS)]);
    await expireStale(old, NOW);
    expect(refundedHashes(old)).toEqual([tx('e')]);
    expect(EXAMPLE_STALE_SECONDS).toBe(5 * 86_400);
  });

  it('skips a deposit that cannot be refunded', async () => {
    const run = deps([
      stray({ txHash: tx('d'), ledgerTime: NOW - STALE_SECONDS - 1, sender: 'not an address' }),
      at(10, 'f'),
    ]);
    await expireStale(run, NOW);
    expect(run.refund).not.toHaveBeenCalled();
  });

  it('counts only the refunds that went through', async () => {
    const run = deps([at(STALE_SECONDS + 1, 'a'), at(10, 'b')]);
    run.refund.mockResolvedValueOnce({ ok: false, kind: 'failed', message: 'no' });
    expect(await expireStale(run, NOW)).toContain('refunded 0 of 1');
  });

  it('stops after a refund with no known result and keeps its summary', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const run = deps([at(STALE_SECONDS + 2, 'a'), at(STALE_SECONDS + 1, 'b'), at(10, 'c')]);
    run.refund.mockResolvedValueOnce({ ok: false, kind: 'unanswered', message: 'no answer', unanswered: true });
    expect(await expireStale(run, NOW)).toContain('refunded 0 of 2');
    expect(run.refund).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('Sandbox expiry: a refund has no known result yet, so this run sends no more.');
  });
});

describe('the live expiry', () => {
  const sandboxId = SANDBOX_TREASURY;
  const withSandbox = withSandboxTreasury(sandboxId);
  const unsandboxed = { ...config.deployments };
  delete unsandboxed.sandbox;
  const old = at(STALE_SECONDS * 30, 'e');
  const fresh = at(10, 'f');
  beforeEach(() => {
    settler.mockClear();
    perform.mockReset();
  });

  it('expires a stray older than a day from the shared list', async () => {
    perform.mockResolvedValue({ ok: true, hash: 'h', url: 'u' });
    const shared = sharedStrays(() => Promise.resolve([old, fresh]));
    await expireStale(liveExpire(withSandbox, env, shared), NOW);
    expect(perform).toHaveBeenCalledExactlyOnceWith({ kind: 'refund' }, old, expect.anything());
    expect(await shared.list()).toEqual([fresh]);
  });

  it('keeps a stray in the shared list when its refund fails', async () => {
    perform.mockResolvedValue({ ok: false, kind: 'failed', message: 'no' });
    const shared = sharedStrays(() => Promise.resolve([old, fresh]));
    await expireStale(liveExpire(withSandbox, env, shared), NOW);
    expect(await shared.list()).toEqual([old, fresh]);
  });

  it('keeps a deposit whose approvals only wait, and counts no refund', async () => {
    perform.mockResolvedValue({ ok: false, kind: 'recorded', message: RECORDED });
    const shared = sharedStrays(() => Promise.resolve([old, fresh]));
    expect(await expireStale(liveExpire(withSandbox, env, shared), NOW)).toContain('refunded 0 of 1');
    expect(await shared.list()).toEqual([old, fresh]);
  });

  function pqSandbox() {
    const seed = Buffer.alloc(32, 5).toString('hex');
    const pqApprover = pqKeyId(Buffer.from(ml_dsa44.keygen(Buffer.from(seed, 'hex')).publicKey).toString('hex'));
    const { sandbox } = withSandbox.deployments;
    if (!sandbox) throw new Error('no sandbox');
    const deployments = { ...withSandbox.deployments, sandbox: { ...sandbox, pqApprover } };
    return { seed, pqApprover, limited: { ...withSandbox, deployments } };
  }

  it('adds the post-quantum vote above the approver limit, so later deposits are reached', async () => {
    const { limited, seed } = pqSandbox();
    const large = (age: number, c: string) => stray({ txHash: tx(c), ledgerTime: NOW - age, amount: 20_000_000n });
    const shared = sharedStrays(() =>
      Promise.resolve([large(9000, 'a'), large(8000, 'b'), at(STALE_SECONDS + 1, 'c'), fresh]),
    );
    perform.mockImplementation((_action, item: ReturnType<typeof stray>, by: object) =>
      Promise.resolve(
        'releasePaid' in by && item.deposit.amount > 15_000_000n
          ? { ok: false, kind: 'recorded', message: RECORDED }
          : { ok: true, hash: 'h', url: 'u' },
      ),
    );
    const run = liveExpire(limited, { ...env, TEST_MODE_PQ_SECRET: seed }, shared);
    await expireStale(run, NOW);
    await expireStale(run, NOW);
    expect(await shared.list()).toEqual([fresh]);
  });

  it.each([
    ['is not set', undefined],
    ['belongs to another key', Buffer.alloc(32, 6).toString('hex')],
  ])('handles later stale deposits when the post-quantum secret %s', async (_name, secret) => {
    const { limited } = pqSandbox();
    const large = (age: number, c: string) => stray({ txHash: tx(c), ledgerTime: NOW - age, amount: 20_000_000n });
    const later = at(STALE_SECONDS + 1, 'c');
    const shared = sharedStrays(() => Promise.resolve([large(9000, 'a'), large(8000, 'b'), later, fresh]));
    perform.mockImplementation((_action, item: ReturnType<typeof stray>) =>
      Promise.resolve(
        item.deposit.amount > 15_000_000n
          ? { ok: false, kind: 'recorded', message: RECORDED }
          : { ok: true, hash: 'h', url: 'u' },
      ),
    );
    await expireStale(liveExpire(limited, { ...env, ...(secret && { TEST_MODE_PQ_SECRET: secret }) }, shared), NOW);
    expect(await shared.list()).not.toContain(later);
  });

  it('does not repeat a vote that is already recorded, and casts only the missing one', async () => {
    const { limited, seed, pqApprover } = pqSandbox();
    const held = {
      ...old,
      deposit: {
        ...old.deposit,
        decisions: [
          {
            approver: { kind: 'stellar' as const, id: approver.publicKey() },
            choice: { kind: 'refund' as const, burner: '0x1' },
            ledger: 1,
          },
        ],
      },
    };
    perform.mockResolvedValue({ ok: false, kind: 'recorded', message: RECORDED });
    const run = liveExpire(
      limited,
      { ...env, TEST_MODE_PQ_SECRET: seed },
      sharedStrays(() => Promise.resolve([held])),
    );
    await run.refund(held);
    expect(perform).toHaveBeenCalledExactlyOnceWith(
      { kind: 'refund' },
      held,
      expect.objectContaining({ approver: pqApprover }),
    );
  });

  it('signs with the Worker secret on the sandbox treasury', () => {
    liveExpire(
      withSandbox,
      env,
      sharedStrays(() => Promise.resolve([])),
    );
    const [options] = settler.mock.calls[0] as [{ treasury: string; signer: Keypair }];
    expect(options.treasury).toBe(sandboxId);
    expect(options.signer.publicKey()).toBe(approver.publicKey());
  });

  it('refuses to run when the Worker secret is not set', () => {
    expect(() =>
      liveExpire(
        withSandbox,
        {},
        sharedStrays(() => Promise.resolve([])),
      ),
    ).toThrow('TEST_MODE_APPROVER_SECRET is not set.');
  });

  it('refuses to run without a recorded sandbox', () => {
    expect(() =>
      liveExpire(
        { ...config, deployments: unsandboxed },
        env,
        sharedStrays(() => Promise.resolve([])),
      ),
    ).toThrow('No sandbox is recorded.');
  });
});
