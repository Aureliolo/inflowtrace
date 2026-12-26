import { StrKey } from '@stellar/stellar-sdk/base';
import { formatUnits, isAddressEqual, parseEventLogs, type Log } from 'viem';
import { CHAINS, STELLAR_DOMAIN, USDC_DECIMALS, type ChainName } from '../burn/chains.ts';
import { rpcCall, type RpcFetch } from '../scan/rpc.ts';
import { DEPOSIT_FOR_BURN } from '../watch/reader.ts';
import type { BurnPlan, CheckResult, LiveFacts, RefusalCode, Route, Warning } from './check.ts';
import { limit, netFetch } from '../memos/horizon.ts';
import type { LiveIo } from './live.ts';

type Refusal = CheckResult['refusals'][number];

// After the burn there is often nothing to do, so a finding may carry no fix.
interface SentFinding {
  code: RefusalCode | Warning['code'];
  message: string;
  fix?: string;
}

export interface SentResult {
  ok: boolean;
  refusals: SentFinding[];
  warnings: SentFinding[];
}

const DESK_ONLY = new Set<RefusalCode>([
  'AMOUNT_BELOW_MINIMUM',
  'MAX_FEE_BELOW_MINIMUM',
  'CUSTOMER_ID_IGNORED',
  'CUSTOMER_ID_MISMATCH',
  'HOOK_NOT_CUSTOMER_ID',
]);

const REPAIRS: Partial<Record<RefusalCode | Warning['code'], string>> = {
  RECIPIENT_ACCOUNT_MISSING: "Create the account, add a trustline to Circle's USDC, then deliver the burn.",
  TRUSTLINE_MISSING: "Add a trustline to Circle's USDC from that account, then deliver the burn.",
  TRUSTLINE_NOT_AUTHORIZED: 'Ask the USDC issuer to authorize the trustline, then deliver the burn.',
  TRUSTLINE_LIMIT_TOO_LOW: 'Raise the trustline limit or move USDC out of the account, then deliver the burn.',
};

const OPEN_CALLER =
  "This burn names no caller, so anyone can deliver it. Deliver it through the forwarder's mint_and_forward. A direct receive_message call would leave the USDC in the forwarder.";

const OPEN_CALLER_RECEIVER =
  'This burn names no caller, so anyone can deliver it. Deliver it with inflowtrace relay. If someone else calls receive_message directly, it arrives without its customer number.';

const UNBOOKED =
  'The hook recipient is an Inflowtrace receiver. The forwarder only moves the tokens, so the arrival is never booked. The USDC is not lost: anyone can call sweep on that receiver to move it to the treasury, where no customer is recorded.';

const NAMED_CALLER =
  "Only the address named as destinationCaller can deliver it, and that is not the receiver. If you control that address, call receive_message on Circle's MessageTransmitter from it, then sweep on the receiver. The USDC then reaches the treasury without its customer number. If nobody controls it, the USDC is stuck.";

export function nodesOf(name: ChainName): string[] {
  const { viemChain } = CHAINS[name];
  const { rpc, backup }: { rpc: string; backup?: string } = CHAINS[name];
  return [rpc, ...(backup ? [backup] : []), viemChain.rpcUrls.default.http[0]];
}

export async function receiptFrom(urls: readonly string[], hash: string, fetchFn: RpcFetch) {
  let failure: Error | undefined;
  // A pruned node answers null for an old receipt, so a second node is asked.
  for (const url of urls) {
    try {
      const receipt = await rpcCall((u, init) => fetchFn(u, limit(init)), url, 'eth_getTransactionReceipt', [hash]);
      if (receipt) return receipt as { status?: unknown; logs?: unknown };
    } catch (error) {
      failure = error as Error;
    }
  }
  if (failure) throw failure;
  return undefined;
}

export async function readSentBurn(
  hash: string,
  chain: string,
  receivers: readonly string[],
  io: LiveIo = {},
): Promise<{ plan: BurnPlan; route: Route }> {
  if (!Object.hasOwn(CHAINS, chain))
    throw new Error(
      `The chain must be one of ${Object.keys(CHAINS).join(', ')}. Mainnet burns are not read. Check the plan file instead.`,
    );
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('The transaction hash must be 0x and 64 hex digits.');
  const name = chain as ChainName;
  const { domain, tokenMessenger } = CHAINS[name];
  const receipt = await receiptFrom(nodesOf(name), hash, io.fetch ?? netFetch);
  if (!receipt) throw new Error(`There is no transaction ${hash} on ${CHAINS[name].label}.`);
  if (receipt.status !== '0x1') throw new Error('The transaction reverted, so it burned nothing.');
  const [burn, ...more] = parseEventLogs({ abi: [DEPOSIT_FOR_BURN], logs: receipt.logs as Log[] }).filter((l) =>
    isAddressEqual(l.address, tokenMessenger),
  );
  if (!burn) throw new Error('The transaction holds no CCTP burn.');
  if (more.length > 0) throw new Error('The transaction holds more than one burn, and the guard reads only one.');
  const { args } = burn;
  if (args.destinationDomain !== STELLAR_DOMAIN) throw new Error('The burn was not sent to Stellar.');
  const bytes = (value: string): Buffer => Buffer.from(value.slice(2), 'hex');
  const recipient = StrKey.encodeContract(bytes(args.mintRecipient));
  const route: Route = receivers.includes(recipient)
    ? { kind: 'inflowtrace', receiver: recipient }
    : { kind: 'forwarder' };
  const plan: BurnPlan = {
    sourceDomain: domain,
    destinationDomain: args.destinationDomain,
    mintRecipient: bytes(args.mintRecipient),
    destinationCaller: bytes(args.destinationCaller),
    amount: formatUnits(args.amount, USDC_DECIMALS),
    sourceDecimals: USDC_DECIMALS,
    hookData: bytes(args.hookData),
    network: 'testnet',
    maxFee: formatUnits(args.maxFee, USDC_DECIMALS),
    minFinalityThreshold: args.minFinalityThreshold,
    burnToken: args.burnToken,
  };
  return { plan, route };
}

