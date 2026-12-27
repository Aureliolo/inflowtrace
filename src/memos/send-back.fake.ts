import { StrKey } from '@stellar/stellar-sdk/base';
import { NETWORKS, type AccountRecord, type Done, type GetFetch, type HorizonIo, type Operation } from './horizon.ts';

export const address = (seed: number): string => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, seed));
export const [POOL, SENDER, OTHER] = [1, 2, 3].map(address) as [string, string, string];
export const HASH = 'ab'.repeat(32);
export const HASH_BASE64 = Buffer.from(HASH, 'hex').toString('base64');

export interface Sent {
  from?: string;
  to?: string;
  amount?: string;
  day?: number;
  memo?: string;
  memoType?: string;
  muxed?: string;
  asset?: 'USDC';
  tx?: string;
  type?: 'invoke_host_function' | 'account_merge';
}

export const DEPOSIT: Sent = { tx: HASH };

export const record = (balances: AccountRecord['balances'] = [], data: Record<string, string> = {}): AccountRecord => ({
  sequence: '100',
  data,
  balances,
});

export interface Open {
  amount?: string;
  asset?: 'USDC';
  day?: number;
  from?: string;
  to?: string;
}

export const BALANCE = '0'.repeat(8) + 'cd'.repeat(32);

const balance = ({ amount = '5.0000000', asset, day = 21 }: Open) => ({
  id: BALANCE,
  asset: asset === undefined ? 'native' : `USDC:${NETWORKS.public.usdcIssuer}`,
  amount,
  last_modified_time: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`,
});

export interface Claimed {
  by?: 'business';
  memo?: string;
  asset?: 'USDC' | 'JUNK';
  amount?: string;
  from?: string;
  made?: number;
}

export const CLAIM_TX = 'claim0';

function claimedOps({ by, memo, asset, amount = '5.0000000', from = POOL, made = 21 }: Claimed, index: number): Done[] {
  const at = (step: number, day: number) => ({
    paging_token: String((BigInt(day) << 32n) + BigInt(100 + 2 * index + step)),
    transaction_successful: true,
    created_at: `2026-12-${String(day).padStart(2, '0')}T1${String(step)}:00:00Z`,
  });
  const balance_id = `${'0'.repeat(8)}${String(index).repeat(64)}`;
  return [
    {
      ...at(0, made),
      type: 'create_claimable_balance',
      transaction_hash: `offer${String(index)}`,
      source_account: from,
      asset: asset === undefined ? 'native' : `${asset}:${NETWORKS.public.usdcIssuer}`,
      amount,
      transaction: memo === undefined ? { memo_type: 'none' } : { memo_type: 'return', memo },
    },
    {
      ...at(1, 21),
      type: 'claim_claimable_balance',
      transaction_hash: `claim${String(index)}`,
      source_account: by === 'business' ? from : SENDER,
      balance_id,
      transaction: { memo_type: 'none' },
    },
  ];
}

export interface World {
  sent: Sent[];
  claimed: Claimed[];
  offers: Open[];
  accounts: Partial<Record<string, AccountRecord>>;
  directory: { status: number; body: object | null };
  pooledListing?: { status: number; body: object };
  failing: { part: string; status: number } | undefined;
}

function operation(sent: Sent, index: number): Operation {
  const { from = SENDER, to = POOL, amount = '5.0000000', day = 20, memo, memoType, muxed, asset, tx, type } = sent;
  const made: Operation = {
    paging_token: String((BigInt(day) << 32n) + BigInt(index)),
    type: 'payment',
    transaction_successful: true,
    created_at: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`,
    transaction_hash: tx ?? `tx${String(index)}`,
    from,
    to,
    ...(muxed !== undefined && { from_muxed: muxed }),
    amount,
    ...(asset === undefined
      ? { asset_type: 'native' }
      : { asset_type: 'credit_alphanum4', asset_code: asset, asset_issuer: NETWORKS.public.usdcIssuer }),
    transaction: {
      memo_type: memoType ?? (memo === undefined ? 'none' : 'text'),
      ...(memo !== undefined && { memo }),
    },
  };
  if (type === undefined) return made;
  const { paging_token, transaction_successful, created_at, transaction_hash, transaction } = made;
  const moved = type === 'account_merge' ? { account: from, into: to } : { asset_balance_changes: [{ to, amount }] };
  return { paging_token, type, transaction_successful, created_at, transaction_hash, transaction, ...moved };
}

export const answer = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body) });

export function paymentsPage<T extends Pick<Operation, 'from' | 'to' | 'paging_token'>>(
  ops: readonly T[],
  id: string | undefined,
  searchParams: URLSearchParams,
) {
  const cursor = searchParams.get('cursor');
  return ops
    .filter((op) => (op.from === id || op.to === id) && (cursor === null || BigInt(op.paging_token) < BigInt(cursor)))
    .sort((a, b) => Number(BigInt(b.paging_token) - BigInt(a.paging_token)))
    .slice(0, 200);
}

export function fakeWorld(changes: Partial<World> = {}) {
  const world: World = {
    sent: [DEPOSIT],
    offers: [],
    claimed: [],
    accounts: { [POOL]: record(), [SENDER]: record() },
    directory: { status: 404, body: {} },
    failing: undefined,
    ...changes,
  };
  const urls: string[] = [];
  const found = (records: Operation[]) => answer({ _embedded: { records } });
  const fetch: GetFetch = (url) => {
    urls.push(url);
    if (world.failing && url.includes(world.failing.part)) {
      if (world.failing.status === 0) return Promise.reject(new TypeError('Failed to fetch'));
      return answer({}, world.failing.status);
    }
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname === 'api.stellar.expert') {
      const listed = (pathname.endsWith(POOL) ? world.pooledListing : undefined) ?? world.directory;
      return answer(listed.body, listed.status);
    }
    const [, root, id = '', part] = pathname.split('/');
    const balances = world.claimed.map(claimedOps);
    if (part === 'operations') {
      const records =
        root === 'accounts'
          ? balances.flat().filter((op) => id === SENDER || id === op.source_account)
          : (balances.find(([, claim]) => claim?.balance_id === id) ?? []);
      return answer({ _embedded: { records } });
    }
    if (root === 'claimable_balances') {
      const open = world.offers.filter(
        ({ from = POOL, to = SENDER }) => from === searchParams.get('sponsor') && to === searchParams.get('claimant'),
      );
      return answer({ _embedded: { records: open.map(balance) } });
    }
    const ops = world.sent.map(operation);
    if (root === 'transactions') return found(ops.filter((op) => op.transaction_hash === id));
    if (part === undefined) {
      const account = world.accounts[id];
      return account ? answer(account) : answer({}, 404);
    }
    return found(paymentsPage(ops, id, searchParams));
  };
  const io: HorizonIo = {
    fetch,
    now: () => new Date('2026-12-22T15:00:00Z'),
    sleep: () => Promise.resolve(),
    say: () => undefined,
  };
  return { io, urls, world };
}
