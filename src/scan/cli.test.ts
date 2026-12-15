import { describe, expect, it, vi } from 'vitest';
import { DEPLOYMENTS } from '../live/fake.ts';
import { runScan, type ScanIo } from './cli.ts';

const io = (overrides: Partial<ScanIo> = {}): ScanIo => ({
  deployments: () => DEPLOYMENTS,
  fetch: () => Promise.reject(new Error('no network in this test')),
  write: vi.fn(),
  rpcUrl: undefined,
  ...overrides,
});

describe('inflowtrace scan', () => {
  it('exits 2 without --out', async () => {
    const result = await runScan([], io());
    expect(result.code).toBe(2);
    expect(result.out).toContain('--out');
  });

  it('exits 2 on a --from-ledger that is not a whole number', async () => {
    const result = await runScan(['--out', 'd.json', '--from-ledger', 'soon'], io());
    expect(result).toMatchObject({ code: 2 });
    expect(result.out).toContain('--from-ledger must be a whole number');
  });

  it('exits 1 and writes nothing when the RPC fails', async () => {
    const write = vi.fn();
    const result = await runScan(['--out', 'd.json'], io({ write }));
    expect(result).toEqual({ code: 1, out: 'Scan failed: no network in this test' });
    expect(write).not.toHaveBeenCalled();
  });
});
