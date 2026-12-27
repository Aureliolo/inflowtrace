import { Networks } from '@stellar/stellar-sdk/base';
import { parseUnits } from 'viem';
import { STELLAR_DECIMALS, STELLAR_USDC_ISSUER } from '../cctp.ts';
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

export interface NetIo {
  fetch?: GetFetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface Listing {
  name: string;
  domain?: string;
  tags?: string[];
}

const NET_WAITS_MS = [1000, 3000];
const TIMEOUT_MS = 10_000;

export const limit = <T extends object>(init: T): T => ({ ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });

export const netFetch = (url: string, init: RequestInit): Promise<Response> => fetch(url, init);

export const NETWORKS = {
  public: {
    url: 'https://horizon.stellar.org',
    usdcIssuer: STELLAR_USDC_ISSUER.mainnet,
    directory: 'https://api.stellar.expert/explorer/directory/',
  },
  testnet: {
    url: 'https://horizon-testnet.stellar.org',
    usdcIssuer: STELLAR_USDC_ISSUER.testnet,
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

export interface Unchecked {
  readonly kind: 'otherAsset' | 'under1' | 'contract' | 'hashOrReturnMemo';
  readonly time: string;
  readonly sender: string | undefined;
  readonly amount: bigint;
  readonly asset: string;
  readonly issuer: string | undefined;
  readonly hash: string;
}

interface Asset {
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
}

interface Change extends Asset {
  from?: string;
  to?: string;
  amount: string;
  destination_muxed_id?: string;
}

export interface Operation extends Asset {
  paging_token: string;
  type: string;
  transaction_successful: boolean;
  created_at: string;
  transaction_hash: string;
  account?: string;
  from?: string;
  to?: string;
  into?: string;
  from_muxed?: string;
  to_muxed?: string;
  amount?: string;
  asset_balance_changes?: Change[] | null;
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

export interface Offer {
  id: string;
  asset: string;
  amount: string;
  last_modified_time: string;
}

export interface Done {
  paging_token: string;
  type: string;
  transaction_successful: boolean;
  created_at: string;
  transaction_hash: string;
  source_account: string;
  balance_id?: string;
  asset?: string;
  amount?: string;
  transaction?: { memo_type: string; memo?: string };
}

const PAGE = 200;
const PACE_MS = 1000;
const WAITS_MS = [5000, 15_000, 60_000];
const FEW_PAGES = 3;
const PROGRESS_EVERY = 5;
export const PAYMENT_TYPES = new Set(['payment', 'path_payment_strict_send', 'path_payment_strict_receive']);

export function assetOf(op: Asset, network: Network): Payment['asset'] | undefined {
  if (op.asset_type === 'native') return 'XLM';
  return op.asset_code === 'USDC' && op.asset_issuer === network.usdcIssuer ? 'USDC' : undefined;
}

export function memoOf({ transaction: { memo_type: type, memo = '' } }: Operation): string | null {
  return (type === 'text' || type === 'id') && memo !== '' ? memo : null;
}

export function depositOf(op: Operation, account: string, network: Network, least = UNIT): Payment | undefined {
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
  if (amount < least || type === 'hash' || type === 'return') return undefined;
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

function uncheckedOf(op: Operation, account: string, network: Network): Unchecked[] {
  if (!op.transaction_successful) return [];
  const contract = op.type === 'invoke_host_function';
  let moved: readonly Change[] = [];
  if (contract) moved = (op.asset_balance_changes ?? []).filter((change) => change.destination_muxed_id === undefined);
  else if (PAYMENT_TYPES.has(op.type) && op.to_muxed === undefined && op.amount !== undefined)
    moved = [{ ...op, amount: op.amount }];
  const { memo_type: type } = op.transaction;
  const hashed = type === 'hash' || type === 'return';
  if (!hashed && memoOf(op) !== null) return [];
  return moved.flatMap((change) => {
    if (change.to !== account || change.from === account) return [];
    const known = assetOf(change, network);
    const amount = parseUnits(change.amount, STELLAR_DECIMALS);
    let kind: Unchecked['kind'];
    if (hashed) kind = 'hashOrReturnMemo';
    else if (contract) kind = 'contract';
    else if (known === undefined) kind = 'otherAsset';
    else if (amount < UNIT) kind = 'under1';
    else return [];
    return {
      kind,
      time: op.created_at,
      sender: change.from,
      amount,
      asset: known ?? change.asset_code ?? '',
      issuer: known === undefined ? change.asset_issuer : undefined,
      hash: op.transaction_hash,
    };
  });
}

export const beforeHistory = (from: string | undefined): string =>
  `Horizon keeps payments only ${from === undefined ? 'for a limited time' : `from ${from}`}, so this window cannot be read.`;

export class BeforeHistory extends RangeError {
  readonly from: string | undefined;

  constructor(from: string | undefined) {
    super(beforeHistory(from));
    this.from = from;
  }
}

export function horizon(
  network: Network,
  io: HorizonIo,
  { paceMs = PACE_MS, waitsMs = WAITS_MS }: { paceMs?: number; waitsMs?: readonly number[] } = {},
) {
  let asked = Number.NEGATIVE_INFINITY;

  async function get(path: string, gone?: () => Promise<never>): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      const pause = asked + paceMs - io.now().getTime();
      if (pause > 0) await io.sleep(pause);
      asked = io.now().getTime();
      let failure: string;
      try {
        const response = await io.fetch(network.url + path, { method: 'GET', headers: {} });
        if (response.ok) return await response.json();
        if (response.status === 410 && gone) return await gone();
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

  async function historyStart(): Promise<string | undefined> {
    const first = (await get('/ledgers?order=asc&limit=1')) as
      { _embedded: { records: { closed_at?: string }[] } } | undefined;
    return first?._embedded.records[0]?.closed_at;
  }

  async function unreadable(): Promise<never> {
    throw new BeforeHistory(await historyStart());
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
    { cursor, since = '', maxPages = Number.POSITIVE_INFINITY, onPage, least }: ReadOptions,
  ): Promise<Read | undefined> {
    const found: Payment[] = [];
    const left: Unchecked[] = [];
    let next = cursor;
    let oldest: Operation | undefined;
    for (let page = 1; page <= maxPages; page += 1) {
      const body = (await get(
        `/accounts/${of}/payments?order=desc&limit=${String(PAGE)}&join=transactions` +
          (next === undefined ? '' : `&cursor=${String(next)}`),
        of === to ? unreadable : undefined,
      )) as { _embedded: { records: Operation[] } } | undefined;
      if (body === undefined) return undefined;
      const { records } = body._embedded;
      const before = found.length;
      const leftBefore = left.length;
      for (const op of records) {
        if (op.created_at < since) break;
        const deposit = depositOf(op, to, network, least);
        if (deposit) found.push(deposit);
        else left.push(...uncheckedOf(op, to, network));
      }
      const last = records.at(-1);
      oldest = last ?? oldest;
      onPage?.(found.slice(before).reverse(), oldest?.created_at, left.slice(leftBefore));
      if (records.length < PAGE || last === undefined || last.created_at < since) break;
      next = BigInt(last.paging_token);
      if (page > FEW_PAGES && page % PROGRESS_EVERY === 0)
        io.say(`Read ${String(page)} pages of ${of}, back to ${last.created_at}.`);
    }
    // Horizon keeps about a year, so pages that run out may stop short of the account's start.
    const opened = oldest?.type === 'create_account' && oldest.account === of;
    return { payments: found.reverse(), left, opened, oldestAt: oldest?.created_at };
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

  async function openOffers(claimant: string, sponsor: string): Promise<Offer[]> {
    const body = (await get(
      `/claimable_balances?claimant=${claimant}&sponsor=${sponsor}&order=desc&limit=${String(PAGE)}`,
    )) as { _embedded: { records: Offer[] } } | undefined;
    const offers = body?._embedded.records;
    if (!offers?.every((offer) => typeof offer.last_modified_time === 'string'))
      throw new Error('Horizon gave no list of open offers.');
    return offers;
  }

  async function done(path: string): Promise<Done[]> {
    const body = (await get(path)) as { _embedded: { records: Done[] } } | undefined;
    if (body === undefined) throw new Error('Horizon gave no list of operations.');
    return body._embedded.records;
  }

  const operations = (id: string): Promise<Done[]> =>
    done(`/accounts/${id}/operations?order=desc&limit=${String(PAGE)}`);
  const balanceOperations = (id: string): Promise<Done[]> =>
    done(`/claimable_balances/${id}/operations?order=asc&limit=${String(PAGE)}&join=transactions`);

  return {
    historyStart,
    cursorAt,
    deposits,
    account,
    recent,
    paymentsIn,
    openOffers,
    operations,
    balanceOperations,
  };
}

export function netLedger(network: Network, { fetch: fetchFn = netFetch, sleep }: NetIo = {}) {
  const io: HorizonIo = {
    fetch: (url, init) => fetchFn(url, limit(init)),
    now: () => new Date(),
    sleep: sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    say: () => undefined,
  };
  return { io, ledger: horizon(network, io, { waitsMs: NET_WAITS_MS }) };
}

export async function listingOf(fetch: GetFetch, directory: string, id: string): Promise<Listing | undefined> {
  const response = await fetch(directory + id, { method: 'GET', headers: {} });
  if (response.status === 404) return undefined;
  const body = response.ok ? ((await response.json()) as Listing | null) : null;
  if (body === null) throw new Error('StellarExpert did not answer.');
  return body;
}

export const asksForMemo = ({ data }: AccountRecord): boolean => data['config.memo_required'] === btoa('1');

export function usdcLine({ balances }: AccountRecord, network: Network) {
  const line = balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === network.usdcIssuer);
  if (line === undefined) return undefined;
  const units = (value = ''): bigint => parseUnits(value, STELLAR_DECIMALS);
  const room = units(line.limit) - units(line.balance) - units(line.buying_liabilities);
  return { authorized: line.is_authorized === true, room };
}

interface ReadOptions {
  cursor: bigint | undefined;
  since?: string;
  maxPages?: number;
  least?: bigint;
  onPage?: (payments: Payment[], oldestAt: string | undefined, left: Unchecked[]) => void;
}

interface Read {
  payments: Payment[];
  left: Unchecked[];
  opened: boolean;
  oldestAt: string | undefined;
}
