import { Keypair, Networks, rpc } from '@stellar/stellar-sdk';
import type { StrayItem } from '../demo/page.ts';
import { createSettler } from '../refund/stellar.ts';
import { setting } from '../stellar-cli.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { actionsOf, perform, type Outcome } from '../web/actions.ts';
import type { WebConfig } from '../web/config.ts';
import { openSandboxStrays, sandboxConfig } from '../web/sandbox-model.ts';
import sandboxKey from '../../docs/sandbox-approver.json' with { type: 'json' };

export const STALE_SECONDS = 3600;
export const MAX_EXPIRED = 2;
export const LOOKBACK_LEDGERS = 17_280;

export interface ExpireDeps {
  strays: () => Promise<StrayItem[]>;
  refund: (item: StrayItem) => Promise<Outcome>;
}

export async function expireStale(deps: ExpireDeps, nowSeconds: number): Promise<string> {
  const stale = (await deps.strays())
    .filter((item) => item.deposit.ledgerTime <= nowSeconds - STALE_SECONDS && actionsOf(item).some((a) => a.kind === 'refund'))
    .sort((x, y) => x.deposit.ledgerTime - y.deposit.ledgerTime)
    .slice(0, MAX_EXPIRED);
  let refunded = 0;
  for (const item of stale) if ((await deps.refund(item)).ok) refunded += 1;
  return `Sandbox expiry: refunded ${String(refunded)} of ${String(stale.length)} unmatched deposits older than an hour.`;
}

export function liveExpire(config: WebConfig, env: Record<string, string | undefined> = {}, fetchFn: RpcFetch = (url, init) => fetch(url, init)): ExpireDeps {
  const sandbox = sandboxConfig(config);
  if (!sandbox) throw new Error('No sandbox is recorded.');
  const rpcUrl = setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC;
  const settler = createSettler({ server: new rpc.Server(rpcUrl), signer: Keypair.fromSecret(sandboxKey.secret), networkPassphrase: Networks.TESTNET, treasury: sandbox.deployments.treasury.id });
  return {
    strays: async () => (await openSandboxStrays(fetchFn, config, undefined, { rpcUrl, lookback: LOOKBACK_LEDGERS }))?.strays ?? [],
    refund: (item) => perform({ kind: 'refund' }, item, settler),
  };
}
