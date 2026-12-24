import { parse, usageError } from "../live/args.js";
import { formatAmount } from "../recovery/format.js";
import { STELLAR_EXPLORER } from "../burn/chains.js";
import { notStarted } from "../result.js";
import { approverRefusal, loadApproved } from "./refund.js";
import { plainSettleError, sentLine } from "./stellar.js";
export const CREDIT_USAGE = 'inflowtrace credit <approvals.json> --tx <hash> --approvers <file> --deposits <file> [--deployments <file>]';
export async function runCredit(args, read, live) {
    let options;
    try {
        options = parse({
            args,
            allowPositionals: true,
            options: { tx: { type: 'string' }, approvers: { type: 'string' }, deposits: { type: 'string' } },
        });
    }
    catch (error) {
        return usageError(error, CREDIT_USAGE);
    }
    const { values, positionals } = options;
    const [path] = positionals;
    if (path === undefined ||
        positionals.length > 1 ||
        values.tx === undefined ||
        values.approvers === undefined ||
        values.deposits === undefined)
        return { code: 2, out: `Usage: ${CREDIT_USAGE}` };
    let signed;
    try {
        const approved = loadApproved(path, { stray: values.tx, approvers: values.approvers, deposits: values.deposits }, read, 'credit');
        if ('code' in approved)
            return approved;
        const { decision, arrival } = approved;
        let approver;
        try {
            approver = live.preflight({ evm: false });
        }
        catch (error) {
            return notStarted(error);
        }
        const mismatch = approverRefusal(decision, approver);
        if (mismatch !== undefined)
            return { code: 1, out: `Refused: ${mismatch}` };
        const customerId = decision.customerId ?? 0n;
        const hash = await live.creditClient().settleCredit(arrival.sourceDomain, arrival.nonce, customerId, (h) => {
            signed = h;
        });
        return {
            code: 0,
            out: `Credited ${formatAmount(decision.amount)} USDC of deposit ${decision.txHash} to customer ${String(customerId)} on chain.\n  Settle transaction: ${hash} ${STELLAR_EXPLORER}${hash}`,
        };
    }
    catch (error) {
        return { code: 1, out: `Credit failed: ${plainSettleError(error)}\n${sentLine(signed, error)}` };
    }
}
