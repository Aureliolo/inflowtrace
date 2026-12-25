import { StrKey } from '@stellar/stellar-sdk/base';
import { parse, usageError } from "../live/args.js";
import { short } from "../recovery/format.js";
import { formatUsdc } from "../recovery/usdc.js";
import { messageOf } from "../result.js";
import { check, total } from "./check.js";
import { horizon, NETWORKS } from "./horizon.js";
import { ANSWERS, evidence, printable } from "./owner.js";
import { ownerOfDeposit } from "./rows.js";
export const MEMOS_USAGE = 'inflowtrace memos <G address> [more addresses] [--from <date>] [--to <date>] [--check-from <date>] [--testnet] [--json]';
const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 7;
function dayOf(text, option) {
    const time = Date.parse(`${text}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(time) || !new Date(time).toISOString().startsWith(text))
        throw new Error(`${option} must be a date such as 2026-12-31.`);
    return time;
}
const iso = (time) => new Date(time).toISOString().replace('.000Z', 'Z');
function request(args, now) {
    const { values, positionals } = parse({
        args,
        allowPositionals: true,
        options: {
            from: { type: 'string' },
            to: { type: 'string' },
            'check-from': { type: 'string' },
            testnet: { type: 'boolean' },
            json: { type: 'boolean' },
        },
    });
    if (positionals.length === 0)
        throw new Error('Name at least one account.');
    for (const account of positionals) {
        if (!StrKey.isValidEd25519PublicKey(account))
            throw new Error(`${account} is not a Stellar G address.`);
    }
    const tomorrow = (Math.floor(now.getTime() / DAY_MS) + 1) * DAY_MS;
    const to = values.to === undefined ? tomorrow : dayOf(values.to, '--to');
    const from = values.from === undefined ? to - DEFAULT_DAYS * DAY_MS : dayOf(values.from, '--from');
    if (from >= to)
        throw new Error('--from must be before --to.');
    const text = values['check-from'];
    const checkFrom = text === undefined ? undefined : dayOf(text, '--check-from');
    if (checkFrom !== undefined && (checkFrom < from || checkFrom >= to))
        throw new Error('--check-from must lie between --from and --to.');
    return {
        accounts: [...new Set(positionals)],
        from: iso(from),
        to: iso(to),
        checkFrom: checkFrom === undefined ? undefined : iso(checkFrom),
        network: values.testnet === true ? NETWORKS.testnet : NETWORKS.public,
        json: values.json === true,
    };
}
const day = (time) => time.slice(0, 10);
function listText(rows, from, to) {
    const lines = rows.map(({ account, deposit, ...owner }) => `${deposit.time}  ${formatUsdc(deposit.amount)} ${deposit.asset}  from ${short(deposit.sender)} to ${short(account)}\n` +
        `  ${ANSWERS[owner.answer]}: ${evidence(owner)}\n  transaction ${deposit.hash}`);
    const totals = Object.entries(ANSWERS).map(([answer, name]) => `${name} ${String(rows.filter((row) => row.answer === answer).length)}`);
    return [
        ...lines,
        `${String(rows.length)} ${rows.length === 1 ? 'deposit' : 'deposits'} with no memo from ${day(from)} up to ${day(to)}: ${totals.join(', ')}.`,
    ].join('\n');
}
function tallyText(name, tally) {
    const { likely, possible, lastMemo, refundEverything } = tally;
    const pair = ({ right, wrong }) => `${String(right)} right, ${String(wrong)} wrong`;
    return [
        name,
        `  deposits checked: ${String(tally.checked)}`,
        `  likely owner: ${pair(likely)}, distinct senders: ${String(tally.likelySenders.length)}`,
        `  possible owner: ${pair(possible)}`,
        `  shared sender: ${String(tally.shared)}`,
        `  unknown sender: ${String(tally.unknown)}`,
        `  no owner named: ${String(tally.unnamed)}`,
        `  simple rule, the sender's last memo: ${pair(lastMemo)}, ${String(lastMemo.silent)} silent`,
        `  simple rule, refund everything: ${pair(refundEverything)}`,
    ].join('\n');
}
async function read({ accounts, from, to, checkFrom, network, json }, io) {
    const ledger = horizon(network, json ? { ...io, say: () => undefined } : io);
    const cursor = await ledger.cursorAt(to);
    const rows = [];
    const tallies = [];
    for (const account of accounts) {
        const all = await ledger.deposits(account, account, { cursor, since: from });
        if (all === undefined)
            throw new Error(`There is no account ${account} on this network.`);
        const deposits = all.payments.filter((deposit) => deposit.time < to);
        if (checkFrom !== undefined) {
            tallies.push({ account, ...check(deposits, checkFrom) });
            continue;
        }
        for (const deposit of deposits.filter((d) => d.memo === null)) {
            rows.push({ account, deposit, ...(await ownerOfDeposit(ledger, account, from, deposits, deposit)) });
        }
    }
    if (checkFrom !== undefined) {
        const sum = total(tallies);
        if (json)
            return JSON.stringify({ from, to, checkFrom, accounts: tallies, total: sum }, null, 2);
        return [
            `Memos hidden from ${day(checkFrom)} up to ${day(to)}, history from ${day(from)}.`,
            ...tallies.map((tally) => tallyText(tally.account, tally)),
            tallyText('Total', sum),
        ].join('\n');
    }
    if (!json)
        return listText(rows, from, to);
    const deposits = rows.map(({ account, deposit, ...owner }) => ({
        account,
        time: deposit.time,
        amount: formatUsdc(deposit.amount),
        asset: deposit.asset,
        sender: deposit.sender,
        ...owner,
        transaction: deposit.hash,
    }));
    return printable(JSON.stringify({ from, to, deposits }, null, 2));
}
export async function runMemos(args, io) {
    let asked;
    try {
        asked = request(args, io.now());
    }
    catch (error) {
        return usageError(error, MEMOS_USAGE);
    }
    try {
        return { code: 0, out: await read(asked, io) };
    }
    catch (error) {
        return { code: 1, out: messageOf(error) };
    }
}
