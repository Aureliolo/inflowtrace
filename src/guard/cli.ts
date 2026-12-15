import { checkBurn, type BurnPlan, type CheckResult } from './check.js';

export interface CliResult {
  code: number;
  out: string;
}

const hex = (value: unknown, field: string): Uint8Array => {
  if (typeof value !== 'string' || !/^(?:0x)?(?:[0-9a-f]{2})*$/i.test(value)) throw new TypeError(`${field} must be a hex string`);
  return Uint8Array.from(Buffer.from(value.replace(/^0x/i, ''), 'hex'));
};

/** Reads the plan file shape. Bytes are hex strings and customer ids are decimal strings. */
function parsePlan(json: string): BurnPlan {
  const raw = JSON.parse(json) as Record<string, unknown>;
  const num = (field: string): number => {
    const v = raw[field];
    if (typeof v !== 'number') throw new TypeError(`${field} must be a number`);
    return v;
  };
  const { network, amount, issuedCustomerIds, hasTrustline } = raw;
  if (network !== 'testnet' && network !== 'mainnet') throw new TypeError('network must be testnet or mainnet');
  if (typeof amount !== 'string') throw new TypeError('amount must be a string');
  const plan: BurnPlan = {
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
  if (typeof hasTrustline === 'boolean') plan.hasTrustline = hasTrustline;
  return plan;
}

function formatResult(result: CheckResult): string {
  const lines = result.ok ? ['ok: the burn is safe to send.'] : ['refused: do not send this burn.'];
  for (const r of result.refusals) lines.push(`- ${r.code}: ${r.message} Fix: ${r.fix}`);
  for (const w of result.warnings) lines.push(`- warning ${w.code}: ${w.message} Fix: ${w.fix}`);
  return lines.join('\n');
}

export function runGuard(args: string[], readFile: (path: string) => string): CliResult {
  const json = args.includes('--json');
  const [command, sub, path] = args.filter((a) => a !== '--json');
  if (command !== 'guard' || sub !== 'check' || path === undefined) {
    return { code: 2, out: 'usage: inflowtrace guard check <file.json> [--json]' };
  }
  try {
    const result = checkBurn(parsePlan(readFile(path)));
    return { code: result.ok ? 0 : 1, out: json ? JSON.stringify(result, null, 2) : formatResult(result) };
  } catch (error) {
    return { code: 2, out: `cannot read the plan: ${error instanceof Error ? error.message : String(error)}` };
  }
}
