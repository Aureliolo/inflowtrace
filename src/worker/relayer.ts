import deployments from '../../data/deployments.json' with { type: 'json' };
import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { expireStale, liveExpire, type ExpireDeps } from './expire.ts';
import { liveStrays, SETTLE_LOOKUPS, type LiveStrays, type SharedStrays } from './strays.ts';
import { firstRunOfHour, liveRefill, refillSandbox, type RefillDeps } from './refill.ts';
import { GIVE_UP_MS, parseState, watch, type WatchDeps, type WatchOptions, type WatchState } from '../watch/watch.ts';
import { receiveAttested } from '../live/commands.ts';
import { stellarAccess, watchWiring, type WatchWiring } from '../watch/wiring.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { completeRefunds, liveRefundLegs, type RefundLegDeps } from './refund-leg.ts';
import {
  APPROVER_LOCK,
  guarded,
  namespaceGate,
  RECEIPT_TIMEOUT_MS,
  SendBusy,
  SendGateObject,
  type Gate,
  type GateNamespace,
} from './send-lock.ts';
import { deliverPending, liveWebhooks, type WebhookDeps } from './webhooks.ts';
import { noting } from './treasury-events.ts';
import ownSender from '../../data/sandbox-sender.json' with { type: 'json' };
import { sameAddress } from '../recovery/address.ts';
import type { Burn } from '../watch/reader.ts';
import { limitOf } from '../web/approvals.ts';
import { errorName } from '../result.ts';
import { setting } from '../stellar-cli.ts';
import { configOf, servePublic } from './http.ts';

export { SendGateObject };

export interface Env extends Record<string, string | undefined> {
  EVM_PRIVATE_KEY: string;
  STELLAR_SECRET_KEY: string;
  STELLAR_RPC_URL?: string;
  TEST_MODE_APPROVER_SECRET?: string;
  TEST_MODE_PQ_SECRET?: string;
}

export interface Bindings {
  SEND_GATE: GateNamespace;
  TEST_PAYMENT_LIMIT: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
  REFUND_LEG_LIMIT: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
  SETTLE_LIMIT: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
}

export type Wire = (env: Env, target: Deployments) => WatchWiring;

const recorded = (): Deployments => parseDeployments(JSON.stringify(deployments));

const wireFor: Wire = (env, target) =>
  watchWiring(
    env,
    () => target,
    stellarAccess(env, () => env.STELLAR_SECRET_KEY),
  );

const MAX_BURNS = 10;
const MIN_BURN = MIN_ATTRIBUTABLE / 10n;
const LOOKBACK: Record<ChainName, bigint> = {
  'ethereum-sepolia': 150n,
  'base-sepolia': 9000n,
  'arbitrum-sepolia': 30_000n,
  'op-sepolia': 9000n,
  'avalanche-fuji': 9000n,
};
const LOG_RANGE = { 'base-sepolia': 10_000n, 'avalanche-fuji': 10_000n } as const;
const MAX_PENDING = 5;
const NO_SCAN = 2n ** 64n;

export async function relayOnce(
  env: Env,
  gate: Gate,
  wire: Wire = wireFor,
  record: Deployments = recorded(),
  legs: (target: Deployments) => RefundLegDeps = (target) => liveRefundLegs(env, target.treasury.id),
): Promise<void> {
  let problems = 0;
  for (const target of [record, ...(record.sandbox ? [record.sandbox] : [])]) {
    problems += await relayTarget(noting(wire(env, target), gate, target.receiver.id), gate, target);
    problems += await completeRefunds(legs(target), gate, (line) => {
      console.log(line);
    }).catch((error: unknown) => {
      console.log(`refund legs: ${errorName(error)}`);
      return 1;
    });
  }
  if (problems > 0)
    throw new Error(
      `The relayer met ${String(problems)} problem${problems === 1 ? '' : 's'}. See the log lines above.`,
    );
}

function readPending(text: string | undefined): WatchState {
  try {
    return parseState(text ?? '{}');
  } catch (error) {
    console.log(`pending burns: ${errorName(error)}`);
    return {};
  }
}

function readList(text: string | undefined): string[] {
  try {
    const list: unknown = JSON.parse(text ?? '[]');
    return Array.isArray(list) ? list.filter((tx) => typeof tx === 'string') : [];
  } catch (error) {
    console.log(`pending burns: ${errorName(error)}`);
    return [];
  }
}

const unmatchedKey = (treasury: string): string => `unmatched:${treasury}`;

