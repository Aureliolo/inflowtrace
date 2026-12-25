import { Keypair } from '@stellar/stellar-sdk';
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

const emptyScan = (): unknown[] => [
  { result: { oldestLedger: 500, latestLedger: 1000 } },
  { result: { events: [], cursor: `${(1000n << 32n).toString().padStart(19, '0')}-0000000000`, latestLedger: 1000 } },
];

const holding =
  (entries: object): ScanIo['fetch'] =>
  (_url, init) => {
    const { method } = JSON.parse(init.body) as { method: string };
    const [health, events] = emptyScan();
    const answer = method === 'getHealth' ? health : method === 'getEvents' ? events : { result: entries };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) });
  };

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
    const answers = emptyScan();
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
    const write = vi.fn();
    const result = await runScan(
      ['--out', 'd.json', '--merge'],
      io({ fetch: holding({ entries: [] }), write, read: () => depositsJson([kept]) }),
    );
    expect(result.code).toBe(0);
    expect(write).toHaveBeenCalledWith('d.json', depositsJson([kept]));
  });

  it('with --merge rechecks a saved decision and says when approvals could not be read', async () => {
    const id = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey();
    const saved = {
      ...deposit({ txHash: 'a'.repeat(64) }),
      chain: { network: 'testnet' as const, ledger: 5, eventId: 'old' },
      decisions: [
        { approver: { kind: 'stellar' as const, id }, choice: { kind: 'refund' as const, burner: '0x1' }, ledger: 4 },
      ],
    };
    const run = async (entries: object) => {
      const write = vi.fn();
      const read = () => depositsJson([saved]);
      const { out } = await runScan(['--out', 'd.json', '--merge'], io({ fetch: holding(entries), write, read }));
      return { out, written: String(write.mock.calls[0]?.[1]) };
    };
    const unread = await run({});
    expect(unread.out).toContain('Approvals could not be read.');
    expect(unread.written).toContain('approvalsUnread');
    expect((await run({ entries: [] })).out).not.toContain('Approvals could not be read.');
  });

  it('asks a refused call once more, as the desk does', async () => {
    let calls = 0;
    const answers = emptyScan();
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
