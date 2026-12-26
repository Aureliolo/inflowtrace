import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { STELLAR_USDC_ISSUER } from '../cctp.ts';
import { checkBurn, FORWARDERS, type BurnPlan, type Network, type Route } from './check.ts';
import { runGuard } from './cli.ts';
import { buildCustomerHook, buildHookData } from './hook.ts';
import { lookupRecipient, type LiveIo } from './live.ts';

const G = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1));
const M = StrKey.encodeMed25519PublicKey(Buffer.from([...StrKey.decodeEd25519PublicKey(G), ...buildCustomerHook(43n)]));
const C = StrKey.encodeContract(new Uint8Array(32).fill(3));
const fwd: Route = { kind: 'forwarder' };
const own: Route = { kind: 'inflowtrace', receiver: C };

const plan = (recipient: string, network: Network = 'testnet'): BurnPlan => ({
  sourceDomain: 6,
  destinationDomain: 27,
  mintRecipient: StrKey.decodeContract(FORWARDERS[network]),
  destinationCaller: StrKey.decodeContract(FORWARDERS[network]),
  amount: '25',
  sourceDecimals: 6,
  hookData: buildHookData({ recipient }),
  network,
});

const ownPlan = (network: Network): BurnPlan => ({
  ...plan(C, network),
  mintRecipient: StrKey.decodeContract(C),
  destinationCaller: StrKey.decodeContract(C),
  hookData: buildCustomerHook(43n),
});

const line = (over: object = {}) => ({
  balance: '10.0000000',
  limit: '100.0000000',
  buying_liabilities: '0.0000000',
  asset_code: 'USDC',
  asset_issuer: STELLAR_USDC_ISSUER.testnet,
  is_authorized: true,
  ...over,
});

function net(status: number, body: unknown) {
  const urls: string[] = [];
  const io: Required<LiveIo> = {
    fetch: (url: string) => {
      urls.push(url);
      return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body) });
    },
    sleep: () => Promise.resolve(),
  };
  return { io, urls };
}

const account = (...balances: object[]) => net(200, { sequence: '1', data: {}, balances });

const instance = xdr.LedgerEntryData.contractData(
  new xdr.ContractDataEntry({
    ext: xdr.ExtensionPoint.v0(),
    contract: new Address(C).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent,
    val: xdr.ScVal.scvBool(true),
  }),
).toXdr('base64');
const rpc = (entries: object[]) => net(200, { result: { entries, latestLedger: 1 } });

async function checked(p: BurnPlan, route: Route, { io }: { io: LiveIo }) {
  const { refusals, warnings } = checkBurn(p, route, await lookupRecipient(p, route, io));
  return { refusals: refusals.map((r) => r.code), warnings: warnings.map((w) => w.code) };
}

describe('the live lookup of an account recipient', () => {
  it.each([
    [G, []],
    [M, ['ISSUED_IDS_NOT_GIVEN']],
  ])('passes a good trustline and drops the trustline warning for %s', async (recipient, warnings) => {
    const horizon = account(line());
    expect(await checked(plan(recipient), fwd, horizon)).toEqual({ refusals: [], warnings });
    expect(horizon.urls).toEqual([`https://horizon-testnet.stellar.org/accounts/${G}`]);
  });

  it('reads public Horizon for a mainnet plan', async () => {
    const horizon = account(line({ asset_issuer: STELLAR_USDC_ISSUER.mainnet }));
    expect((await checked(plan(G, 'mainnet'), fwd, horizon)).refusals).toEqual([]);
    expect(horizon.urls).toEqual([`https://horizon.stellar.org/accounts/${G}`]);
  });

  it('refuses an account that does not exist', async () => {
    expect(await checked(plan(G), fwd, net(404, {}))).toEqual({
      refusals: ['RECIPIENT_ACCOUNT_MISSING'],
      warnings: [],
    });
  });

  it.each([
    ['TRUSTLINE_MISSING', []],
    ['TRUSTLINE_MISSING', [line({ asset_issuer: STELLAR_USDC_ISSUER.mainnet })]],
    ['TRUSTLINE_NOT_AUTHORIZED', [line({ is_authorized: false })]],
    ['TRUSTLINE_LIMIT_TOO_LOW', [line({ balance: '75.0000001' })]],
    ['TRUSTLINE_LIMIT_TOO_LOW', [line({ buying_liabilities: '65.0000001' })]],
  ])('refuses %s', async (code, balances) => {
    expect((await checked(plan(G), fwd, account(...balances))).refusals).toEqual([code]);
  });

  it('accepts an amount that fills the limit exactly', async () => {
    expect((await checked(plan(G), fwd, account(line({ balance: '75.0000000' })))).refusals).toEqual([]);
  });

  it('ignores facts about another account', async () => {
    const other = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(5));
    const facts = await lookupRecipient(plan(other), fwd, account(line()).io);
    expect(checkBurn(plan(G), fwd, facts).warnings.map((w) => w.code)).toEqual(['TRUSTLINE_REQUIRED']);
  });
});

