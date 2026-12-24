import { parse, usageError } from "../live/args.js";
import { mergeDeposits, parseDeposits } from "../recovery/load.js";
import { pacedFetch } from "../web/iris.js";
import { RPC_PACE, TESTNET_RPC } from "./rpc.js";
import { depositsJson, scan } from "./scan.js";
export const SCAN_USAGE = 'inflowtrace scan [--deployments <file>] [--from-ledger <n>] [--merge] --out <deposits.json>';
export async function runScan(args, io) {
    let out;
    let fromLedger;
    let merge;
    try {
        const { values } = parse({
            args,
            options: { 'from-ledger': { type: 'string' }, merge: { type: 'boolean' }, out: { type: 'string' } },
        });
        if (values.out === undefined)
            throw new Error('--out <deposits.json> is required.');
        out = values.out;
        merge = values.merge === true;
        const text = values['from-ledger'];
        if (text !== undefined && !/^[0-9]+$/.test(text))
            throw new Error('--from-ledger must be a whole number.');
        fromLedger = text === undefined ? undefined : Number(text);
    }
    catch (error) {
        return usageError(error, SCAN_USAGE);
    }
    try {
        const { treasury, receiver, usdc } = io.deployments();
        const result = await scan(pacedFetch(io.fetch, RPC_PACE), {
            rpcUrl: io.rpcUrl ?? TESTNET_RPC,
            usdc,
            treasury: treasury.id,
            receiver: receiver.id,
            fromLedger,
        });
        const recorded = merge ? io.read(out) : undefined;
        const deposits = recorded === undefined ? result.deposits : mergeDeposits(parseDeposits(recorded), result.deposits);
        io.write(out, depositsJson(deposits));
        const moved = result.movedFrom === undefined
            ? ''
            : `Ledger ${String(result.movedFrom)} is older than the RPC keeps, so the scan started at ledger ${String(result.fromLedger)} instead.\n`;
        return {
            code: 0,
            out: `${moved}Scanned ledgers ${String(result.fromLedger)} to ${String(result.latestLedger)}: ${String(deposits.length)} deposits written to ${out}.`,
        };
    }
    catch (error) {
        return { code: 1, out: `Scan failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}
