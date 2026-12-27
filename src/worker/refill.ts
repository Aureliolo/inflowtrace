import { createPublicClient, formatUnits, http, LimitExceededRpcError, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, STELLAR_DOMAIN, USDC_DECIMALS } from '../burn/chains.ts';
import { FAST_FINALITY, fetchFastFeeBps, grossUp } from '../burn/fee.ts';
import { planBurn, type BurnCall } from '../burn/plan.ts';
import { evmKey, submitBurn } from '../burn/send.ts';
import { DEPOSIT_FOR_BURN } from '../watch/reader.ts';
import { watchRpc } from '../watch/wiring.ts';
import { countCreated, EXAMPLE_ID, isExample, TEST_INVOICE_UNITS } from '../web/sandbox-model.ts';
import type { SharedStrays } from './strays.ts';

export const DAY_LIMIT = 20;
const REFILL_DAY_LIMIT = 15;
export const REFILL_RESERVE = 24_000_000n;
export const GAP_BLOCKS = 50n;
export const DAY_BLOCKS = 7200n;
const APPROVAL_UNITS = 50_000_000n;
const HOUR_MS = 3_600_000;
const CHECK_MS = 300_000;
const CRON_MS = 60_000;
const RETRY_MS = 1000;
export const STRAY_IDS = [EXAMPLE_ID, 999n];
const erc20 = parseAbi(['function balanceOf(address account) view returns (uint256)']);

export interface BurnDeps {
  openStrays: () => Promise<number>;
  head: () => Promise<bigint>;
  visitorBurns: (from: bigint, to: bigint) => Promise<bigint[]>;
  feeBps: () => Promise<number>;
  balance: () => Promise<bigint>;
  send: (call: BurnCall, sent?: () => Promise<void>) => Promise<Hex>;
}

export interface RefillDeps extends BurnDeps {
  waiting: () => Promise<boolean>;
  unarrived?: () => Promise<boolean>;
  justApproved?: () => Promise<boolean>;
}

export const firstRunOfHour = (scheduledTime: number): boolean => scheduledTime % HOUR_MS < CRON_MS;

export async function recentBurns(deps: BurnDeps): Promise<{ head: bigint; burns: bigint[] }> {
  const head = await deps.head();
  const burns = await deps.visitorBurns(head > DAY_BLOCKS ? head - DAY_BLOCKS : 0n, head);
  return { head, burns: burns.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
}

export async function readSpans(
  from: bigint,
  to: bigint,
  range: bigint,
  read: (fromBlock: bigint, toBlock: bigint) => Promise<bigint[]>,
): Promise<bigint[]> {
  const blocks: bigint[] = [];
  for (let start = from; start <= to; start += range) {
    const end = start + range - 1n < to ? start + range - 1n : to;
    try {
      blocks.push(...(await read(start, end)));
    } catch (error) {
      if (!(error instanceof LimitExceededRpcError)) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      blocks.push(...(await read(start, end)));
    }
  }
  return blocks;
}

export async function refillSandbox(deps: RefillDeps, receiver: string, scheduledTime: number): Promise<string> {
  if (scheduledTime % CHECK_MS >= CRON_MS) return 'Test mode refill: waiting for the next five-minute run.';
  if (await deps.unarrived?.()) return 'Test mode refill: an earlier payment has not arrived yet, nothing to send.';
  if (await deps.waiting())
    return `Test mode refill: a deposit for ID ${String(EXAMPLE_ID)} is waiting, nothing to send.`;
  if (await deps.justApproved?.().catch(() => false))
    return 'Test mode refill: an approval was sent under 10 minutes ago, waiting so that visitor can send first.';
  const { head, burns } = await recentBurns(deps);
  if (burns.length >= REFILL_DAY_LIMIT)
    return 'Test mode refill: its share of today is used up, the rest is kept for visitors.';
  if (burns.some((block) => block + GAP_BLOCKS > head))
    return 'Test mode refill: a test payment left under 10 minutes ago, nothing to send.';
  const { amount, maxFee } = grossUp(TEST_INVOICE_UNITS, await deps.feeBps());
  if ((await deps.balance()) < amount) return 'Test mode refill: the key holds too little test USDC, nothing sent.';
  const usdc = formatUnits(amount, USDC_DECIMALS);
  const plan = planBurn({
    chain: 'ethereum-sepolia',
    amount: usdc,
    receiver,
    customerId: EXAMPLE_ID,
    fast: true,
    maxFee,
  });
  if (!plan.ok) throw new Error('The guard refused the sandbox refill burn.');
  return `Test mode refill: burned ${usdc} USDC for hook id ${String(EXAMPLE_ID)} in ${await deps.send(plan.call)}.`;
}

export function liveRefill(
  env: Record<string, string | undefined>,
  strays: SharedStrays,
  receiptTimeoutMs?: number,
  limit?: string,
): RefillDeps {
  const account = privateKeyToAccount(evmKey(env));
  const transport = http(watchRpc(env, 'ethereum-sepolia'));
  const { viemChain, usdc, tokenMessenger, logRange, domain } = CHAINS['ethereum-sepolia'];
  const client = createPublicClient({ chain: viemChain, transport });
  return {
    openStrays: async () => countCreated(await strays.list(), Date.now() / 1000),
    waiting: async () => (await strays.list()).some((item) => isExample(item, limit)),
    head: () => client.getBlockNumber(),
    feeBps: () => fetchFastFeeBps((url) => fetch(url), domain, STELLAR_DOMAIN),
    visitorBurns: (from, to) =>
      readSpans(from, to, logRange, async (fromBlock, toBlock) =>
        (
          await client.getLogs({
            address: tokenMessenger,
            event: DEPOSIT_FOR_BURN,
            args: { depositor: account.address, minFinalityThreshold: FAST_FINALITY },
            fromBlock,
            toBlock,
          })
        ).map((log) => log.blockNumber),
      ),
    balance: () =>
      client.readContract({
        address: usdc,
        abi: erc20,
        functionName: 'balanceOf',
        args: [account.address],
      }),
    send: (call, sent) =>
      submitBurn(call, account, { transport, receiptTimeoutMs, approveAmount: APPROVAL_UNITS, sent }),
  };
}
