import { describe, expect, it, vi } from 'vitest';
import type { DepositSweeps } from '../deposit/sweep.ts';
import { MIN_ATTRIBUTABLE } from '../minimum.ts';
import { MIN_SWEEP } from '../deposit/sweep.ts';
import { ARRIVAL_EVENTS, ARRIVAL_HASH } from '../live/fake.ts';
import type { Burn, ChainReader } from '../watch/reader.ts';
import type { WatchWiring } from '../watch/wiring.ts';
import { parseDeployments, type Deployments } from '../deploy/record.ts';
import deployments from '../../docs/deployments.json' with { type: 'json' };
import relayer, { fetchTestPayment, relayOnce, runScheduled, type Env } from './relayer.ts';
import { xdr } from '@stellar/stellar-sdk';

const env: Env = { EVM_PRIVATE_KEY: '0x01', STELLAR_SECRET_KEY: 'S' };
const bindings = { SEND_GATE: { idFromName: () => 'id', get: () => ({ fetch: () => Promise.resolve(Response.json(true)) }) }, TEST_PAYMENT_LIMIT: { limit: () => Promise.resolve({ success: true }) } };
const tx = (n: number) => `0x${String(n).repeat(64)}` as const;
const burn = (n: number): Burn => ({ tx: tx(n), block: 90n, amount: MIN_ATTRIBUTABLE / 10n, customerId: 7n });
const ATTESTED = { attestations: [{ message: '0x0102', attestation: '0x03' }], refused: 0 };
const HEAD = 20_000n;
const main = (): Deployments => {
  const record = parseDeployments(JSON.stringify(deployments));
  delete record.sandbox;
  return record;
};
const withSandbox = (): Deployments => {
  const pair = main();
  delete pair.history;
  return { ...main(), sandbox: { ...pair, receiver: { ...pair.receiver, id: 'CBQC4IJRPQKJCBIPXLLQ7VFNQKR2COS4O4SD2C7BQNLZXD43HFAIFE7X' } } };
};
describe('the worker fetch route', () => {
  it('answers a preflight when the runtime passes a context as the third argument', async () => {
    const preflight = new Request('https://relayer.example/test-payment', { method: 'OPTIONS', headers: { origin: 'https://inflowtrace.pages.dev' } });
    const key = `0x${'11'.repeat(32)}`;
    const ctx = { waitUntil: () => undefined };
    const call = relayer.fetch as unknown as (r: Request, e: Env, c: unknown) => Promise<Response>;
    expect((await call(preflight, { EVM_PRIVATE_KEY: key, STELLAR_SECRET_KEY: 'S' }, ctx)).status).toBe(204);
  });

  it('builds nothing for a preflight even with no secrets set', async () => {
    const preflight = new Request('https://relayer.example/test-payment', { method: 'OPTIONS', headers: { origin: 'https://inflowtrace.pages.dev' } });
    expect((await fetchTestPayment(preflight, { EVM_PRIVATE_KEY: '', STELLAR_SECRET_KEY: '' }, bindings, withSandbox())).status).toBe(204);
  });

  it('answers a plain 503 for a POST when the key is missing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const request = new Request('https://relayer.example/test-payment', { method: 'POST', body: '{}', headers: { origin: 'https://inflowtrace.pages.dev' } });
    expect((await fetchTestPayment(request, { EVM_PRIVATE_KEY: '', STELLAR_SECRET_KEY: '' }, bindings, withSandbox())).status).toBe(503);
    log.mockRestore();
  });

  it('answers 404 with no sandbox recorded and for any other path', async () => {
    const post = (path: string) => new Request(`https://relayer.example${path}`, { method: 'POST', body: '{}' });
    expect((await fetchTestPayment(post('/test-payment'), env, bindings, main())).status).toBe(404);
    expect((await fetchTestPayment(post('/'), env, bindings, withSandbox())).status).toBe(404);
  });
});

const ALREADY = new Error('HostError: Error(Contract, #6908)');

