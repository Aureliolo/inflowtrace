import { parse, usageError } from "../live/args.js";
import { checkBurn } from "./check.js";
const hex = (value, field) => {
    if (typeof value !== 'string' || !/^(?:0x)?(?:[0-9a-f]{2})*$/i.test(value))
        throw new TypeError(`The ${field} must be a hex string`);
    return Uint8Array.from(Buffer.from(value.replace(/^0x/i, ''), 'hex'));
};
function parseRoute(value) {
    const route = value;
    if (route?.kind === 'forwarder' || (route?.kind === 'inflowtrace' && typeof route.receiver === 'string'))
        return route;
    throw new TypeError('The route must be {"kind":"forwarder"} or {"kind":"inflowtrace","receiver":"<C address>"}');
}
function parsePlan(json) {
    const raw = JSON.parse(json);
    const num = (field) => {
        const v = raw[field];
        if (typeof v !== 'number')
            throw new TypeError(`The ${field} must be a number`);
        return v;
    };
    const { route, ...fields } = raw;
    const { network, amount, issuedCustomerIds, hasTrustline, maxFee, minFinalityThreshold, burnToken } = fields;
    if (network !== 'testnet' && network !== 'mainnet')
        throw new TypeError('The network must be testnet or mainnet');
    if (typeof amount !== 'string')
        throw new TypeError('The amount must be a string');
    const optional = (field, value, ok, kind) => {
        if (value !== undefined && !ok)
            throw new TypeError(`The ${field} must be ${kind}`);
    };
    optional('issuedCustomerIds', issuedCustomerIds, Array.isArray(issuedCustomerIds), 'a list');
    optional('hasTrustline', hasTrustline, typeof hasTrustline === 'boolean', 'true or false');
    optional('maxFee', maxFee, typeof maxFee === 'string', 'a string');
    optional('minFinalityThreshold', minFinalityThreshold, typeof minFinalityThreshold === 'number', 'a number');
    optional('burnToken', burnToken, typeof burnToken === 'string', 'a string');
    const plan = {
        ...fields,
        sourceDomain: num('sourceDomain'),
        destinationDomain: num('destinationDomain'),
        mintRecipient: hex(raw['mintRecipient'], 'mintRecipient'),
        destinationCaller: hex(raw['destinationCaller'], 'destinationCaller'),
        amount,
        sourceDecimals: num('sourceDecimals'),
        hookData: hex(raw['hookData'], 'hookData'),
        network,
    };
    if (Array.isArray(issuedCustomerIds))
        plan.issuedCustomerIds = issuedCustomerIds.map((id) => BigInt(id));
    return { plan, route: parseRoute(route) };
}
function verdict({ ok, warnings }) {
    if (!ok)
        return 'Refused: do not send this burn.';
    if (warnings.length === 0)
        return 'Ok: the burn is safe to send.';
    return warnings.length === 1
        ? 'Passed with a warning: read it before you send this burn.'
        : 'Passed with warnings: read them before you send this burn.';
}
function formatResult(result) {
    const lines = [verdict(result)];
    for (const r of result.refusals)
        lines.push(`- ${r.code}: ${r.message} Fix: ${r.fix}`);
    for (const w of result.warnings)
        lines.push(`- warning ${w.code}: ${w.message} Fix: ${w.fix}`);
    return lines.join('\n');
}
export const GUARD_USAGE = 'inflowtrace guard check <plan.json> [--json]';
export function runGuard(args, readFile) {
    let parsed;
    try {
        parsed = parse({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
    }
    catch (error) {
        return usageError(error, GUARD_USAGE);
    }
    const { values: { json }, positionals: [sub, path, ...extra], } = parsed;
    if (sub !== 'check' || path === undefined || extra.length > 0)
        return { code: 2, out: `Usage: ${GUARD_USAGE}` };
    try {
        const { plan, route } = parsePlan(readFile(path));
        const result = checkBurn(plan, route);
        return { code: result.ok ? 0 : 1, out: json === true ? JSON.stringify(result, null, 2) : formatResult(result) };
    }
    catch (error) {
        return { code: 2, out: `Cannot read the plan: ${error instanceof Error ? error.message : String(error)}` };
    }
}
