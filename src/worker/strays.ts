import type { StrayItem } from '../demo/page.ts';
import { setting } from '../stellar-cli.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import type { WebConfig } from '../web/config.ts';
import { openSandboxStrays } from '../web/sandbox-model.ts';

export const STRAY_SCAN_BUDGET = 30;

export const STRAY_SCAN_LEDGERS = 34_560;

export interface SharedStrays {
  list: () => Promise<StrayItem[]>;
  settled: (txHash: string) => void;
}

export function sharedStrays(read: () => Promise<StrayItem[]>): SharedStrays {
  let held: Promise<StrayItem[]> | undefined;
  return {
    list: () =>
      (held ??= read().catch((error: unknown) => {
        held = undefined;
        throw error;
      })),
    settled: (txHash) => {
      held = held?.then((strays) => strays.filter((item) => item.deposit.txHash !== txHash));
    },
  };
}

function budgeted(fetchFn: RpcFetch, max: number): RpcFetch {
  let used = 0;
  return (url, init) => {
    if (++used > max) return Promise.reject(new Error(`The stray scan needs more than ${String(max)} requests.`));
    return fetchFn(url, init);
  };
}

export function liveStrays(config: WebConfig, env: Record<string, string | undefined>, fetchFn: RpcFetch = (url, init) => fetch(url, init), budget?: number, recentLedgers?: number): SharedStrays {
  const rpcUrl = setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC;
  return sharedStrays(async () => (await openSandboxStrays(budget === undefined ? fetchFn : budgeted(fetchFn, budget), config, undefined, rpcUrl, recentLedgers))?.strays ?? []);
}
