import { StrKey } from '@stellar/stellar-sdk/base';
import { formatUnits, isAddressEqual, parseEventLogs, type Log } from 'viem';
import { CHAINS, STELLAR_DOMAIN, USDC_DECIMALS, type ChainName } from '../burn/chains.ts';
import { rpcCall, type RpcFetch } from '../scan/rpc.ts';
import { DEPOSIT_FOR_BURN } from '../watch/reader.ts';
import type { BurnPlan, CheckResult, RefusalCode, Route, Warning } from './check.ts';
import { limit, netFetch, type LiveIo } from './live.ts';

type Refusal = CheckResult['refusals'][number];

export interface SentResult {
  ok: boolean;
  refusals: Refusal[];
  warnings: (Refusal | Warning)[];
}

// The mint goes through with these. Only the desk minds them.
const DESK_ONLY = new Set<RefusalCode>([
  'AMOUNT_BELOW_MINIMUM',
  'MAX_FEE_BELOW_MINIMUM',
  'CUSTOMER_ID_IGNORED',
  'CUSTOMER_ID_MISMATCH',
  'HOOK_NOT_CUSTOMER_ID',
]);

async function receiptOf(hash: string, name: ChainName, fetchFn: RpcFetch) {
  const { rpc, viemChain, label } = CHAINS[name];
  let failure: Error | undefined;
  // A pruned node answers null for an old receipt, so a second node is asked.
  for (const url of [rpc, viemChain.rpcUrls.default.http[0]]) {
    try {
      const receipt = await rpcCall((u, init) => fetchFn(u, limit(init)), url, 'eth_getTransactionReceipt', [hash]);
      if (receipt) return receipt as { status?: unknown; logs?: unknown };
    } catch (error) {
      failure = error as Error;
    }
  }
  if (failure) throw failure;
  throw new Error(`There is no transaction ${hash} on ${label}.`);
}

export async function readSentBurn(
  hash: string,
  chain: string,
  receivers: readonly string[],
  io: LiveIo = {},
): Promise<{ plan: BurnPlan; route: Route }> {
  if (!Object.hasOwn(CHAINS, chain)) throw new Error(`The chain must be one of ${Object.keys(CHAINS).join(', ')}.`);
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('The transaction hash must be 0x and 64 hex digits.');
  const name = chain as ChainName;
  const { domain, tokenMessenger } = CHAINS[name];
  const receipt = await receiptOf(hash, name, io.fetch ?? netFetch);
  if (receipt.status !== '0x1') throw new Error('The transaction reverted, so it burned nothing.');
  const [burn, ...more] = parseEventLogs({ abi: [DEPOSIT_FOR_BURN], logs: receipt.logs as Log[] }).filter((l) =>
    isAddressEqual(l.address, tokenMessenger),
  );
  if (!burn) throw new Error('The transaction holds no CCTP burn.');
  if (more.length > 0) throw new Error('The transaction holds more than one burn, and the guard reads only one.');
  const { args } = burn;
  if (args.destinationDomain !== STELLAR_DOMAIN) throw new Error('The burn was not sent to Stellar.');
  const bytes = (value: string): Buffer => Buffer.from(value.slice(2), 'hex');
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
  const recipient = StrKey.encodeContract(bytes(args.mintRecipient));
  const route: Route = receivers.includes(recipient)
    ? { kind: 'inflowtrace', receiver: recipient }
    : { kind: 'forwarder' };
  return { plan, route };
}

export function sentResult(plan: BurnPlan, { refusals, warnings }: CheckResult): SentResult {
  const anyCaller = plan.destinationCaller.every((b) => b === 0);
  const harmless = ({ code }: Refusal): boolean =>
    DESK_ONLY.has(code) || (anyCaller && code === 'DESTINATION_CALLER_NOT_RECEIVER');
  const stops = refusals.filter((r) => !harmless(r));
  return {
    ok: stops.length === 0,
    refusals: stops,
    warnings: [...refusals.filter(harmless), ...warnings.filter((w) => w.code !== 'ISSUED_IDS_NOT_GIVEN')],
  };
}
