import { Keypair, Networks, rpc } from '@stellar/stellar-sdk';
import type { StrayItem } from '../desk/html.ts';
import { createSettler, RECORDED } from '../refund/stellar.ts';
import { setting } from '../stellar-cli.ts';
import { liveSettler, repeats } from './settle.ts';
import { TESTNET_RPC } from '../scan/rpc.ts';
import { actionsOf, perform, type Outcome } from '../web/actions.ts';
import { limitOf } from '../web/approvals.ts';
import type { WebConfig } from '../web/config.ts';
import { isExample, isOpenCard, sandboxConfig } from '../web/sandbox-model.ts';
import type { SharedStrays } from './strays.ts';

export const STALE_SECONDS = 3600;
export const MAX_EXPIRED = 2;
// The RPC forgets a deposit after about seven days.
export const EXAMPLE_STALE_SECONDS = 5 * 86_400;

export interface ExpireDeps {
  strays: () => Promise<StrayItem[]>;
  refund: (item: StrayItem) => Promise<Outcome>;
  limit?: string | undefined;
}

export async function expireStale(deps: ExpireDeps, nowSeconds: number): Promise<string> {
  const open = (await deps.strays()).filter(isOpenCard).sort((x, y) => x.deposit.ledgerTime - y.deposit.ledgerTime);
  const example = open.findLast((item) => isExample(item, deps.limit));
  const isStale = (item: StrayItem, index: number): boolean => {
    const age = nowSeconds - item.deposit.ledgerTime;
    if (item === example) return age >= EXAMPLE_STALE_SECONDS;
    return index < open.length - 1 && age >= STALE_SECONDS;
  };
  const stale = open.filter((item, index) => isStale(item, index) && actionsOf(item).some((a) => a.kind === 'refund'));
  let tried = 0;
  let waiting = 0;
  let refunded = 0;
  for (const item of stale) {
    if (tried === MAX_EXPIRED) break;
    const outcome = await deps.refund(item);
    if (!outcome.ok && outcome.kind === 'recorded') waiting += 1;
    else tried += 1;
    if (outcome.ok) refunded += 1;
    else if (outcome.unanswered) {
      console.log('Sandbox expiry: a refund has no known result yet, so this run sends no more.');
      break;
    }
  }
  const due = Math.max(tried + waiting, Math.min(stale.length, MAX_EXPIRED));
  return `Sandbox expiry: refunded ${String(refunded)} of ${String(due)} unmatched deposits older than an hour.`;
}

export function liveExpire(
  config: WebConfig,
  env: Record<string, string | undefined>,
  strays: SharedStrays,
): ExpireDeps {
  const sandbox = sandboxConfig(config);
  if (!sandbox) throw new Error('No sandbox is recorded.');
  const secret = setting(env, 'TEST_MODE_APPROVER_SECRET');
  if (secret === undefined) throw new Error('TEST_MODE_APPROVER_SECRET is not set.');
  const signer = Keypair.fromSecret(secret);
  const settler = createSettler({
    server: new rpc.Server(setting(env, 'STELLAR_RPC_URL') ?? TESTNET_RPC),
    signer,
    networkPassphrase: Networks.TESTNET,
    treasury: sandbox.deployments.treasury.id,
  });
  const settlers = liveSettler(env, sandbox.deployments.treasury.id, sandbox.deployments.pqApprover);
  return {
    limit: limitOf(sandbox.deployments),
    strays: strays.list,
    refund: async (item) => {
      let outcome: Outcome = repeats(item, signer.publicKey(), { kind: 'refund' })
        ? { ok: false, kind: 'recorded', message: RECORDED }
        : await perform({ kind: 'refund' }, item, settler);
      if (!outcome.ok && outcome.kind === 'recorded') {
        const second = settlers(item, true);
        if (second && !repeats(item, second.approver, { kind: 'refund' }))
          outcome = await perform({ kind: 'refund' }, item, second);
      }
      if (outcome.ok) strays.settled(item.deposit.txHash);
      return outcome;
    },
  };
}
