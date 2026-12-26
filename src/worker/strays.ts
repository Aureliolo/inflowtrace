import type { DeskItem } from '../desk/items.ts';
import type { StrayItem } from '../desk/html.ts';
import { setting } from '../stellar-cli.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import type { Lookups } from '../scan/scan.ts';
import type { WebConfig } from '../web/config.ts';
import { openSandboxStrays } from '../web/sandbox-model.ts';

export const STRAY_SCAN_BUDGET = 30;

export const SETTLE_SCAN_BUDGET = 200;

export const SETTLE_LOOKUPS = 150;

export const STRAY_SCAN_LEDGERS = 4_320;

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

export type LiveStrays = SharedStrays & { items: () => Promise<DeskItem[]> };

export function liveStrays(
  config: WebConfig,
  env: Record<string, string | undefined>,
  {
    fetchFn = (url, init) => fetch(url, init),
    budget,
    recentLedgers,
    lookups,
  }: { fetchFn?: RpcFetch; budget?: number; recentLedgers?: number; lookups?: Lookups } = {},
): LiveStrays {
  const rpcUrl = setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC;
  let desk: ReturnType<typeof openSandboxStrays> | undefined;
  const read = (): ReturnType<typeof openSandboxStrays> =>
    (desk ??= openSandboxStrays(
      budget === undefined ? fetchFn : budgeted(fetchFn, budget),
      config,
      undefined,
      rpcUrl,
      recentLedgers,
      lookups,
    ).catch((error: unknown) => {
      desk = undefined;
      throw error;
    }));
  return {
    ...sharedStrays(async () => (await read())?.strays ?? []),
    items: async () => (await read())?.view.items ?? [],
  };
}
