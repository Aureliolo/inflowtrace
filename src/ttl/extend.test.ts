import { describe, expect, it, vi } from 'vitest';
import type { Deployments } from '../deploy/record.ts';
import { DEPLOYMENTS } from '../live/fake.ts';
import type { RpcFetch } from '../scan/rpc.ts';
import { extendAll, report, targetsOf } from './extend.ts';

const contract = (id: string, wasmHash: string) => ({ id, wasmHash, deployTx: 'cc' });
const OLD_TREASURY = 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X';
const OLD_RECEIVER = 'CA24URAEJAJDETJWJG2TR3PCKM4CKPTXAEJTODRLPZBK6FN4PGDKF32M';
const SANDBOX_TREASURY = 'CDZZCZSSMMNYYZQO43HLGBRBSHBZUSYMJ6NKML27KHJFGCYDU3OJWLS6';
const SANDBOX_RECEIVER = 'CBQJNK5LHCQNKDQK5IIV3TWRDZUPUHJE3WBRTM36DOEOIE2XJ7EI4L5P';
const HASH = 'ab'.repeat(32);

const current: Deployments = {
  ...DEPLOYMENTS,
  treasury: contract(DEPLOYMENTS.treasury.id, HASH),
  receiver: contract(DEPLOYMENTS.receiver.id, HASH),
};

const record: Deployments = {
  ...current,
  history: [{ ...current, treasury: contract(OLD_TREASURY, HASH), receiver: contract(OLD_RECEIVER, HASH) }],
  sandbox: {
    ...current,
    treasury: contract(SANDBOX_TREASURY, HASH),
    receiver: contract(SANDBOX_RECEIVER, HASH),
    history: [current],
  },
};

describe('targetsOf', () => {
  it('lists the receiver and treasury of the current, previous and sandbox pairs once each', () => {
    const ids = targetsOf(record).map((t) => t.id);
    expect(ids).toEqual([
      DEPLOYMENTS.receiver.id,
      DEPLOYMENTS.treasury.id,
      OLD_RECEIVER,
      OLD_TREASURY,
      SANDBOX_RECEIVER,
      SANDBOX_TREASURY,
    ]);
  });
});

describe('extendAll', () => {
  const answer =
    (entries: { key: string; liveUntilLedgerSeq?: number }[] | null): RpcFetch =>
    () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ result: { entries } }) });

  it('extends the instance and the code of every contract and reports both ledgers', async () => {
    const live = [100, 200];
    const fetch: RpcFetch = (url, init) => {
      const keys = (JSON.parse(init.body) as { params: { keys: string[] } }).params.keys;
      const entries = keys.map((key, i) => ({ key, liveUntilLedgerSeq: (live[0] ?? 0) + i }));
      live[0] = 900;
      return answer(entries)(url, init);
    };
    const exec = vi.fn(() => ({ stdout: '', stderr: '' }));
    const rows = await extendAll(current, 3_000_000, { exec, fetch, env: {} });
    expect(rows).toHaveLength(2);
    expect(exec).toHaveBeenCalledTimes(4);
    expect(exec).toHaveBeenCalledWith('stellar', [
      'contract',
      'extend',
      '--id',
      DEPLOYMENTS.receiver.id,
      '--ledgers-to-extend',
      '3000000',
      '--ttl-ledger-only',
      '--network',
      'testnet',
      '--source-account',
      'inflowtrace-testnet',
    ]);
    expect(exec).toHaveBeenCalledWith('stellar', expect.arrayContaining(['--wasm-hash', HASH]));
    expect(rows[0]?.instance).toEqual({ before: 100, after: 900 });
  });

  it('skips and reports a contract the network no longer holds', async () => {
    const exec = vi.fn(() => ({ stdout: '', stderr: '' }));
    const rows = await extendAll(current, 10, { exec, fetch: answer(null), env: { STELLAR_IDENTITY: 'other' } });
    expect(exec).not.toHaveBeenCalled();
    expect(report(rows)).toContain('instance gone, code gone');
  });
});
