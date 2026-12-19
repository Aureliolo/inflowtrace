import { describe, expect, it, vi } from 'vitest';
import { MAX_LEGS, completeRefunds, type PendingRefund, type RefundLegDeps } from './refund-leg.ts';
import { SendLock } from './send-lock.ts';

const HASH = `0x${'ab'.repeat(32)}` as const;
const ATTESTED = { message: '0x01', attestation: '0x02' };
const refund = (n: number, chain: PendingRefund['chain'] = 'ethereum-sepolia'): PendingRefund => ({ burnTx: String(n).repeat(64), chain });

function gate() {
  const map = new Map<string, unknown>();
  return new SendLock({ get: (k) => Promise.resolve(map.get(k)), put: (k, v) => (map.set(k, v), Promise.resolve()) });
}

function deps(refunds: PendingRefund[], over: Partial<RefundLegDeps> = {}): RefundLegDeps & { receive: ReturnType<typeof vi.fn> } {
  return {
    refunds: () => Promise.resolve(refunds),
    attest: () => Promise.resolve(ATTESTED),
    received: () => Promise.resolve(false),
    funded: () => Promise.resolve(true),
    receive: vi.fn(() => Promise.resolve(HASH)),
    ...over,
  } as RefundLegDeps & { receive: ReturnType<typeof vi.fn> };
}

describe('the refund second leg', () => {
  it('receives an attested refund on its source chain and records the transaction, so it can be linked', async () => {
    const g = gate();
    const d = deps([refund(1, 'base-sepolia')]);
    const say = vi.fn();
    expect(await completeRefunds(d, g, say)).toBe(0);
    expect(d.receive).toHaveBeenCalledExactlyOnceWith('base-sepolia', ATTESTED);
    expect(await g.find(refund(1).burnTx)).toBe(`base-sepolia ${HASH}`);
    expect(say.mock.calls.flat().join('\n')).toContain(HASH);
  });

  it('does nothing again for a refund it already received', async () => {
    const g = gate();
    const d = deps([refund(1)]);
    await completeRefunds(d, g, vi.fn());
    await completeRefunds(d, g, vi.fn());
    expect(d.receive).toHaveBeenCalledTimes(1);
  });

  it('waits for the attestation and sends nothing before it is complete', async () => {
    const d = deps([refund(1)], { attest: () => Promise.resolve(undefined) });
    await completeRefunds(d, gate(), vi.fn());
    expect(d.receive).not.toHaveBeenCalled();
  });

  it('skips a message the chain already holds, with no send, and does not look at it again', async () => {
    const g = gate();
    const attest = vi.fn(() => Promise.resolve(ATTESTED));
    const d = deps([refund(1)], { received: () => Promise.resolve(true), attest });
    await completeRefunds(d, g, vi.fn());
    await completeRefunds(d, g, vi.fn());
    expect(d.receive).not.toHaveBeenCalled();
    expect(attest).toHaveBeenCalledTimes(1);
    expect(await g.find(refund(1).burnTx)).toBe('ethereum-sepolia');
  });

  it('sends at most the per-run ceiling and leaves the rest for the next run', async () => {
    const d = deps([refund(1), refund(2), refund(3), refund(4)]);
    await completeRefunds(d, gate(), vi.fn());
    expect(d.receive).toHaveBeenCalledTimes(MAX_LEGS);
  });

  it('skips a chain where the relayer key has no gas', async () => {
    const say = vi.fn();
    const d = deps([refund(1)], { funded: () => Promise.resolve(false) });
    expect(await completeRefunds(d, gate(), say)).toBe(0);
    expect(d.receive).not.toHaveBeenCalled();
    expect(say.mock.calls.flat().join('\n')).toContain('low on gas on ethereum-sepolia');
  });

  it('postpones, with no problem, while another send holds the relayer key', async () => {
    const g = gate();
    await g.claim(false);
    const d = deps([refund(1)]);
    expect(await completeRefunds(d, g, vi.fn())).toBe(0);
    expect(d.receive).not.toHaveBeenCalled();
    await g.release(false);
    await completeRefunds(d, g, vi.fn());
    expect(d.receive).toHaveBeenCalledTimes(1);
  });

  it('counts a failed receive as a problem, names only the error, and tries the rest and the same refund later', async () => {
    const say = vi.fn();
    const g = gate();
    const receive = vi.fn().mockRejectedValueOnce(new TypeError('https://rpc.example/key123')).mockResolvedValue(HASH);
    const d = deps([refund(1), refund(2)], { receive });
    expect(await completeRefunds(d, g, say)).toBe(1);
    expect(say.mock.calls.flat().join('\n')).not.toContain('key123');
    expect(receive).toHaveBeenCalledTimes(2);
    expect(await completeRefunds(d, g, vi.fn())).toBe(0);
    expect(receive).toHaveBeenCalledTimes(3);
  });

  it('looks at the newest refunds first and at no more than six a run', async () => {
    const attest = vi.fn(() => Promise.resolve(undefined));
    const all = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => refund(n));
    await completeRefunds(deps(all, { attest }), gate(), vi.fn());
    expect((attest.mock.calls as unknown as string[][]).map(([tx]) => tx)).toEqual([8, 7, 6, 5, 4, 3].map((n) => refund(n).burnTx));
  });
});
