import { parse, usageError } from '../live/args.ts';
import { messageOf, type CliResult } from '../result.ts';
import { checkBurn, type BurnPlan, type CheckResult, type Route } from './check.ts';
import { lookupRecipient, type LiveIo } from './live.ts';
import { readSentBurn, sentResult, type SentResult } from './sent.ts';

const hex = (value: unknown, field: string): Uint8Array => {
  if (typeof value !== 'string' || !/^(?:0x)?(?:[0-9a-f]{2})*$/i.test(value))
    throw new TypeError(`The ${field} must be a hex string`);
  return Uint8Array.from(Buffer.from(value.replace(/^0x/i, ''), 'hex'));
};

function parseRoute(value: unknown): Route {
  const route = value as { kind?: unknown; receiver?: unknown } | null;
  if (route?.kind === 'forwarder' || (route?.kind === 'inflowtrace' && typeof route.receiver === 'string'))
    return route as Route;
  throw new TypeError('The route must be {"kind":"forwarder"} or {"kind":"inflowtrace","receiver":"<C address>"}');
}

function parsePlan(json: string): { plan: BurnPlan; route: Route } {
  const raw = JSON.parse(json) as Record<string, unknown>;
  const num = (field: string): number => {
    const v = raw[field];
    if (typeof v !== 'number') throw new TypeError(`The ${field} must be a number`);
    return v;
  };
  const { route, ...fields } = raw;
  const { network, amount, issuedCustomerIds, hasTrustline, maxFee, minFinalityThreshold, burnToken } = fields;
  if (network !== 'testnet' && network !== 'mainnet') throw new TypeError('The network must be testnet or mainnet');
  if (typeof amount !== 'string') throw new TypeError('The amount must be a string');
  const optional = (field: string, value: unknown, ok: boolean, kind: string): void => {
    if (value !== undefined && !ok) throw new TypeError(`The ${field} must be ${kind}`);
  };
  optional('issuedCustomerIds', issuedCustomerIds, Array.isArray(issuedCustomerIds), 'a list');
  optional('hasTrustline', hasTrustline, typeof hasTrustline === 'boolean', 'true or false');
  optional('maxFee', maxFee, typeof maxFee === 'string', 'a string');
  optional('minFinalityThreshold', minFinalityThreshold, typeof minFinalityThreshold === 'number', 'a number');
  optional('burnToken', burnToken, typeof burnToken === 'string', 'a string');
  const plan: BurnPlan = {
    ...(fields as Partial<BurnPlan>),
    sourceDomain: num('sourceDomain'),
    destinationDomain: num('destinationDomain'),
    mintRecipient: hex(raw['mintRecipient'], 'mintRecipient'),
    destinationCaller: hex(raw['destinationCaller'], 'destinationCaller'),
    amount,
    sourceDecimals: num('sourceDecimals'),
    hookData: hex(raw['hookData'], 'hookData'),
    network,
  };
  if (Array.isArray(issuedCustomerIds)) plan.issuedCustomerIds = issuedCustomerIds.map((id) => BigInt(id as string));
  return { plan, route: parseRoute(route) };
}

function verdict({ ok, warnings }: CheckResult): string {
  if (!ok) return 'Refused: do not send this burn.';
  if (warnings.length === 0) return 'Ok: the burn is safe to send.';
  return warnings.length === 1
    ? 'Passed with a warning: read it before you send this burn.'
    : 'Passed with warnings: read them before you send this burn.';
}

function formatResult(result: CheckResult): string {
  const lines = [verdict(result)];
  for (const r of result.refusals) lines.push(`- ${r.code}: ${r.message} Fix: ${r.fix}`);
  for (const w of result.warnings) lines.push(`- warning ${w.code}: ${w.message} Fix: ${w.fix}`);
  return lines.join('\n');
}

function formatSent({ ok, refusals, warnings }: SentResult): string {
  const lines = [ok ? 'Nothing in this burn stops the mint.' : 'This burn would strand the USDC:'];
  for (const r of refusals) lines.push(`- ${r.code}: ${r.message}`);
  for (const w of warnings) lines.push(`- warning ${w.code}: ${w.message}`);
  return lines.join('\n');
}

export const GUARD_USAGE = 'inflowtrace guard check (<plan.json> | --tx <hash> --chain <name>) [--live] [--json]';

export async function runGuard(
  args: string[],
  readFile: (path: string) => string,
  io?: LiveIo,
  receivers: () => readonly string[] = () => [],
): Promise<CliResult> {
  let parsed;
  try {
    parsed = parse({
      args,
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        live: { type: 'boolean' },
        tx: { type: 'string' },
        chain: { type: 'string' },
      },
    });
  } catch (error) {
    return usageError(error, GUARD_USAGE);
  }
  const {
    values: { json, live, tx, chain },
    positionals: [sub, path, ...extra],
  } = parsed;
  let load;
  if (path !== undefined && tx === undefined && chain === undefined) load = () => parsePlan(readFile(path));
  else if (path === undefined && tx !== undefined && chain !== undefined)
    load = () => readSentBurn(tx, chain, receivers(), io);
  if (sub !== 'check' || load === undefined || extra.length > 0) return { code: 2, out: `Usage: ${GUARD_USAGE}` };
  const sent = tx !== undefined;
  let checked;
  try {
    const { plan, route } = await load();
    checked = { plan, route, offline: checkBurn(plan, route) };
  } catch (error) {
    const reason = messageOf(error).replaceAll(/\s+/g, ' ');
    return { code: 2, out: `Cannot read the ${sent ? 'burn' : 'plan'}: ${reason}` };
  }
  const { plan, route, offline } = checked;
  const judge = (found: CheckResult) => (sent ? sentResult(plan, found) : found);
  let result = judge(offline);
  if (live === true && result.ok) {
    try {
      result = judge(checkBurn(plan, route, await lookupRecipient(plan, route, io)));
    } catch (error) {
      const reason = messageOf(error).replaceAll(/\s+/g, ' ');
      return { code: 2, out: `The lookup failed and nothing was confirmed: ${reason}` };
    }
  }
  const text = (): string => (sent ? formatSent(result) : formatResult(result as CheckResult));
  return { code: result.ok ? 0 : 1, out: json === true ? JSON.stringify(result, null, 2) : text() };
}
