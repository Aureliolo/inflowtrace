import { StrKey, xdr } from '@stellar/stellar-sdk';
import { parseUnits } from 'viem';
import { STELLAR_DECIMALS } from '../cctp.ts';
import { horizon, NETWORKS, type GetFetch } from '../memos/horizon.ts';
import { readPersistent } from '../scan/entries.ts';
import { TESTNET_RPC, type RpcFetch } from '../scan/rpc.ts';
import { accountOf, type BurnPlan, type LiveFacts, type Route } from './check.ts';
import { parseHookData } from './hook.ts';

const WAITS_MS = [1000, 3000];
const TIMEOUT_MS = 10_000;

export const limit = <T extends object>(init: T): T => ({ ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });

export interface LiveIo {
  fetch?: RpcFetch & GetFetch;
  sleep?: (ms: number) => Promise<void>;
}

export const netFetch = (url: string, init: RequestInit): Promise<Response> => fetch(url, init);

function recipientOf(plan: BurnPlan, route: Route): string | undefined {
  if (route.kind === 'inflowtrace') return route.receiver;
  const parsed = parseHookData(plan.hookData);
  return parsed.ok ? accountOf(parsed.hook.recipient) : undefined;
}

export async function lookupRecipient(plan: BurnPlan, route: Route, io: LiveIo = {}): Promise<LiveFacts | undefined> {
  const { fetch: fetchFn = netFetch, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } =
    io;
  const id = recipientOf(plan, route);
  if (id === undefined) return undefined;
  const { network } = plan;
  const post: RpcFetch = (url, init) => fetchFn(url, limit(init));
  const get: GetFetch = (url, init) => fetchFn(url, limit(init));
  if (StrKey.isValidContract(id)) {
    if (network === 'mainnet') return { kind: 'contract', network, id, exists: 'not looked up' };
    const [instance] = await readPersistent(post, TESTNET_RPC, id, [xdr.ScVal.scvLedgerKeyContractInstance()]);
    return { kind: 'contract', network, id, exists: instance !== undefined };
  }
  if (route.kind !== 'forwarder' || !StrKey.isValidEd25519PublicKey(id)) return undefined;
  const reader = network === 'mainnet' ? NETWORKS.public : NETWORKS.testnet;
  const ledger = horizon(
    reader,
    { fetch: get, sleep, now: () => new Date(), say: () => undefined },
    { waitsMs: WAITS_MS },
  );
  const record = await ledger.account(id);
  if (record === undefined) return { kind: 'account', network, id, exists: false };
  const line = record.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === reader.usdcIssuer);
  if (line === undefined) return { kind: 'account', network, id, exists: true };
  const units = (value = ''): bigint => parseUnits(value, STELLAR_DECIMALS);
  const room = units(line.limit) - units(line.balance) - units(line.buying_liabilities);
  return { kind: 'account', network, id, exists: true, trustline: { authorized: line.is_authorized === true, room } };
}
