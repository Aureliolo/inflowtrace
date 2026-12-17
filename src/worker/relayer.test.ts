import { describe, expect, it, vi } from 'vitest';
import type { DepositSweeps } from '../deposit/sweep.ts';
import { MIN_SWEEP } from '../deposit/sweep.ts';
import { ARRIVAL_EVENTS, ARRIVAL_HASH } from '../live/fake.ts';
import type { Burn, ChainReader } from '../watch/reader.ts';
import type { WatchWiring } from '../watch/wiring.ts';
import relayer, { relayOnce, type Env } from './relayer.ts';
import { xdr } from '@stellar/stellar-sdk';

const env: Env = { EVM_PRIVATE_KEY: '0x01', STELLAR_SECRET_KEY: 'S' };
const tx = (n: number) => `0x${String(n).repeat(64)}` as const;
const burn = (n: number): Burn => ({ tx: tx(n), block: 90n, amount: 1_000_000n, customerId: 7n });
const ATTESTED = { attestations: [{ message: '0x0102', attestation: '0x03' }], refused: 0 };
const HEAD = 1000n;
const ALREADY = new Error('HostError: Error(Contract, #6908)');

function wiring(burns: Burn[], receive: () => Promise<{ hash: string; events: xdr.ContractEvent[] }>, deposits?: DepositSweeps, onRead: (from: bigint) => void = () => undefined) {
  const reader: ChainReader = { head: () => Promise.resolve(HEAD), burns: (from) => (onRead(from), Promise.resolve(burns)) };
  const wire: WatchWiring = {
    attestOnce: vi.fn(() => Promise.resolve(ATTESTED)),
    burnReader: () => reader,
    depositSweeps: () => deposits,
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
    await relayOnce(env, wire);
    expect(calls).toBe(2); // the fake serves the same burn on both chains
    expect(log.mock.calls.flat().join('\n')).toContain(`arrived on Stellar`);
    log.mockRestore();
  });

  it('reads about half an hour of blocks on each chain, so a run that failed does not lose a burn', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const from: bigint[] = [];
    const { wire } = wiring([], arrival, undefined, (f) => from.push(f));
    await relayOnce(env, wire);
    expect(from[0]).toBe(HEAD - 150n);
    expect(from).toContain(HEAD - 900n);
    log.mockRestore();
  });

  it('skips a burn the receiver already holds, and the run still succeeds', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([burn(1)], () => Promise.reject(ALREADY));
    await expect(relayOnce(env, wire)).resolves.toBeUndefined();
    expect(log.mock.calls.flat().join('\n')).toContain('already received, nothing to do');
    log.mockRestore();
  });

  it('sweeps a funded deposit address of an issued customer', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sweep = vi.fn(() => Promise.resolve(tx(5)));
    const deposits: DepositSweeps = { chain: 'ethereum-sepolia', customerIds: [7n], balance: () => Promise.resolve(MIN_SWEEP), sweep };
    const { wire } = wiring([], arrival, deposits);
    await relayOnce(env, wire);
    expect(sweep).toHaveBeenCalledExactlyOnceWith(7n);
    log.mockRestore();
  });

  it('fails the run when a delivery fails, so the failure shows in Cloudflare', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { wire } = wiring([burn(1)], () => Promise.reject(new Error('rpc down')));
    await expect(relayOnce(env, wire)).rejects.toThrow('The relayer met 2 problems');
    log.mockRestore();
  });

  it('runs through the scheduled entry point', () => {
    expect(typeof relayer.scheduled).toBe('function');
  });
});
