import { StrKey, xdr } from '@stellar/stellar-sdk';
import { limit, netFetch, netLedger, NETWORKS, usdcLine, type GetFetch } from '../memos/horizon.ts';
import { readPersistent } from '../scan/entries.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { accountOf, checkInputs, type BurnPlan, type LiveFacts, type Route } from './check.ts';
import { parseForwarderHook } from './hook.ts';

const MAINNET_RPC = 'https://mainnet.sorobanrpc.com';

export interface LiveIo {
  fetch?: RpcFetch & GetFetch;
  sleep?: (ms: number) => Promise<void>;
}

function recipientOf(plan: BurnPlan, route: Route): string | undefined {
  if (route.kind === 'inflowtrace') return route.receiver;
  const { parsed } = parseForwarderHook(plan.hookData);
  return parsed.ok ? accountOf(parsed.hook.recipient) : undefined;
}

export async function lookupRecipient(plan: BurnPlan, route: Route, io: LiveIo = {}): Promise<LiveFacts | undefined> {
  checkInputs(plan, route);
  const { fetch: fetchFn = netFetch, sleep } = io;
  const id = recipientOf(plan, route);
  if (id === undefined) return undefined;
  const { network } = plan;
  const post: RpcFetch = (url, init) => fetchFn(url, limit(init));
  if (StrKey.isValidContract(id)) {
    const rpc = network === 'mainnet' ? MAINNET_RPC : TESTNET_RPC;
    const [instance] = await readPersistent(post, rpc, id, [xdr.ScVal.scvLedgerKeyContractInstance()]);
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
