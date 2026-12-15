import type { Deployments } from '../deploy/record.ts';
import { parse, usageError } from '../live/args.ts';
import type { CliResult } from '../result.ts';
import { TESTNET_RPC, type RpcFetch } from './rpc.ts';
import { depositsJson, scan } from './scan.ts';

export const SCAN_USAGE = 'inflowtrace scan [--deployments <file>] [--from-ledger <n>] --out <deposits.json>';

export interface ScanIo {
  deployments: () => Deployments;
  fetch: RpcFetch;
  write: (path: string, text: string) => void;
  rpcUrl: string | undefined;
}

export async function runScan(args: string[], io: ScanIo): Promise<CliResult> {
  let out: string;
  let fromLedger: number | undefined;
  try {
    const { values } = parse({ args, options: { 'from-ledger': { type: 'string' }, out: { type: 'string' } } });
    if (values.out === undefined) throw new Error('--out <deposits.json> is required.');
    out = values.out;
    const text = values['from-ledger'];
    if (text !== undefined && !/^[0-9]+$/.test(text)) throw new Error('--from-ledger must be a whole number.');
    fromLedger = text === undefined ? undefined : Number(text);
  } catch (error) {
    return usageError(error, SCAN_USAGE);
  }
  try {
    const { treasury, receiver, usdc, transmitter } = io.deployments();
    const result = await scan(io.fetch, { rpcUrl: io.rpcUrl ?? TESTNET_RPC, usdc, treasury: treasury.id, receiver: receiver.id, transmitter, fromLedger });
    io.write(out, depositsJson(result.deposits));
    const lines = [`Scanned ledgers ${String(result.fromLedger)} to ${String(result.latestLedger)}: ${String(result.deposits.length)} deposits written to ${out}.`, ...result.skipped.map((s) => `Skipped ${s}`)];
    return { code: 0, out: lines.join('\n') };
  } catch (error) {
    return { code: 1, out: `Scan failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