const ownUnmatched = (burn: Burn, issued: readonly string[]): boolean =>
  burn.sender !== undefined && sameAddress(burn.sender, ownSender.address) && !issued.includes(String(burn.customerId));

function newestPending(state: WatchState, stored: WatchState): string {
  return JSON.stringify(
    Object.fromEntries(
      (Object.keys(CHAINS) as ChainName[]).flatMap((chain) => {
        const { pending = [], since = {} } = state[chain] ?? {};
        const old = new Set(stored[chain]?.pending);
        const kept = [...pending]
          .sort((a, b) => Number(old.has(b)) - Number(old.has(a)) || (since[b] ?? 0) - (since[a] ?? 0))
          .slice(0, MAX_PENDING);
        return kept.length > 0
          ? [[chain, { next: '0', pending: kept, since: Object.fromEntries(kept.map((tx) => [tx, since[tx] ?? 0])) }]]
          : [];
      }),
    ),
  );
}

async function unarrived(gate: Gate, treasury: string): Promise<boolean> {
  try {
    const state = readPending(await gate.pending(treasury));
    const own = new Set(readList(await gate.pending(unmatchedKey(treasury))));
    return Object.values(state).some(({ pending, since }) =>
      pending.some((tx) => own.has(tx) && Date.now() - (since?.[tx] ?? Date.now()) <= GIVE_UP_MS),
    );
  } catch (error) {
    console.log(`pending burns: ${errorName(error)}`);
    return true;
  }
}

async function relayTarget(wiring: WatchWiring, gate: Gate, target: Deployments): Promise<number> {
  const treasury = target.treasury.id;
  const mine: string[] = [];
  const reading = (chain: ChainName): WatchDeps['readers'][ChainName] => {
    const reader = wiring.burnReader(chain);
    return {
      head: () => reader.head(),
      burns: async (from, to) => {
        const found = await reader.burns(from, to);
        mine.push(...found.filter((burn) => ownUnmatched(burn, target.customerIds ?? [])).map((burn) => burn.tx));
        return found;
      },
    };
  };
  const client = wiring.receiveClient();
  const chains = Object.keys(CHAINS) as ChainName[];
  const sweeps = chains
    .flatMap((chain) => wiring.depositSweeps(chain) ?? [])
    .map((sweeps) => ({
      ...sweeps,
      sweep: (id: bigint) => guarded(gate, () => sweeps.sweep(id)),
      postponed: (error: unknown) => error instanceof SendBusy,
    }));
  const readers = Object.fromEntries(chains.map((chain) => [chain, reading(chain)])) as WatchDeps['readers'];
  const fromBlock = Object.fromEntries(
    await Promise.all(
      chains.map(async (chain) => {
        const back = LOOKBACK[chain];
        const head = await readers[chain].head().catch(() => undefined);
        return [chain, head === undefined ? undefined : head > back ? head - back : 0n] as const;
      }),
    ),
  ) as NonNullable<WatchOptions['fromBlock']>;
  const stored = await gate.pending(treasury).then(readPending, (error: unknown) => {
    console.log(`pending burns: ${errorName(error)}`);
    return undefined;
  });
  const before = newestPending(stored ?? {}, stored ?? {});
  const state: WatchState = Object.fromEntries(
    Object.entries(stored ?? {}).map(([chain, entry]) => [
      chain,
      { ...entry, next: String(fromBlock[chain as ChainName] ?? NO_SCAN) },
    ]),
  );
  const deps: WatchDeps = {
    readers,
    attestOnce: wiring.attestOnce,
    receive: (attestation) => receiveAttested(client, attestation),
    load: () => state,
    save: () => undefined,
    say: (line) => {
      console.log(line);
    },
    deposits: sweeps,
    sleep: () => Promise.resolve(),
    now: () => Date.now(),
  };
  const problems = await watch(deps, {
    once: true,
    intervalMs: 0,
    fromBlock,
    logRange: LOG_RANGE,
    minAmount: MIN_BURN,
    maxBurns: MAX_BURNS,
    errorNamesOnly: true,
  });
  const after = newestPending(state, stored ?? {});
  const write = (key: string, list: string): Promise<void> =>
    gate.remember(key, list).catch((error: unknown) => {
      console.log(`pending burns: ${errorName(error)}`);
    });
  if (stored) {
    if (after !== before) await write(treasury, after);
    await gate.pending(unmatchedKey(treasury)).then(
      async (text) => {
        const waiting = new Set(Object.values(readPending(after)).flatMap(({ pending }) => pending));
        const known = readList(text);
        const own = [...new Set([...known, ...mine])].filter((tx) => waiting.has(tx));
        if (JSON.stringify(own) !== JSON.stringify(known)) await write(unmatchedKey(treasury), JSON.stringify(own));
      },
      (error: unknown) => {
        console.log(`pending burns: ${errorName(error)}`);
      },
    );
  }
  return problems;
}

