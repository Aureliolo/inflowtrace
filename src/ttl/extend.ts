import { Address, xdr } from '@stellar/stellar-sdk';
import type { Deployments } from '../deploy/record.ts';
import { rpcCall, TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { DEFAULT_IDENTITY, setting, stellarBin, type Exec } from '../stellar-cli.ts';

export const DEFAULT_LEDGERS = 3_000_000;

export interface Target {
  label: string;
  id: string;
  wasmHash: string;
}

interface Span {
  before: number | undefined;
  after: number | undefined;
}

export interface Row extends Target {
  instance: Span;
  code: Span;
}

export function targetsOf(record: Deployments): Target[] {
  const pairs: [string, Omit<Deployments, 'history' | 'sandbox'>][] = [
    ['current', record],
    ...(record.history ?? []).toReversed().map((x): [string, typeof x] => ['previous', x]),
    ...(record.sandbox ? [['sandbox', record.sandbox] as [string, typeof record.sandbox]] : []),
  ];
  const all = pairs.flatMap(([label, x]) => [
    { label: `${label} receiver`, id: x.receiver.id, wasmHash: x.receiver.wasmHash },
    { label: `${label} treasury`, id: x.treasury.id, wasmHash: x.treasury.wasmHash },
  ]);
  return all.filter((t, i) => all.findIndex((u) => u.id === t.id) === i);
}

const instanceKey = (id: string): string =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(id).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  ).toXdr('base64');

const codeKey = (hash: string): string =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') })).toXdr('base64');

async function liveUntil(
  fetchFn: RpcFetch,
  rpcUrl: string,
  target: Target,
): Promise<{ instance: number | undefined; code: number | undefined }> {
  const keys = [instanceKey(target.id), codeKey(target.wasmHash)];
  const result = (await rpcCall(fetchFn, rpcUrl, 'getLedgerEntries', { keys })) as {
    entries?: { key: string; liveUntilLedgerSeq?: number }[] | null;
  };
  const found = new Map((result.entries ?? []).map((e) => [e.key, e.liveUntilLedgerSeq]));
  return { instance: found.get(keys[0] ?? ''), code: found.get(keys[1] ?? '') };
}

export interface ExtendIo {
  exec: Exec;
  fetch: RpcFetch;
  env: Record<string, string | undefined>;
}

export async function extendAll(record: Deployments, ledgers: number, io: ExtendIo): Promise<Row[]> {
  const rpcUrl = setting(io.env, 'STELLAR_RPC_URL') ?? TESTNET_RPC;
  const source = setting(io.env, 'STELLAR_IDENTITY') ?? DEFAULT_IDENTITY;
  const extend = (what: string[]): void => {
    io.exec(stellarBin(io.env), [
      'contract',
      'extend',
      ...what,
      '--ledgers-to-extend',
      String(ledgers),
      '--ttl-ledger-only',
      '--network',
      'testnet',
      '--source-account',
      source,
    ]);
  };
  const rows: Row[] = [];
  for (const target of targetsOf(record)) {
    const before = await liveUntil(io.fetch, rpcUrl, target);
    if (before.instance !== undefined) extend(['--id', target.id]);
    if (before.code !== undefined) extend(['--wasm-hash', target.wasmHash]);
    const after = await liveUntil(io.fetch, rpcUrl, target);
    rows.push({
      ...target,
      instance: { before: before.instance, after: after.instance },
      code: { before: before.code, after: after.code },
    });
  }
  return rows;
}

const cell = (x: Span): string => (x.before === undefined ? 'gone' : `${String(x.before)} to ${String(x.after)}`);

export const report = (rows: Row[]): string =>
  [
    'Live-until ledger, before to after.',
    ...rows.map((r) => `${r.label} ${r.id}: instance ${cell(r.instance)}, code ${cell(r.code)}`),
  ].join('\n');
