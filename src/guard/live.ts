import { StrKey, xdr } from '@stellar/stellar-sdk';
import { limit, netFetch, netLedger, NETWORKS, usdcLine, type GetFetch } from '../memos/horizon.ts';
import { readPersistent } from '../scan/entries.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { accountOf, type BurnPlan, type LiveFacts, type Route } from './check.ts';
import { parseHookData } from './hook.ts';

export interface LiveIo {
  fetch?: RpcFetch & GetFetch;
  sleep?: (ms: number) => Promise<void>;
}

function recipientOf(plan: BurnPlan, route: Route): string | undefined {
  if (route.kind === 'inflowtrace') return route.receiver;
  const parsed = parseHookData(plan.hookData);
  return parsed.ok ? accountOf(parsed.hook.recipient) : undefined;
}

export async function lookupRecipient(plan: BurnPlan, route: Route, io: LiveIo = {}): Promise<LiveFacts | undefined> {
  const { fetch: fetchFn = netFetch, sleep } = io;
  const id = recipientOf(plan, route);
  if (id === undefined) return undefined;
  const { network } = plan;
  const post: RpcFetch = (url, init) => fetchFn(url, limit(init));
  if (StrKey.isValidContract(id)) {
    if (network === 'mainnet') return { kind: 'contract', network, id, exists: 'not looked up' };
    const [instance] = await readPersistent(post, TESTNET_RPC, id, [xdr.ScVal.scvLedgerKeyContractInstance()]);
    return { kind: 'contract', network, id, exists: instance !== undefined };
  }
  if (route.kind !== 'forwarder' || !StrKey.isValidEd25519PublicKey(id)) return undefined;
  const reader = network === 'mainnet' ? NETWORKS.public : NETWORKS.testnet;
  const { ledger } = netLedger(reader, { fetch: fetchFn, ...(sleep && { sleep }) });
  const record = await ledger.account(id);
  if (record === undefined) return { kind: 'account', network, id, exists: false };
  const trustline = usdcLine(record, reader);
  return { kind: 'account', network, id, exists: true, ...(trustline && { trustline }) };
}
