import { createPublicClient, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS } from '../burn/chains.ts';
import { planBurn, type BurnCall } from '../burn/plan.ts';
import { evmKey, submitBurn } from '../burn/send.ts';
import { watchRpc } from '../watch/wiring.ts';
import { MAX_OPEN_STRAYS, RENEW_AFTER_S, countCreated, createdBy } from '../web/sandbox-model.ts';
import type { SharedStrays } from './strays.ts';

const REFILL_AMOUNT = '1';
export const DAY_LIMIT = 10;
const REFILL_UNITS = 1_000_000n;
const APPROVAL_UNITS = 50_000_000n;
const TEST_PAYMENT_RESERVE = BigInt(DAY_LIMIT) * 1_400_000n;
const HOUR_MS = 3_600_000;
const CRON_MS = 60_000;
export const STRAY_IDS = [443n, 888n, 999n];
const erc20 = parseAbi(['function balanceOf(address account) view returns (uint256)']);

export interface RefillDeps {
  openStrays: () => Promise<number>;
  newestOpenAt?: () => Promise<number | undefined>;
  unarrived?: () => Promise<boolean>;
  balance: () => Promise<bigint>;
  send: (call: BurnCall) => Promise<Hex>;
}

export const firstRunOfHour = (scheduledTime: number): boolean => scheduledTime % HOUR_MS < CRON_MS;

export async function refillSandbox(deps: RefillDeps, receiver: string, scheduledTime: number): Promise<string> {
  if (!firstRunOfHour(scheduledTime)) return 'Test mode refill: waiting for the first run of the hour.';
  if (await deps.unarrived?.()) return 'Test mode refill: an earlier payment has not arrived yet, nothing to send.';
  const open = await deps.openStrays();
  const newest = open === 1 ? await deps.newestOpenAt?.() : undefined;
  const renew = newest !== undefined && scheduledTime / 1000 - newest > RENEW_AFTER_S;
  if (open >= MAX_OPEN_STRAYS || (open >= 1 && !renew))
    return `Test mode refill: ${String(open)} open strays, one slot stays free for visitors, nothing to send.`;
  if ((await deps.balance()) < TEST_PAYMENT_RESERVE + REFILL_UNITS)
    return 'Test mode refill: the key holds under the test payment reserve, nothing sent.';
  const customerId = STRAY_IDS[Math.floor(scheduledTime / HOUR_MS) % STRAY_IDS.length] ?? 0n;
  const plan = planBurn({ chain: 'ethereum-sepolia', amount: REFILL_AMOUNT, receiver, customerId });
  if (!plan.ok) throw new Error('The guard refused the sandbox refill burn.');
  return `Test mode refill: burned ${REFILL_AMOUNT} USDC for hook id ${String(customerId)} in ${await deps.send(plan.call)}.`;
}

export function liveRefill(
  env: Record<string, string | undefined>,
  strays: SharedStrays,
  receiptTimeoutMs?: number,
): RefillDeps {
  const account = privateKeyToAccount(evmKey(env));
  const transport = http(watchRpc(env, 'ethereum-sepolia'));
  const { viemChain, usdc } = CHAINS['ethereum-sepolia'];
  return {
    openStrays: async () => countCreated(await strays.list(), Date.now() / 1000),
    newestOpenAt: async () =>
      Math.max(0, ...createdBy(await strays.list()).map((item) => item.deposit.ledgerTime)) || undefined,
    balance: () =>
      createPublicClient({ chain: viemChain, transport }).readContract({
        address: usdc,
        abi: erc20,
        functionName: 'balanceOf',
        args: [account.address],
      }),
    send: (call) => submitBurn(call, account, { transport, receiptTimeoutMs, approveAmount: APPROVAL_UNITS }),
  };
}
