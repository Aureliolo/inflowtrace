import { formatUnits } from 'viem';
import { CHAINS, USDC_DECIMALS } from "../burn/chains.js";
import { formatAmount } from "../recovery/format.js";
import { MIN_SWEEP } from "../deposit/sweep.js";
export const GIVE_UP_MS = 24 * 60 * 60 * 1000;
export function parseState(text) {
    const bad = new Error('The state file is not a watch state. Delete it to start again.');
    let body;
    try {
        body = JSON.parse(text);
    }
    catch (error) {
        throw new Error(bad.message, { cause: error });
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body))
        throw bad;
    const state = {};
    for (const [name, value] of Object.entries(body)) {
        const { next, pending, since } = (value ?? {});
        if (!(name in CHAINS) ||
            typeof next !== 'string' ||
            !/^\d+$/.test(next) ||
            !Array.isArray(pending) ||
            !pending.every((tx) => typeof tx === 'string'))
            throw bad;
        if (since !== undefined &&
            (typeof since !== 'object' ||
                since === null ||
                Array.isArray(since) ||
                !Object.values(since).every((time) => typeof time === 'number' && Number.isFinite(time))))
            throw bad;
        state[name] = {
            next,
            pending: pending,
            ...(since !== undefined && { since: since }),
        };
    }
    return state;
}
export async function watch(deps, options) {
    const state = deps.load();
    let problems = 0;
    const why = (error) => options.errorNamesOnly
        ? error instanceof Error
            ? error.name
            : 'Error'
        : error instanceof Error
            ? error.message
            : String(error);
    const problem = (line) => {
        problems += 1;
        deps.say(line);
    };
    async function scan(chain, saved) {
        const reader = deps.readers[chain];
        const head = await reader.head();
        const known = new Set(saved?.pending);
        const since = {};
        for (const tx of known)
            since[tx] = saved?.since?.[tx] ?? deps.now();
        const snapshot = (next) => ({
            next: String(next),
            pending: [...known],
            ...(known.size > 0 && { since: { ...since } }),
        });
        const explicit = options.fromBlock?.[chain];
        let from = saved
            ? BigInt(saved.next)
            : (explicit ?? (head > CHAINS[chain].recentBlocks ? head - CHAINS[chain].recentBlocks : 0n));
        if (!saved && explicit === undefined)
            deps.say(`${chain}: no saved state, starting at block ${String(from)} (head ${String(head)})`);
        const span = options.logRange?.[chain] ?? CHAINS[chain].logRange;
        const added = [];
        while (from <= head) {
            const to = from + span - 1n < head ? from + span - 1n : head;
            for (const burn of await reader.burns(from, to)) {
                if (known.has(burn.tx) || burn.amount < (options.minAmount ?? 0n))
                    continue;
                known.add(burn.tx);
                added.push(burn);
                since[burn.tx] = deps.now();
                const customer = burn.customerId === undefined ? 'no customer id' : `customer ${String(burn.customerId)}`;
                deps.say(`${chain} burn ${burn.tx}: ${formatUnits(burn.amount, USDC_DECIMALS)} USDC, ${customer}, waiting for Circle`);
            }
            from = to + 1n;
            state[chain] = snapshot(from);
            deps.save(state);
        }
        if (options.maxBurns !== undefined) {
            const newest = added.sort((a, b) => (a.block < b.block ? 1 : a.block > b.block ? -1 : 0));
            for (const dropped of newest.slice(options.maxBurns)) {
                known.delete(dropped.tx);
                Reflect.deleteProperty(since, dropped.tx);
            }
            if (newest.length > options.maxBurns)
                deps.say(`${chain}: ${String(newest.length)} new burns, handling the newest ${String(options.maxBurns)}`);
        }
        return snapshot(from);
    }
    async function sweepDeposits(deposits) {
        if (deposits.enoughGas && !(await deposits.enoughGas().catch(() => false))) {
            deps.say(`${deposits.chain} deposit addresses: the relayer key is low on gas, sweeps skipped`);
            return;
        }
        for (const id of deposits.customerIds) {
            try {
                const balance = await deposits.balance(id);
                if (balance < MIN_SWEEP)
                    continue;
                const hash = await deposits.sweep(id);
                deps.say(`${deposits.chain} deposit address of customer ${String(id)}: swept ${formatUnits(balance, USDC_DECIMALS)} USDC, transaction ${hash}`);
            }
            catch (error) {
                if (deposits.postponed?.(error)) {
                    deps.say(`${deposits.chain} deposit addresses: another send holds the relayer key, sweeps postponed`);
                    return;
                }
                problem(`${deposits.chain} deposit address of customer ${String(id)}: ${why(error)}`);
            }
        }
    }
    async function settle(chain, tx) {
        const attested = await deps.attestOnce(chain, tx);
        if (!attested)
            return false;
        const { attestations, refused } = attested;
        if (options.maxBurns !== undefined && attestations.length > 1) {
            deps.say(`${chain} burn ${tx}: ${String(attestations.length)} messages in one transaction, skipped`);
            return true;
        }
        if (refused > 0)
            deps.say(`${chain} burn ${tx}: ${String(refused)} message${refused === 1 ? '' : 's'} naming our receiver ${refused === 1 ? 'is' : 'are'} not a USDC burn, ignored`);
        let all = true;
        for (const attestation of attestations) {
            const delivery = await deps.receive(attestation);
            if (delivery.status === 'failed') {
                problem(`${chain} burn ${tx}: delivery failed, will retry${options.errorNamesOnly ? '' : `: ${delivery.error}`}`);
                all = false;
            }
            else if (delivery.status === 'already-delivered') {
                deps.say(`${chain} burn ${tx}: already received, nothing to do`);
            }
            else {
                const { arrival } = delivery;
                const who = arrival?.toMuxedId === undefined ? '' : ` for customer ${String(arrival.toMuxedId)}`;
                deps.say(`${chain} burn ${tx}: arrived on Stellar${arrival ? `, ${formatAmount(arrival.amount)} USDC${who}` : ''}, transaction ${delivery.hash}`);
            }
        }
        return all;
    }
    for (;;) {
        for (const chain of Object.keys(CHAINS)) {
            for (const deposits of deps.deposits ?? [])
                if (deposits.chain === chain)
                    await sweepDeposits(deposits);
            try {
                const scanned = await scan(chain, state[chain]);
                state[chain] = scanned;
                deps.save(state);
                for (const tx of scanned.pending) {
                    const settled = await settle(chain, tx).catch((error) => {
                        problem(`${chain} burn ${tx}: ${why(error)}`);
                        return false;
                    });
                    const expired = !settled && deps.now() - (scanned.since?.[tx] ?? deps.now()) > GIVE_UP_MS;
                    if (expired)
                        problem(`${chain} burn ${tx}: not received after 24 hours, giving up. Try \`relay\` by hand.`);
                    if (settled || expired) {
                        scanned.pending = scanned.pending.filter((other) => other !== tx);
                        if (scanned.since) {
                            const kept = Object.entries(scanned.since).filter(([other]) => other !== tx);
                            if (kept.length > 0)
                                scanned.since = Object.fromEntries(kept);
                            else
                                delete scanned.since;
                        }
                        deps.save(state);
                    }
                }
            }
            catch (error) {
                problem(`${chain}: ${why(error)}`);
            }
        }
        if (options.once)
            return problems;
        await deps.sleep(options.intervalMs);
    }
}
