import { describe, expect, it, vi } from 'vitest';
import { DEPLOYMENTS } from '../live/fake.ts';
import { deposit } from '../recovery/fixtures.ts';
import { depositsJson } from './scan.ts';
import { runScan, type ScanIo } from './cli.ts';

const io = (overrides: Partial<ScanIo> = {}): ScanIo => ({
  deployments: () => DEPLOYMENTS,
  fetch: () => Promise.reject(new Error('no network in this test')),
  read: () => undefined,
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

  it('tells the operator when it moved the start ledger because of RPC retention', async () => {
    const answers = [
      { result: { oldestLedger: 500, latestLedger: 1000 } },
      {
        result: { events: [], cursor: `${(1000n << 32n).toString().padStart(19, '0')}-0000000000`, latestLedger: 1000 },
      },
    ];
    const fetch: ScanIo['fetch'] = () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answers.shift()) });
    const result = await runScan(['--out', 'd.json', '--from-ledger', '5'], io({ fetch }));
    expect(result.code).toBe(0);
    expect(result.out).toContain('Ledger 5 is older than the RPC keeps, so the scan started at ledger 600 instead.');
  });

  it('with --merge keeps a recorded deposit the RPC no longer holds', async () => {
    const kept = {
      ...deposit({ txHash: 'a'.repeat(64) }),
      chain: { network: 'testnet' as const, ledger: 5, eventId: 'old' },
    };
    const answers = [
      { result: { oldestLedger: 500, latestLedger: 1000 } },
      {
        result: { events: [], cursor: `${(1000n << 32n).toString().padStart(19, '0')}-0000000000`, latestLedger: 1000 },
      },
    ];
    const fetch: ScanIo['fetch'] = () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answers.shift()) });
    const write = vi.fn();
    const result = await runScan(
      ['--out', 'd.json', '--merge'],
      io({ fetch, write, read: () => depositsJson([kept]) }),
    );
    expect(result.code).toBe(0);
    expect(write).toHaveBeenCalledWith('d.json', depositsJson([kept]));
  });

  it('asks a refused call once more, as the desk does', async () => {
    let calls = 0;
    const answers = [
      { result: { oldestLedger: 500, latestLedger: 1000 } },
      {
        result: { events: [], cursor: `${(1000n << 32n).toString().padStart(19, '0')}-0000000000`, latestLedger: 1000 },
      },
    ];
    const fetch: ScanIo['fetch'] = () =>
      (calls += 1) === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answers.shift()) });
    expect(await runScan(['--out', 'd.json'], io({ fetch }))).toMatchObject({ code: 0 });
  });

  it('exits 1 and writes nothing when the RPC fails', async () => {
    const write = vi.fn();
    const result = await runScan(['--out', 'd.json'], io({ write }));
    expect(result).toEqual({ code: 1, out: 'Scan failed: no network in this test' });
    expect(write).not.toHaveBeenCalled();
  });
});
