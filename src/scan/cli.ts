import type { Deployments } from '../deploy/record.ts';
import { parse, usageError } from '../live/args.ts';
import { mergeDeposits, parseDeposits } from '../recovery/load.ts';
import type { CliResult } from '../result.ts';
import { pacedFetch } from '../web/iris.ts';
import { RPC_PACE, TESTNET_RPC, type RpcFetch } from './rpc.ts';
import { withDecisions } from './decisions.ts';
import { depositsJson, scan } from './scan.ts';

export const SCAN_USAGE = 'inflowtrace scan [--deployments <file>] [--from-ledger <n>] [--merge] --out <deposits.json>';

export interface ScanIo {
  deployments: () => Deployments;
  fetch: RpcFetch;
  read: (path: string) => string | undefined;
  write: (path: string, text: string) => void;
  rpcUrl: string | undefined;
}

export async function runScan(args: string[], io: ScanIo): Promise<CliResult> {
  let out: string;
  let fromLedger: number | undefined;
  let merge: boolean;
  try {
    const { values } = parse({
      args,
      options: { 'from-ledger': { type: 'string' }, merge: { type: 'boolean' }, out: { type: 'string' } },
    });
    if (values.out === undefined) throw new Error('--out <deposits.json> is required.');
    out = values.out;
    merge = values.merge === true;
    const text = values['from-ledger'];
    if (text !== undefined && !/^[0-9]+$/.test(text)) throw new Error('--from-ledger must be a whole number.');
    fromLedger = text === undefined ? undefined : Number(text);
  } catch (error) {
    return usageError(error, SCAN_USAGE);
  }
  try {
    const { treasury, receiver, usdc } = io.deployments();
    const paced = pacedFetch(io.fetch, RPC_PACE);
    const rpcUrl = io.rpcUrl ?? TESTNET_RPC;
    const result = await scan(paced, {
      rpcUrl,
      usdc,
      treasury: treasury.id,
      receiver: receiver.id,
      fromLedger,
    });
    const recorded = merge ? io.read(out) : undefined;
    const saved =
      recorded === undefined ? [] : await withDecisions(paced, rpcUrl, treasury.id, parseDeposits(recorded));
    const deposits = mergeDeposits(saved, result.deposits);
    const unread = deposits.some((d) => d.approvalsUnread) ? '\nApprovals could not be read.' : '';
    io.write(out, depositsJson(deposits));
    const moved =
      result.movedFrom === undefined
        ? ''
        : `Ledger ${String(result.movedFrom)} is older than the RPC keeps, so the scan started at ledger ${String(result.fromLedger)} instead.\n`;
    return {
      code: 0,
      out: `${moved}Scanned ledgers ${String(result.fromLedger)} to ${String(result.latestLedger)}: ${String(deposits.length)} deposits written to ${out}.${unread}`,
    };
  } catch (error) {
    return { code: 1, out: `Scan failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
