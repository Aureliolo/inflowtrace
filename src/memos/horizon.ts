import { Networks } from '@stellar/stellar-sdk/base';
import { parseUnits } from 'viem';
import { STELLAR_DECIMALS, USDC_ASSET } from '../burn/chains.ts';
import { UNIT } from '../recovery/usdc.ts';
import { messageOf } from '../result.ts';

export type GetFetch = (
  url: string,
  init: { method: 'GET'; headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface HorizonIo {
  fetch: GetFetch;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  say: (line: string) => void;
}

export const NETWORKS = {
  public: {
    url: 'https://horizon.stellar.org',
    usdcIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    directory: 'https://api.stellar.expert/explorer/directory/',
  },
  testnet: {
    url: 'https://horizon-testnet.stellar.org',
    usdcIssuer: USDC_ASSET.slice('USDC:'.length),
    passphrase: Networks.TESTNET,
  },
} as const;

export type Network = (typeof NETWORKS)[keyof typeof NETWORKS];

export interface Payment {
  readonly token: bigint;
  readonly time: string;
  readonly sender: string;
  readonly amount: bigint;
  readonly asset: 'XLM' | 'USDC';
  readonly memo: string | null;
  readonly hash: string;
}

export interface Operation {
  paging_token: string;
  type: string;
  transaction_successful: boolean;
  created_at: string;
  transaction_hash: string;
  account?: string;
  from?: string;
  to?: string;
  from_muxed?: string;
  to_muxed?: string;
  amount?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  transaction: { memo_type: string; memo?: string };
}

export interface AccountRecord {
  sequence: string;
  data: Record<string, string>;
  balances: {
    balance: string;
    limit?: string;
    buying_liabilities?: string;
    asset_code?: string;
    asset_issuer?: string;
    is_authorized?: boolean;
  }[];
}

export const PAGE = 200;
const PACE_MS = 1000;
const WAITS_MS = [5000, 15_000, 60_000];
const FEW_PAGES = 3;
const PROGRESS_EVERY = 5;
export const PAYMENT_TYPES = new Set(['payment', 'path_payment_strict_send', 'path_payment_strict_receive']);

export function assetOf(op: Operation, network: Network): Payment['asset'] | undefined {
  if (op.asset_type === 'native') return 'XLM';
  return op.asset_code === 'USDC' && op.asset_issuer === network.usdcIssuer ? 'USDC' : undefined;
}

export function memoOf({ transaction: { memo_type: type, memo = '' } }: Operation): string | null {
  return (type === 'text' || type === 'id') && memo !== '' ? memo : null;
}

export function depositOf(op: Operation, account: string, network: Network): Payment | undefined {
  if (
    !op.transaction_successful ||
    !PAYMENT_TYPES.has(op.type) ||
    op.to !== account ||
    op.from === account ||
    op.to_muxed !== undefined
  )
    return undefined;
  const asset = assetOf(op, network);
  if (asset === undefined || op.from === undefined || op.amount === undefined) return undefined;
  const amount = parseUnits(op.amount, STELLAR_DECIMALS);
  const { memo_type: type } = op.transaction;
  if (amount < UNIT || type === 'hash' || type === 'return') return undefined;
  return {
    token: BigInt(op.paging_token),
    time: op.created_at,
    sender: op.from,
    amount,
    asset,
    memo: memoOf(op),
    hash: op.transaction_hash,
  };
}

export function horizon(
  network: Network,
  io: HorizonIo,
  { paceMs = PACE_MS, waitsMs = WAITS_MS }: { paceMs?: number; waitsMs?: readonly number[] } = {},
) {
  let asked = Number.NEGATIVE_INFINITY;

  async function get(path: string): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      const pause = asked + paceMs - io.now().getTime();
      if (pause > 0) await io.sleep(pause);
      asked = io.now().getTime();
      let failure: string;
      try {
        const response = await io.fetch(network.url + path, { method: 'GET', headers: {} });
        if (response.ok) return await response.json();
        if (response.status === 404 || response.status === 410) return undefined;
        if (response.status !== 429 && response.status < 500)
          throw new RangeError(`Horizon answered ${String(response.status)} to ${path}.`);
        failure = `it answered ${String(response.status)}`;
      } catch (error) {
        if (error instanceof RangeError) throw error;
        failure = messageOf(error);
      }
      const wait = waitsMs[attempt];
      if (wait === undefined)
        throw new Error(`Horizon gave no answer after ${String(attempt + 1)} tries, ${failure}. Try again later.`);
      await io.sleep(wait);
    }
  }

  async function cursorAt(time: string): Promise<bigint | undefined> {
    const latest = (await get('/ledgers?order=desc&limit=1')) as {
      _embedded: { records: { sequence: number; closed_at: string }[] };
    };
    const [newest] = latest._embedded.records;
    if (newest === undefined || newest.closed_at < time) return undefined;
    let low = 1;
    let high = newest.sequence;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const ledger = (await get(`/ledgers/${String(middle)}`)) as { closed_at: string } | undefined;
      if (ledger === undefined || ledger.closed_at < time) low = middle + 1;
      else high = middle;
    }
    return BigInt(low) << 32n;
  }

  async function deposits(
    of: string,
    to: string,
    { cursor, since = '', maxPages = Number.POSITIVE_INFINITY, onPage }: ReadOptions,
  ): Promise<Read | undefined> {
    const found: Payment[] = [];
    let next = cursor;
    let oldest: Operation | undefined;
    for (let page = 1; page <= maxPages; page += 1) {
      const body = (await get(
        `/accounts/${of}/payments?order=desc&limit=${String(PAGE)}&join=transactions` +
          (next === undefined ? '' : `&cursor=${String(next)}`),
      )) as { _embedded: { records: Operation[] } } | undefined;
      if (body === undefined) return undefined;
      const { records } = body._embedded;
      const before = found.length;
      for (const op of records) {
        if (op.created_at < since) break;
        const deposit = depositOf(op, to, network);
        if (deposit) found.push(deposit);
      }
      const last = records.at(-1);
      oldest = last ?? oldest;
      onPage?.(found.slice(before).reverse(), oldest?.created_at);
      if (records.length < PAGE || last === undefined || last.created_at < since) break;
      next = BigInt(last.paging_token);
      if (page > FEW_PAGES && page % PROGRESS_EVERY === 0)
        io.say(`Read ${String(page)} pages of ${of}, back to ${last.created_at}.`);
    }
    // Horizon keeps about a year, so pages that run out may stop short of the account's start.
    const opened = oldest?.type === 'create_account' && oldest.account === of;
    return { payments: found.reverse(), opened, oldestAt: oldest?.created_at };
  }

  async function records(path: string): Promise<Operation[] | undefined> {
    const body = (await get(path)) as { _embedded: { records: Operation[] } } | undefined;
    return body?._embedded.records;
  }

  const account = async (id: string): Promise<AccountRecord | undefined> =>
    (await get(`/accounts/${id}`)) as AccountRecord | undefined;
  const recent = (id: string): Promise<Operation[] | undefined> =>
    records(`/accounts/${id}/payments?order=desc&limit=${String(PAGE)}&join=transactions`);
  const paymentsIn = (hash: string): Promise<Operation[] | undefined> =>
    records(`/transactions/${hash}/payments?limit=${String(PAGE)}&join=transactions`);

  return { cursorAt, deposits, account, recent, paymentsIn };
}

interface ReadOptions {
  cursor: bigint | undefined;
  since?: string;
  maxPages?: number;
  onPage?: (payments: Payment[], oldestAt: string | undefined) => void;
}

interface Read {
  payments: Payment[];
  opened: boolean;
  oldestAt: string | undefined;
}
