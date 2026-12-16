import deployments from '../../docs/deployments.json' with { type: 'json' };
import { parseDeployments } from '../deploy/record.ts';
import { watch, type WatchDeps } from '../watch/watch.ts';
import { receiveAttested } from '../live/commands.ts';
import { stellarAccess, watchWiring, type WatchWiring } from '../watch/wiring.ts';
import { CHAINS, type ChainName } from '../burn/chains.ts';

/** Secrets are set with wrangler secret put. The RPC settings are optional. */
export interface Env extends Record<string, string | undefined> {
  EVM_PRIVATE_KEY: string;
  STELLAR_SECRET_KEY: string;
  STELLAR_RPC_URL?: string;
  EVM_RPC_URL_ETHEREUM_SEPOLIA?: string;
  EVM_RPC_URL_BASE_SEPOLIA?: string;
}

type Wire = (env: Env) => WatchWiring;

const wireFor: Wire = (env) => {
  const record = parseDeployments(JSON.stringify(deployments));
  return watchWiring(env, () => record, stellarAccess(env, () => env.STELLAR_SECRET_KEY));
};

/** Blocks read back on each run, as a multiple of a chain's first-run window. About half an hour, so a few failed runs in a row lose no burn. */
const LOOKBACK = 3n;

/**
 * One pass of `watch --once` with no saved state. Each run reads the recent blocks of every chain, and a burn already received is
 * skipped by the receiver itself, so a burn seen twice moves nothing twice. The window is longer than the cron period.
 */
export async function relayOnce(env: Env, wire: Wire = wireFor): Promise<void> {
  const wiring = wire(env);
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
  const problems = await watch(deps, { once: true, intervalMs: 0, fromBlock });
  if (problems > 0) throw new Error(`The relayer met ${String(problems)} problem${problems === 1 ? '' : 's'}. See the log lines above.`);
}

export default {
  scheduled: (_controller: unknown, env: Env): Promise<void> => relayOnce(env),
};
