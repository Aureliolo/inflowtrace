import deployments from '../../docs/deployments.json' with { type: 'json' };
import customersJson from '../../test/fixtures/demo/customers.json' with { type: 'json' };
import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { parseConfig } from '../web/config.ts';
import { liveRefill, refillSandbox, type RefillDeps } from './refill.ts';
import { watch, type WatchDeps } from '../watch/watch.ts';
import { receiveAttested } from '../live/commands.ts';
import { stellarAccess, watchWiring, type WatchWiring } from '../watch/wiring.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { namespaceGate, SendGateObject, type GateNamespace } from './send-lock.ts';
import { handleTestPayment, liveTestPayment, TEST_PATH, type TestPaymentDeps } from './test-payment.ts';

export { SendGateObject };

export interface Env extends Record<string, string | undefined> {
  EVM_PRIVATE_KEY: string;
  STELLAR_SECRET_KEY: string;
  STELLAR_RPC_URL?: string;
  EVM_RPC_URL_ETHEREUM_SEPOLIA?: string;
  EVM_RPC_URL_BASE_SEPOLIA?: string;
}

export interface Bindings {
  SEND_GATE: GateNamespace;
  TEST_PAYMENT_LIMIT: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
}

type Wire = (env: Env, target: Deployments) => WatchWiring;

const recorded = (): Deployments => parseDeployments(JSON.stringify(deployments));

const wireFor: Wire = (env, target) => watchWiring(env, () => target, stellarAccess(env, () => env.STELLAR_SECRET_KEY));

const LOOKBACK = 3n;
const LOG_RANGE = { 'base-sepolia': 2000n } as const;

export async function relayOnce(env: Env, wire: Wire = wireFor, record: Deployments = recorded()): Promise<void> {
  let problems = 0;
  for (const target of [record, ...(record.sandbox ? [record.sandbox] : [])]) problems += await relayTarget(wire(env, target));
  if (problems > 0) throw new Error(`The relayer met ${String(problems)} problem${problems === 1 ? '' : 's'}. See the log lines above.`);
}

async function relayTarget(wiring: WatchWiring): Promise<number> {
  const client = wiring.receiveClient();
  const sweeps = wiring.depositSweeps();
  const chains = Object.keys(CHAINS) as ChainName[];
  const readers = Object.fromEntries(chains.map((chain) => [chain, wiring.burnReader(chain)])) as WatchDeps['readers'];
  const fromBlock = Object.fromEntries(
    await Promise.all(
      chains.map(async (chain) => {
        const back = CHAINS[chain].recentBlocks * LOOKBACK;
        const head = await readers[chain].head();
        return [chain, head > back ? head - back : 0n] as const;
      }),
    ),
  );
  const deps: WatchDeps = {
    readers,
    attestOnce: wiring.attestOnce,
    receive: (attestation) => receiveAttested(client, attestation),
    load: () => ({}),
    save: () => undefined,
    say: (line) => {
      console.log(line);
    },
    ...(sweeps && { deposits: sweeps }),
    sleep: () => Promise.resolve(),
    now: () => Date.now(),
  };
  return watch(deps, { once: true, intervalMs: 0, fromBlock, logRange: LOG_RANGE });
}

export async function runScheduled(
  env: Env,
  scheduledTime: number,
  record: Deployments = recorded(),
  relay: (env: Env) => Promise<void> = (e) => relayOnce(e, wireFor, record),
  refill: (env: Env) => RefillDeps = (e) => liveRefill(e, parseConfig(JSON.stringify(record), JSON.stringify(customersJson))),
): Promise<void> {
  const failures: Error[] = [];
  const steps = [
    () => relay(env),
    async () => {
      const { sandbox } = record;
      if (sandbox) console.log(await refillSandbox(refill(env), sandbox.receiver.id, scheduledTime));
    },
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (failures[0]) throw failures[0];
}

export function fetchTestPayment(request: Request, env: Env, bindings: Bindings, record: Deployments = recorded()): Promise<Response> {
  const { sandbox } = record;
  if (!sandbox || new URL(request.url).pathname !== TEST_PATH) return Promise.resolve(new Response('Not found.', { status: 404 }));
  const live = (): TestPaymentDeps => liveTestPayment(env, parseConfig(JSON.stringify(record), JSON.stringify(customersJson)));
  return handleTestPayment(request, live, {
    receiver: sandbox.receiver.id,
    issued: (sandbox.customerIds ?? []).map(BigInt),
    gate: namespaceGate(bindings.SEND_GATE),
    allow: async (key) => (await bindings.TEST_PAYMENT_LIMIT.limit({ key })).success,
  });
}

export default {
  fetch: (request: Request, env: Env & Bindings): Promise<Response> => fetchTestPayment(request, env, env),
  scheduled: (controller: { scheduledTime: number }, env: Env): Promise<void> => runScheduled(env, controller.scheduledTime),
};
