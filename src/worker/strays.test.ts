import { Address, Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import type { RpcFetch } from '../scan/rpc.ts';
import { SANDBOX_TREASURY, config, envelopeFrom, stray, withSandboxTreasury } from '../web/testing.ts';
import { liveStrays, sharedStrays, STRAY_SCAN_BUDGET, STRAY_SCAN_LEDGERS } from './strays.ts';

describe('the shared strays', () => {
  it('reads once however many steps ask', async () => {
    let reads = 0;
    const shared = sharedStrays(() => Promise.resolve([stray()].slice(0, ++reads)));
    await shared.list();
    await shared.list();
    expect(reads).toBe(1);
  });

  it('reads again after a failed read instead of keeping the failure', async () => {
    let reads = 0;
    const shared = sharedStrays(() =>
      ++reads === 1 ? Promise.reject(new Error('rpc down')) : Promise.resolve([stray()]),
    );
    await expect(shared.list()).rejects.toThrow('rpc down');
    expect(await shared.list()).toHaveLength(1);
    expect(reads).toBe(2);
  });

  it('drops a settled stray from what later steps see', async () => {
    const shared = sharedStrays(() =>
      Promise.resolve([stray({ txHash: 'a'.repeat(64) }), stray({ txHash: 'b'.repeat(64) })]),
    );
    await shared.list();
    shared.settled('a'.repeat(64));
    expect((await shared.list()).map((item) => item.deposit.txHash)).toEqual(['b'.repeat(64)]);
  });
});

describe('the live strays', () => {
  const sandboxId = SANDBOX_TREASURY;
  const withSandbox = withSandboxTreasury(sandboxId);
  const calls: { url: string; body: string }[] = [];
  const read: RpcFetch = (url, init) => {
    calls.push({ url, body: init.body });
    const result = init.body.includes('getHealth')
      ? { oldestLedger: 10, latestLedger: 100_000 }
      : { events: [], cursor: '100000-0', latestLedger: 100_000 };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
  };

  it('scans the sandbox treasury once for every step', async () => {
    calls.length = 0;
    const shared = liveStrays(withSandbox, { STELLAR_RPC_URL: 'https://stellar.test' }, read);
    await shared.list();
    await shared.list();
    const sent = calls.map((c) => c.body);
    expect(sent.filter((b) => b.includes('getHealth'))).toHaveLength(1);
    expect(sent.join('\n')).toContain(sandboxId);
    expect(sent.join('\n')).not.toContain(config.deployments.treasury.id);
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set(['https://stellar.test']));
  });

  it('fits a scan of the whole ledger span the RPC keeps inside the send budget', async () => {
    const LATEST = 120_000;
    let requests = 0;
    const live: RpcFetch = (_url, init) => {
      requests += 1;
      const { params } = JSON.parse(init.body) as { params?: { endLedger?: number } };
      const result = init.body.includes('getHealth')
        ? { oldestLedger: 10, latestLedger: LATEST }
        : {
            events: [],
            cursor: `${String((BigInt(params?.endLedger ?? LATEST + 1) - 1n) << 32n)}-0`,
            latestLedger: LATEST,
          };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
    };
    await expect(liveStrays(withSandbox, {}, live, STRAY_SCAN_BUDGET).list()).resolves.toEqual([]);
    expect(requests).toBe(13);
  });

  it('keeps the scan the test payment makes inside the budget however long the sandbox history is', async () => {
    const SPAN = 2000;
    const history: RpcFetch = (_url, init) => {
      const { method, params } = JSON.parse(init.body) as {
        method: string;
        params?: { startLedger?: number; pagination?: { cursor?: string } };
      };
      const at = params?.startLedger ?? Number(BigInt(params?.pagination?.cursor?.split('-')[0] ?? 0) >> 32n);
      const result =
        method === 'getHealth'
          ? { oldestLedger: 10, latestLedger: 1_000_000 }
          : { events: [], cursor: `${String(Math.min(at + SPAN, 1_000_000) * 2 ** 32)}-0`, latestLedger: 1_000_000 };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
    };
    await expect(liveStrays(withSandbox, {}, history, STRAY_SCAN_BUDGET).list()).rejects.toThrow(
      'more than 30 requests',
    );
    await expect(liveStrays(withSandbox, {}, history, STRAY_SCAN_BUDGET, STRAY_SCAN_LEDGERS).list()).resolves.toEqual(
      [],
    );
  });

  it('keeps the test payment scan inside the budget when deposits arrive faster than the live sandbox gets them', async () => {
    const LATEST = 1_000_000;
    const EVERY = 360;
    const payer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();
    const envelopeXdr = envelopeFrom(payer);
    const eventAt = (ledger: number) => ({
      id: `${String(ledger).padStart(19, '0')}-0000000000`,
      ledger,
      ledgerClosedAt: '2026-12-15T12:00:00Z',
      txHash: String(ledger).padStart(64, '0'),
      contractId: config.deployments.usdc,
      topic: [
        nativeToScVal('transfer', { type: 'symbol' }),
        new Address(payer).toScVal(),
        new Address(sandboxId).toScVal(),
        nativeToScVal('USDC:G', { type: 'string' }),
      ].map((t) => t.toXdr('base64')),
      value: nativeToScVal(1_0000000n, { type: 'i128' }).toXdr('base64'),
    });
    const history: RpcFetch = (_url, init) => {
      const { method, params } = JSON.parse(init.body) as {
        method: string;
        params?: { startLedger?: number; pagination?: { cursor?: string } };
      };
      const at = params?.startLedger ?? Number(BigInt(params?.pagination?.cursor?.split('-')[0] ?? 0) >> 32n);
      const next = Math.min(at + 2000, LATEST);
      const events = Array.from({ length: Math.ceil(2000 / EVERY) }, (_, i) => (Math.floor(at / EVERY) + i) * EVERY)
        .filter((l) => l >= at && l < next)
        .map(eventAt);
      const result =
        method === 'getHealth'
          ? { oldestLedger: 10, latestLedger: LATEST }
          : method === 'getTransaction'
            ? { envelopeXdr }
            : { events, cursor: `${String(next * 2 ** 32)}-0`, latestLedger: LATEST };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
    };
    await expect(liveStrays(withSandbox, {}, history, STRAY_SCAN_BUDGET).list()).rejects.toThrow(
      'more than 30 requests',
    );
    await expect(
      liveStrays(withSandbox, {}, history, STRAY_SCAN_BUDGET, STRAY_SCAN_LEDGERS).list(),
    ).resolves.toBeDefined();
  });

  it('stops a scan that needs more requests than its budget', async () => {
    let requests = 0;
    const endless: RpcFetch = (_url, init) => {
      requests += 1;
      const result = init.body.includes('getHealth')
        ? { oldestLedger: 10, latestLedger: 1e9 }
        : { events: [], cursor: `${String(requests * 2 ** 32)}-0`, latestLedger: 1e9 };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result }) });
    };
    await expect(liveStrays(withSandbox, {}, endless, 5).list()).rejects.toThrow('more than 5 requests');
    expect(requests).toBe(5);
  });

  it('gives the whole desk from the same scan as the open strays', async () => {
    calls.length = 0;
    const shared = liveStrays(withSandbox, {}, read);
    await shared.list();
    await expect(shared.items()).resolves.toEqual([]);
    expect(calls.filter((c) => c.body.includes('getHealth'))).toHaveLength(1);
  });
});
