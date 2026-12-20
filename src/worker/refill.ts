import { createPublicClient, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS } from '../burn/chains.ts';
import { planBurn, type BurnCall } from '../burn/plan.ts';
import { evmKey, submitBurn } from '../burn/send.ts';
import { setting } from '../stellar-cli.ts';
import { watchRpcName } from '../watch/wiring.ts';
import type { WebConfig } from '../web/config.ts';
import { MAX_OPEN_STRAYS, countCreated, openSandboxStrays } from '../web/sandbox-model.ts';

const REFILL_AMOUNT = '1';
const MIN_BALANCE = 1_000_000n;
const HOUR_MS = 3_600_000;
const CRON_MS = 300_000;
export const STRAY_IDS = [443n, 888n, 999n];
const erc20 = parseAbi(['function balanceOf(address account) view returns (uint256)']);

export interface RefillDeps {
  openStrays: () => Promise<number>;
  balance: () => Promise<bigint>;
  send: (call: BurnCall) => Promise<Hex>;
}

export const firstRunOfHour = (scheduledTime: number): boolean => scheduledTime % HOUR_MS < CRON_MS;

export async function refillSandbox(deps: RefillDeps, receiver: string, scheduledTime: number): Promise<string> {
  if (!firstRunOfHour(scheduledTime)) return 'Sandbox refill: waiting for the first run of the hour.';
  const open = await deps.openStrays();
  if (open >= MAX_OPEN_STRAYS) return `Sandbox refill: ${String(open)} open strays, nothing to send.`;
  if ((await deps.balance()) < MIN_BALANCE) return 'Sandbox refill: the key holds under 1 USDC, nothing sent.';
  const customerId = STRAY_IDS[Math.floor(scheduledTime / HOUR_MS) % STRAY_IDS.length] ?? 0n;
  const plan = planBurn({ chain: 'ethereum-sepolia', amount: REFILL_AMOUNT, receiver, customerId });
  if (!plan.ok) throw new Error('The guard refused the sandbox refill burn.');
  return `Sandbox refill: burned ${REFILL_AMOUNT} USDC for hook id ${String(customerId)} in ${await deps.send(plan.call)}.`;
}

export function liveRefill(env: Record<string, string | undefined>, config: WebConfig, receiptTimeoutMs?: number): RefillDeps {
  const account = privateKeyToAccount(evmKey(env));
  const transport = http(setting(env, watchRpcName('ethereum-sepolia')));
  const { viemChain, usdc } = CHAINS['ethereum-sepolia'];
  return {
    openStrays: async () => countCreated((await openSandboxStrays((url, init) => fetch(url, init), config))?.strays ?? []),
    balance: () => createPublicClient({ chain: viemChain, transport }).readContract({ address: usdc, abi: erc20, functionName: 'balanceOf', args: [account.address] }),
    send: (call) => submitBurn(call, account, { transport, receiptTimeoutMs }),
  };
}