export function sentResult(plan: BurnPlan, { refusals, warnings }: CheckResult): SentResult {
  const anyCaller = plan.destinationCaller.every((b) => b === 0);
  const harmless = ({ code }: Refusal): boolean =>
    DESK_ONLY.has(code) ||
    (anyCaller && (code === 'DESTINATION_CALLER_NOT_RECEIVER' || code === 'DESTINATION_CALLER_NOT_FORWARDER'));
  const reword = (r: Refusal): Refusal => {
    if (r.code === 'HOOK_RECIPIENT_IS_RECEIVER') return { ...r, message: UNBOOKED };
    if (r.code === 'DESTINATION_CALLER_NOT_FORWARDER' && anyCaller) return { ...r, message: OPEN_CALLER };
    if (r.code === 'DESTINATION_CALLER_NOT_RECEIVER')
      return { ...r, message: anyCaller ? OPEN_CALLER_RECEIVER : NAMED_CALLER };
    return r;
  };
  const afterBurn = ({ code, message }: SentFinding): SentFinding => {
    const fix = code === 'CONTRACT_NOT_FOUND' ? 'Check the address on a Stellar explorer.' : REPAIRS[code];
    return { code, message, ...(fix !== undefined && { fix }) };
  };
  const kept = refusals.map(reword);
  const stops = kept.filter((r) => !harmless(r));
  // The hook matters only to the forwarder, and this burn mints elsewhere.
  const elsewhere = stops.filter((r) => r.code === 'MINT_RECIPIENT_NOT_FORWARDER');
  if (elsewhere.length > 0) return { ok: false, refusals: elsewhere.map(afterBurn), warnings: [] };
  // Advice to deliver is wrong while the contracts would refuse the burn for good.
  const stuck = stops.some((r) => !Object.hasOwn(REPAIRS, r.code));
  const minded = kept.filter((r) => harmless(r) && !(stuck && r.code.startsWith('DESTINATION_CALLER_')));
  return {
    ok: stops.length === 0,
    refusals: stops.map(afterBurn),
    warnings: [...minded, ...warnings.filter((w) => w.code !== 'ISSUED_IDS_NOT_GIVEN')].map(afterBurn),
  };
}

export function sayExists(result: SentResult, found: LiveFacts | 'unread' | undefined): SentResult {
  let said = 'The chain could not be read, so it is not known whether a contract exists there.';
  if (found !== 'unread') {
    const there = found?.kind === 'contract' && found.exists;
    said = there ? 'A contract exists there on testnet.' : 'No contract exists there on testnet.';
  }
  return { ...result, refusals: result.refusals.map((r) => ({ ...r, message: `${r.message} ${said}` })) };
}

function headline({ ok, refusals }: SentResult): string[] {
  if (ok) return ['Nothing in this burn stops the mint.'];
  if (refusals.every((r) => Object.hasOwn(REPAIRS, r.code)))
    return ['This burn cannot be delivered yet. The USDC is not lost:', 'If it has already arrived, ignore this.'];
  if (refusals.every((r) => r.code === 'DESTINATION_CALLER_NOT_RECEIVER'))
    return ['The receiver cannot deliver this burn:'];
  if (refusals.every((r) => r.code === 'HOOK_RECIPIENT_IS_RECEIVER'))
    return ['This burn would arrive without being booked:'];
  if (refusals.some((r) => r.code === 'MINT_RECIPIENT_NOT_FORWARDER'))
    return [
      'This burn mints to a contract the guard does not know. Unless that contract exists and can pay the USDC out, it is stuck:',
    ];
  return ['This burn would strand the USDC:'];
}

export function formatSent(result: SentResult, unread: boolean): string {
  const lines = headline(result);
  if (unread && result.ok)
    lines.push('The recipient was not looked up. Add --live to check that it exists and can hold USDC.');
  for (const r of result.refusals) {
    const repair = REPAIRS[r.code];
    lines.push(`- ${r.code}: ${r.message}${repair === undefined ? '' : ` ${repair}`}`);
  }
  for (const w of result.warnings) lines.push(`- warning ${w.code}: ${w.message}`);
  return lines.join('\n');
}
