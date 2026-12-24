import { Keypair } from '@stellar/stellar-sdk/base';
import { parse, usageError } from "../live/args.js";
import { json, parseApprovals, parseApprovers, parseSuggestions } from "./approve.js";
import { propose, sign, DecisionRefused } from "./decide.js";
import { formatAmount } from "./format.js";
import { SETTLED_DONE } from "./types.js";
export const APPROVE_USAGE = 'inflowtrace approve <decisions.json> --tx <hash> [--decision credit:<id>|refund|hold] --approvers <file> [--out <file>] [--replace]';
function chosen(option, suggested) {
    if (option === undefined) {
        if (suggested.kind === 'review')
            throw new Error('The desk suggests no decision for this unmatched deposit. Pass --decision credit:<id>, refund or hold.');
        return suggested;
    }
    const credit = /^credit:([0-9]+)$/.exec(option);
    if (credit)
        return { kind: 'credit', customerId: BigInt(credit[1] ?? '') };
    if (option === 'refund' || option === 'hold')
        return { kind: option };
    throw new Error('--decision must be credit:<id>, refund or hold.');
}
const DEFAULT_OUT = 'approvals.json';
export function runApprove(args, io) {
    try {
        const { values, positionals } = parse({
            args,
            allowPositionals: true,
            options: {
                tx: { type: 'string' },
                decision: { type: 'string' },
                approvers: { type: 'string' },
                out: { type: 'string' },
                replace: { type: 'boolean' },
            },
        });
        const [path] = positionals;
        if (path === undefined || positionals.length > 1 || values.tx === undefined || values.approvers === undefined)
            return { code: 2, out: `Usage: ${APPROVE_USAGE}` };
        const secret = io.env['STELLAR_APPROVER_SECRET'];
        if (!secret)
            return { code: 2, out: "Set STELLAR_APPROVER_SECRET to the approver's Stellar secret key." };
        let signer;
        try {
            signer = Keypair.fromSecret(secret);
        }
        catch {
            return { code: 2, out: 'STELLAR_APPROVER_SECRET is not a valid Stellar secret key.' };
        }
        const approver = signer.publicKey();
        if (!parseApprovers(io.read(values.approvers)).some((a) => a.publicKey === approver)) {
            return { code: 1, out: `${approver} is not on the approvers list, so its approval would not count.` };
        }
        const { customerIds, strays, settled } = parseSuggestions(io.read(path));
        const done = settled.find((s) => s.txHash === values.tx);
        if (done)
            return {
                code: 1,
                out: `Deposit ${values.tx} is already ${SETTLED_DONE[done.kind]}, so there is nothing to approve.`,
            };
        const found = strays.find((s) => s.stray.txHash === values.tx);
        if (!found)
            return { code: 1, out: `No unmatched deposit with hash ${values.tx} in ${path}.` };
        const decision = sign(propose(found.stray, chosen(values.decision, found.suggested), customerIds), {
            decidedBy: approver,
            decidedAt: io.now(),
            signer,
        });
        const out = values.out ?? DEFAULT_OUT;
        const earlier = existing(io.read, out);
        const replaced = earlier.filter((d) => d.txHash === decision.txHash).at(-1);
        if (replaced && values.replace !== true) {
            return {
                code: 1,
                out: `${decision.txHash} already has an approval in ${out}: ${replaced.kind} by ${replaced.decidedBy} at ${replaced.decidedAt}. Pass --replace to add a new one. The earlier record stays in the file.`,
            };
        }
        io.write(out, json({ approvals: [...earlier, decision] }));
        const note = replaced
            ? `\nReplaced the approval of ${replaced.kind} by ${replaced.decidedBy} at ${replaced.decidedAt}. It stays in the file, and the desk shows the newer record.`
            : '';
        return {
            code: 0,
            out: `Approved ${decision.kind} for ${decision.txHash} as ${approver}, who is on the approvers list.\nSigned: ${formatAmount(decision.amount)} ${decision.asset}, ${target(decision)}.\nRecord written to ${out}.${note}`,
        };
    }
    catch (error) {
        return error instanceof DecisionRefused ? { code: 1, out: error.message } : usageError(error, APPROVE_USAGE);
    }
}
function target(d) {
    if (d.kind === 'credit')
        return `credit to customer ${String(d.customerId)}`;
    if (d.kind === 'refund')
        return `refund to ${String(d.refundTo)}`;
    return 'held, nothing is paid';
}
function existing(read, path) {
    let source;
    try {
        source = read(path);
    }
    catch {
        return [];
    }
    return parseApprovals(source);
}
