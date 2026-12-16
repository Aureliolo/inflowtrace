import { describe, expect, it, vi } from 'vitest';
import type { ChainName } from '../burn/chains.ts';
import type { DeliverResult } from '../relayer/deliver.ts';
import type { Burn, ChainReader } from './reader.ts';
import { parseState, watch, type WatchDeps, type WatchState } from './watch.ts';

const tx = (n: number) => `0x${String(n).repeat(64)}` as const;
const burn = (n: number, block: bigint, customerId: bigint | null = 7n): Burn => ({ tx: tx(n), block, amount: 1_000_000n, ...(customerId !== null && { customerId }) });
const ATTESTATION = { message: '0x01', attestation: '0x02' };
const delivered: DeliverResult = { status: 'delivered', hash: 'stellarhash' };

function reader(head: bigint, burns: Burn[]): ChainReader {
  return { head: () => Promise.resolve(head), burns: vi.fn((from: bigint, to: bigint) => Promise.resolve(burns.filter((b) => b.block >= from && b.block <= to))) };
}

function setup(over: Partial<WatchDeps> = {}, saved: WatchState = {}, burns: Partial<Record<ChainName, Burn[]>> = {}) {
  const lines: string[] = [];
  let state = saved;
  const deps: WatchDeps = {
    readers: { 'ethereum-sepolia': reader(100n, burns['ethereum-sepolia'] ?? []), 'base-sepolia': reader(100n, burns['base-sepolia'] ?? []) },
    attestOnce: vi.fn(() => Promise.resolve([ATTESTATION])),
    receive: vi.fn(() => Promise.resolve(delivered)),
    load: () => state,
    save: (next) => { state = structuredClone(next); },
    say: (line) => { lines.push(line); },
    sleep: vi.fn(() => Promise.resolve()),
    ...over,
  };
  return { deps, lines, state: () => state };
}
const once = { once: true, intervalMs: 1000, fromBlock: { 'ethereum-sepolia': 50n, 'base-sepolia': 50n } };