describe('a lookup with inputs of the wrong type', () => {
  it.each([
    [{ ...plan(G), network: 'public' as Network }, fwd, /plan\.network must be/],
    [ownPlan('testnet'), { ...own, receiver: C.toLowerCase() } as Route, /route\.receiver must be/],
  ])('throws before anything is read', async (wrong, route, message) => {
    const { io, urls } = net(200, {});
    await expect(lookupRecipient(wrong, route, io)).rejects.toThrow(message);
    expect(urls).toEqual([]);
  });
});

describe('the live lookup of a contract', () => {
  it.each([
    ['the recipient', plan(C), fwd],
    ['the receiver', ownPlan('testnet'), own],
  ] as const)(
    'refuses CONTRACT_NOT_FOUND for %s on testnet, and passes a contract that is there',
    async (_name, p, route) => {
      expect((await checked(p, route, rpc([]))).refusals).toEqual(['CONTRACT_NOT_FOUND']);
      const there = rpc([{ key: 'k', xdr: instance }]);
      expect((await checked(p, route, there)).refusals).toEqual([]);
      expect(there.urls).toEqual(['https://soroban-testnet.stellar.org']);
    },
  );

  it.each([
    ['the recipient', plan(C, 'mainnet'), fwd],
    ['the receiver', ownPlan('mainnet'), own],
  ])('looks %s up on the public mainnet RPC', async (_name, p, route) => {
    const missing = rpc([]);
    expect(await checked(p, route, missing)).toMatchObject({ refusals: ['CONTRACT_NOT_FOUND'] });
    const there = rpc([{ key: 'k', xdr: instance }]);
    const found = await checked(p, route, there);
    expect([found.refusals, found.warnings.includes('CONTRACT_NOT_LOOKED_UP')]).toEqual([[], false]);
    expect(there.urls).toEqual(['https://mainnet.sorobanrpc.com']);
  });
});

describe('guard check --live', () => {
  const json = (recipient: string, network: Network = 'testnet'): string => {
    const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
    const p = plan(recipient, network);
    return JSON.stringify({
      ...p,
      mintRecipient: hex(p.mintRecipient),
      destinationCaller: hex(p.destinationCaller),
      hookData: hex(p.hookData),
      route: fwd,
    });
  };
  const run = (args: string[], recipient: string, io: LiveIo) =>
    runGuard(['check', 'p.json', ...args], () => json(recipient), io);

  it('asks nothing without --live', async () => {
    const horizon = net(404, {});
    expect((await run([], G, horizon.io)).out).toContain('TRUSTLINE_REQUIRED');
    expect(horizon.urls).toEqual([]);
  });

  it('refuses with --live and exits 1', async () => {
    const result = await run(['--live'], G, net(404, {}).io);
    expect(result.code).toBe(1);
    expect(result.out).toContain('RECIPIENT_ACCOUNT_MISSING');
  });

  it.each([
    ['Horizon answers 429', G, net(429, {}).io],
    ['Horizon answers 503', G, net(503, {}).io],
    ['the network is down', G, { fetch: () => Promise.reject(new Error('down')), sleep: () => Promise.resolve() }],
    ['Horizon answers something else', G, net(200, {}).io],
    ['the RPC answers 500', C, net(500, {}).io],
    ['a trustline has no balance', G, account(line({ balance: undefined })).io],
    ['a trustline has no buying liabilities', G, account(line({ buying_liabilities: undefined })).io],
  ])('exits 2 and confirms nothing when %s', async (_name, recipient, io) => {
    const result = await run(['--live', '--json'], recipient, io);
    expect(result.code).toBe(2);
    expect(result.out).toMatch(/^The lookup failed and nothing was confirmed: .+$/);
  });

  it('looks nothing up for a plan that already fails, and keeps its refusals', async () => {
    const down = net(503, {});
    const result = await run(['--live'], FORWARDERS.testnet, down.io);
    expect(result.code).toBe(1);
    expect(result.out).toContain('HOOK_RECIPIENT_IS_FORWARDER');
    expect(down.urls).toEqual([]);
  });

  it('exits 2 and says it could not check when the mainnet lookup fails', async () => {
    const result = await runGuard(['check', 'p.json', '--live'], () => json(C, 'mainnet'), net(500, {}).io);
    expect(result.code).toBe(2);
    expect(result.out).toContain('nothing was confirmed');
  });

  it.each([G, C])('exits 2 when the lookup of %s runs out of time', async (recipient) => {
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new Error('timed out')));
    const io: LiveIo = {
      fetch: (_url: string, init: object) => {
        const { signal } = init as { signal?: AbortSignal };
        return signal?.aborted === true ? Promise.reject(new Error('timed out')) : new Promise<never>(() => undefined);
      },
      sleep: () => Promise.resolve(),
    };
    const result = await run(['--live'], recipient, io);
    expect(result.code).toBe(2);
    expect(result.out).toContain('timed out');
  });
});