export async function runScheduled(
  env: Env & Pick<Bindings, 'SEND_GATE'>,
  scheduledTime: number,
  record: Deployments = recorded(),
  relay: (env: Env) => Promise<void> = (e) => relayOnce(e, namespaceGate(env.SEND_GATE), wireFor, record),
  refill: (env: Env, strays: SharedStrays) => RefillDeps = (e, strays) =>
    liveRefill(e, strays, RECEIPT_TIMEOUT_MS, limitOf(record.sandbox)),
  expire: (env: Env, strays: SharedStrays) => ExpireDeps = (e, strays) => liveExpire(configOf(record), e, strays),
  hooks: (env: Env & Pick<Bindings, 'SEND_GATE'>, strays: LiveStrays) => WebhookDeps = (e, scan) =>
    liveWebhooks(e, e.SEND_GATE, scan, configOf(record)),
): Promise<void> {
  const failures: Error[] = [];
  const gate = namespaceGate(env.SEND_GATE);
  const lookups = { first: '', max: SETTLE_LOOKUPS };
  const strays = liveStrays(configOf(record), env, { lookups });
  const steps = {
    'sandbox expiry': async () => {
      if (!record.sandbox || !firstRunOfHour(scheduledTime)) return;
      try {
        const deps = expire(env, strays);
        const lock = namespaceGate(env.SEND_GATE, APPROVER_LOCK);
        const refund: ExpireDeps['refund'] = (item) =>
          guarded(
            lock,
            () => deps.refund(item),
            false,
            (outcome) => !outcome.ok && outcome.unanswered === true,
          );
        console.log(await expireStale({ ...deps, refund }, Math.floor(scheduledTime / 1000)));
      } catch (error) {
        if (error instanceof SendBusy) {
          console.log('Test mode expiry: another send holds the approver key, skipped.');
          return;
        }
        throw new Error(`The sandbox expiry failed: ${errorName(error)}`, {
          cause: error,
        });
      }
    },
    'sandbox refill': async () => {
      const { sandbox } = record;
      if (!sandbox) return;
      const deps = {
        ...refill(env, strays),
        unarrived: () => unarrived(gate, sandbox.treasury.id),
        justApproved: () => gate.justApproved(),
      };
      try {
        console.log(
          await refillSandbox(
            { ...deps, send: (call) => guarded(gate, () => deps.send(call), true) },
            sandbox.receiver.id,
            scheduledTime,
          ),
        );
      } catch (error) {
        if (error instanceof SendBusy) {
          console.log('Test mode refill: another send holds the relayer key, skipped.');
          return;
        }
        throw new Error(`The sandbox refill failed: ${errorName(error)}`, {
          cause: error,
        });
      }
    },
    relay: () => relay(env),
    // Delivery reads events anyone can emit, so a CPU kill there must come after the relay.
    'webhook delivery': async () => {
      if (!record.sandbox && setting(env, 'WEBHOOK_URLS') === undefined) return;
      try {
        console.log(await deliverPending(hooks(env, strays)));
      } catch (error) {
        throw new Error(`The webhook delivery failed: ${errorName(error)}`, {
          cause: error,
        });
      }
    },
  };
  for (const [what, step] of Object.entries(steps)) {
    try {
      await step();
    } catch (error) {
      console.error(`The ${what} failed: ${errorName(error instanceof Error ? (error.cause ?? error) : error)}`);
      failures.push(error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (failures[0]) throw failures[0];
}

export const fetchPublic = (
  request: Request,
  env: Env,
  bindings: Bindings,
  record: Deployments = recorded(),
  keepAlive?: (work: Promise<unknown>) => void,
  wire: Wire = wireFor,
): Promise<Response> => servePublic(request, env, bindings, record, wire, keepAlive);

export default {
  fetch: (
    request: Request,
    env: Env & Bindings,
    ctx?: { waitUntil: (work: Promise<unknown>) => void },
  ): Promise<Response> =>
    fetchPublic(
      request,
      env,
      env,
      recorded(),
      ctx &&
        ((work) => {
          ctx.waitUntil(work);
        }),
    ),
  scheduled: (controller: { scheduledTime: number }, env: Env & Bindings): Promise<void> =>
    runScheduled(env, controller.scheduledTime),
};