function wiring(burns: Burn[], receive: () => Promise<{ hash: string; events: xdr.ContractEvent[] }>, deposits?: DepositSweeps | DepositSweeps[], onRead: (from: bigint) => void = () => undefined) {
  const reader: ChainReader = { head: () => Promise.resolve(HEAD), burns: (from) => (onRead(from), Promise.resolve(burns)) };
  const wire: WatchWiring = {
    attestOnce: vi.fn(() => Promise.resolve(ATTESTED)),
    burnReader: () => reader,
    depositSweeps: (chain) => [deposits ?? []].flat().find((d) => d.chain === chain),
    receiveClient: () => ({ receive: vi.fn(receive) }),
  };
  return { wire: () => wire };
}
const arrival = () => Promise.resolve({ hash: ARRIVAL_HASH, events: ARRIVAL_EVENTS.map((e) => xdr.ContractEvent.fromXdr(e, 'base64')) });

describe('the scheduled relayer', () => {
  it('relays a new burn into Stellar with no saved state', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let calls = 0;
    const { wire } = wiring([burn(1)], () => (calls += 1, arrival()));
    await relayOnce(env, wire, main());
    expect(calls).toBe(2);
    expect(log.mock.calls.flat().join('\n')).toContain(`arrived on Stellar`);
    log.mockRestore();
  });

  it('reads about half an hour of blocks on each chain, so a run that failed does not lose a burn', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const from: bigint[] = [];
    const { wire } = wiring([], arrival, undefined, (f) => from.push(f));
    await relayOnce(env, wire, main());
    expect(from[0]).toBe(HEAD - 150n);
    expect(from).toContain(HEAD - 9000n);
    log.mockRestore();
  });

  it('reads Base Sepolia in wide ranges, so half an hour of its fast blocks is one request', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const spans: bigint[] = [];
    const reader: ChainReader = { head: () => Promise.resolve(20_000n), burns: (from, to) => (spans.push(to - from + 1n), Promise.resolve([])) };
    const { wire } = wiring([], arrival);
    await relayOnce(env, () => ({ ...wire(), burnReader: () => reader }), main());
    expect(spans.reduce((a, b) => (b > a ? b : a))).toBe(9001n);
    log.mockRestore();
  });

  it('skips a burn the receiver already holds, and the run still succeeds', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([burn(1)], () => Promise.reject(ALREADY));
    await expect(relayOnce(env, wire, main())).resolves.toBeUndefined();
    expect(log.mock.calls.flat().join('\n')).toContain('already received, nothing to do');
    log.mockRestore();
  });

  it('sweeps a funded deposit address of an issued customer', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sweep = vi.fn(() => Promise.resolve(tx(5)));
    const deposits: DepositSweeps = { chain: 'ethereum-sepolia', customerIds: [7n], balance: () => Promise.resolve(MIN_SWEEP), sweep };
    const { wire } = wiring([], arrival, deposits);
    await relayOnce(env, wire, main());
    expect(sweep).toHaveBeenCalledExactlyOnceWith(7n);
    log.mockRestore();
  });

  it('sweeps a funded deposit address on Base Sepolia as well as on Ethereum Sepolia', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sweepEth = vi.fn(() => Promise.resolve(tx(5)));
    const sweepBase = vi.fn(() => Promise.resolve(tx(6)));
    const funded = () => Promise.resolve(MIN_SWEEP);
    const { wire } = wiring([], arrival, [
      { chain: 'ethereum-sepolia', customerIds: [7n], balance: funded, sweep: sweepEth },
      { chain: 'base-sepolia', customerIds: [7n], balance: funded, sweep: sweepBase },
    ]);
    await relayOnce(env, wire, main());
    expect(sweepEth).toHaveBeenCalledExactlyOnceWith(7n);
    expect(sweepBase).toHaveBeenCalledExactlyOnceWith(7n);
    log.mockRestore();
  });

  it('leaves a dust burn alone', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const receive = vi.fn(arrival);
    const { wire } = wiring([{ ...burn(1), amount: MIN_ATTRIBUTABLE / 10n - 1n }], receive);
    await relayOnce(env, wire, main());
    expect(receive).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('handles at most ten burns of a chain in one run', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const wired = wiring(Array.from({ length: 15 }, (_, n) => ({ ...burn(n + 1), block: BigInt(100 + n) })), arrival);
    await relayOnce(env, wired.wire, main());
    expect(vi.mocked(wired.wire().attestOnce)).toHaveBeenCalledTimes(20);
    log.mockRestore();
  });

  it('skips a transaction that carries several messages', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const receive = vi.fn(arrival);
    const wired = wiring([burn(1)], receive);
    const many = { attestations: Array.from({ length: 300 }, () => ATTESTED.attestations[0]), refused: 0 };
    vi.mocked(wired.wire().attestOnce).mockResolvedValue(many as never);
    await relayOnce(env, wired.wire, main());
    expect(receive).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain('300 messages in one transaction, skipped');
    log.mockRestore();
  });

  it('logs only the error name of a head failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const reader: ChainReader = { head: () => Promise.reject(new TypeError('https://rpc.example/key123')), burns: () => Promise.resolve([]) };
    const base = wiring([], arrival).wire();
    const error = await relayOnce(env, () => ({ ...base, burnReader: () => reader }), main()).catch((e: unknown) => e as Error);
    expect(String(error)).not.toContain('key123');
    log.mockRestore();
  });

  it('keeps relaying the other chain and the sandbox when one head read rejects, and fails the run by name', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const bad: ChainReader = { head: () => Promise.reject(new TypeError('https://rpc.example/key123')), burns: () => Promise.resolve([]) };
    const { wire } = wiring([burn(1)], arrival);
    const targets: string[] = [];
    const record = withSandbox();
    const error = await relayOnce(env, (_env, target) => (targets.push(target.receiver.id), { ...wire(), burnReader: (chain) => (chain === 'ethereum-sepolia' ? bad : wire().burnReader(chain)) }), record).catch((e: unknown) => e as Error);
    if (!(error instanceof Error)) throw new Error('expected a rejection');
    expect(targets).toEqual([record.receiver.id, record.sandbox?.receiver.id]);
    expect(error.message).toBe('The relayer met 2 problems. See the log lines above.');
    const lines = log.mock.calls.flat().join('\n');
    expect(lines).toContain('ethereum-sepolia: TypeError');
    expect(lines).not.toContain('key123');
    log.mockRestore();
  });

  it('logs only the error name of a failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const wired = wiring([burn(1)], () => Promise.reject(new TypeError('https://rpc.example/key123')));
    await expect(relayOnce(env, wired.wire, main())).rejects.toThrow();
    expect(log.mock.calls.flat().join('\n')).not.toContain('key123');
    log.mockRestore();
  });

  it('fails the run when a delivery fails, so the failure shows in Cloudflare', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([burn(1)], () => Promise.reject(new Error('rpc down')));
    await expect(relayOnce(env, wire, main())).rejects.toThrow('The relayer met 2 problems');
    log.mockRestore();
  });

  it('relays burns to the sandbox receiver as well as the main one', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([], arrival);
    const targets: string[] = [];
    const record = withSandbox();
    await relayOnce(env, (_env, target) => (targets.push(target.receiver.id), wire()), record);
    expect(targets).toEqual([record.receiver.id, record.sandbox?.receiver.id]);
    log.mockRestore();
  });

  it('relays only the main receiver when no sandbox is recorded', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([], arrival);
    const wired = vi.fn(wire);
    await relayOnce(env, wired, main());
    expect(wired).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it('still refills the sandbox when the relay fails, then reports the failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const send = vi.fn(() => Promise.resolve(tx(9)));
    const refill = () => ({ openStrays: () => Promise.resolve(0), balance: () => Promise.resolve(5_000_000n), send });
    await expect(runScheduled(env, 0, withSandbox(), () => Promise.reject(new Error('rpc down')), refill)).rejects.toThrow('rpc down');
    expect(send).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('refills before it relays, so a stuck relay cannot starve the refill', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const order: string[] = [];
    const send = vi.fn(() => (order.push('refill'), Promise.resolve(tx(9))));
    const refill = () => ({ openStrays: () => Promise.resolve(0), balance: () => Promise.resolve(5_000_000n), send });
    await runScheduled(env, 0, withSandbox(), () => (order.push('relay'), Promise.resolve()), refill);
    expect(order).toEqual(['refill', 'relay']);
    log.mockRestore();
  });

  it('names only the error when the refill fails', async () => {
    const refill = () => ({ openStrays: () => Promise.reject(new TypeError('https://rpc.example/key123')), balance: () => Promise.resolve(0n), send: vi.fn() });
    await expect(runScheduled(env, 0, withSandbox(), () => Promise.resolve(), refill)).rejects.toThrow(/^The sandbox refill failed: TypeError$/);
  });

  it('does not refill when no sandbox is recorded', async () => {
    const refill = vi.fn();
    await runScheduled(env, 0, main(), () => Promise.resolve(), refill);
    expect(refill).not.toHaveBeenCalled();
  });

  it('runs through the scheduled entry point', () => {
    expect(typeof relayer.scheduled).toBe('function');
  });
});