describe('watch', () => {
  it('receives every message of a transaction that holds two burns to us', async () => {
    const other = { message: '0x03', attestation: '0x04' };
    const s = setup({ attestOnce: vi.fn(() => Promise.resolve([ATTESTATION, other])) }, {}, { 'base-sepolia': [burn(1, 60n), { ...burn(1, 60n), amount: 5n }] });
    await expect(watch(s.deps, once)).resolves.toBe(0);
    expect(vi.mocked(s.deps.receive).mock.calls.map(([a]) => a)).toEqual([ATTESTATION, other]);
    expect(s.state()['base-sepolia']?.pending).toEqual([]);
  });

  it('keeps a transaction pending when one of its messages fails', async () => {
    const receive = vi.fn().mockResolvedValueOnce(delivered).mockResolvedValueOnce({ status: 'failed', error: 'no' });
    const s = setup({ receive, attestOnce: vi.fn(() => Promise.resolve([ATTESTATION, ATTESTATION])) }, {}, { 'base-sepolia': [burn(1, 60n)] });
    await expect(watch(s.deps, once)).resolves.toBe(1);
    expect(s.state()['base-sepolia']?.pending).toEqual([tx(1)]);
  });

  it('finds a burn to the receiver, receives it and says each step in one line', async () => {
    const s = setup({}, {}, { 'base-sepolia': [burn(1, 60n)] });
    await expect(watch(s.deps, once)).resolves.toBe(0);
    expect(s.lines).toEqual([
      `base-sepolia burn ${tx(1)}: 1 USDC, customer 7, waiting for Circle`,
      `base-sepolia burn ${tx(1)}: arrived on Stellar, transaction stellarhash`,
    ]);
    expect(s.deps.receive).toHaveBeenCalledWith(ATTESTATION);
    expect(s.state()['base-sepolia']).toEqual({ next: '101', pending: [] });
  });

  it('skips a burn that was already received and takes it off the list', async () => {
    const s = setup({ receive: () => Promise.resolve({ status: 'already-delivered' }) }, {}, { 'ethereum-sepolia': [burn(2, 70n, null)] });
    await watch(s.deps, once);
    expect(s.lines).toEqual([`ethereum-sepolia burn ${tx(2)}: 1 USDC, no customer id, waiting for Circle`, `ethereum-sepolia burn ${tx(2)}: already received, nothing to do`]);
    expect(s.state()['ethereum-sepolia']?.pending).toEqual([]);
  });

  it('keeps a burn whose attestation is not ready and delivers it on a later pass', async () => {
    const attestOnce = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue([ATTESTATION]);
    const s = setup({ attestOnce }, {}, { 'base-sepolia': [burn(3, 60n)] });
    await watch(s.deps, once);
    expect(s.deps.receive).not.toHaveBeenCalled();
    expect(s.state()['base-sepolia']).toEqual({ next: '101', pending: [tx(3)] });
    await watch(s.deps, once);
    expect(s.deps.receive).toHaveBeenCalledTimes(1);
    expect(s.lines.filter((line) => line.includes('waiting for Circle'))).toHaveLength(1);
    expect(s.state()['base-sepolia']?.pending).toEqual([]);
  });

  it('restarts from the saved block and the saved waiting burns, reading nothing twice', async () => {
    const saved: WatchState = { 'base-sepolia': { next: '90', pending: [tx(4)] }, 'ethereum-sepolia': { next: '101', pending: [] } };
    const s = setup({}, saved, { 'base-sepolia': [burn(4, 60n), burn(5, 95n)] });
    await watch(s.deps, { ...once, fromBlock: {} });
    expect(s.deps.readers['base-sepolia'].burns).toHaveBeenCalledWith(90n, 100n);
    expect(s.deps.readers['ethereum-sepolia'].burns).not.toHaveBeenCalled();
    expect(vi.mocked(s.deps.attestOnce).mock.calls.map(([, hash]) => hash)).toEqual([tx(4), tx(5)]);
    expect(s.lines.filter((line) => line.includes('waiting for Circle'))).toHaveLength(1);
  });

  it('starts at the current head when a chain has no state and no start block', async () => {
    const s = setup({}, {}, { 'base-sepolia': [burn(6, 60n)] });
    await watch(s.deps, { once: true, intervalMs: 1000 });
    expect(s.deps.readers['base-sepolia'].burns).toHaveBeenCalledWith(100n, 100n);
    expect(s.lines).toEqual([]);
  });

  it('reads a long range in chunks the chain\'s public RPC accepts', async () => {
    const s = setup({}, { 'base-sepolia': { next: '0', pending: [] } });
    s.deps.readers['base-sepolia'] = reader(799n, []);
    await watch(s.deps, once);
    expect(vi.mocked(s.deps.readers['base-sepolia'].burns).mock.calls).toEqual([[0n, 199n], [200n, 399n], [400n, 599n], [600n, 799n]]);
  });

  it('keeps a failed delivery to retry, counts it, and carries on with the other chain', async () => {
    const receive = vi.fn().mockResolvedValueOnce({ status: 'failed', error: 'rpc down' }).mockResolvedValue(delivered);
    const s = setup({ receive }, {}, { 'ethereum-sepolia': [burn(7, 60n)], 'base-sepolia': [burn(8, 61n)] });
    await expect(watch(s.deps, once)).resolves.toBe(1);
    expect(s.lines).toContain(`ethereum-sepolia burn ${tx(7)}: delivery failed, will retry: rpc down`);
    expect(s.state()['ethereum-sepolia']?.pending).toEqual([tx(7)]);
    expect(s.state()['base-sepolia']?.pending).toEqual([]);
  });

  it('reports a chain that cannot be read and still handles the other', async () => {
    const s = setup({}, {}, { 'base-sepolia': [burn(9, 60n)] });
    s.deps.readers['ethereum-sepolia'] = { head: () => Promise.reject(new Error('RPC answered 429')), burns: () => Promise.resolve([]) };
    await expect(watch(s.deps, once)).resolves.toBe(1);
    expect(s.lines).toContain('ethereum-sepolia: RPC answered 429');
    expect(s.state()['base-sepolia']?.pending).toEqual([]);
  });

  it('waits the interval between passes and never loops without waiting', async () => {
    const sleep = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error('stop'));
    const s = setup({ sleep });
    await expect(watch(s.deps, { ...once, once: false, intervalMs: 30_000 })).rejects.toThrow('stop');
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(30_000);
  });
});

describe('parseState', () => {
  it('reads what was saved', () => {
    expect(parseState('{"base-sepolia":{"next":"5","pending":["0xab"]}}')).toEqual({ 'base-sepolia': { next: '5', pending: ['0xab'] } });
  });
  it.each(['nope', '[1]', '{"mars":{"next":"1","pending":[]}}', '{"base-sepolia":{"next":"x","pending":[]}}', '{"base-sepolia":{"next":"1","pending":[1]}}'])('refuses %s plainly', (text) => {
    expect(() => parseState(text)).toThrow('The state file is not a watch state.');
  });
});
