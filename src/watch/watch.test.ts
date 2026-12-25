import { describe, expect, it, vi } from 'vitest';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import type { DeliverResult } from '../relayer/deliver.ts';
import { MIN_SWEEP, type DepositSweeps } from '../deposit/sweep.ts';
import type { Burn, ChainReader } from './reader.ts';
import { GIVE_UP_MS, parseState, watch, type WatchDeps, type WatchState } from './watch.ts';

const tx = (n: number) => `0x${String(n).repeat(64)}` as const;
const burn = (n: number, block: bigint, customerId: bigint | null = 7n): Burn => ({
  tx: tx(n),
  block,
  amount: 1_000_000n,
  ...(customerId !== null && { customerId }),
});
const ATTESTATION = { message: '0x01', attestation: '0x02' };
const attested = (...attestations: { message: string; attestation: string }[]) => ({ attestations, refused: 0 });
const delivered: DeliverResult = { status: 'delivered', hash: 'stellarhash' };

function reader(head: bigint, burns: Burn[]): ChainReader {
  return {
    head: () => Promise.resolve(head),
    burns: vi.fn((from: bigint, to: bigint) => Promise.resolve(burns.filter((b) => b.block >= from && b.block <= to))),
  };
}

const QUIET: WatchState = {
  'arbitrum-sepolia': { next: '101', pending: [] },
  'op-sepolia': { next: '101', pending: [] },
  'avalanche-fuji': { next: '101', pending: [] },
};

function setup(over: Partial<WatchDeps> = {}, saved: WatchState = {}, burns: Partial<Record<ChainName, Burn[]>> = {}) {
  const lines: string[] = [];
  let state = { ...QUIET, ...saved };
  const deps: WatchDeps = {
    readers: Object.fromEntries(
      Object.keys(CHAINS).map((chain) => [chain, reader(100n, burns[chain as ChainName] ?? [])]),
    ) as WatchDeps['readers'],
    attestOnce: vi.fn(() => Promise.resolve(attested(ATTESTATION))),
    receive: vi.fn(() => Promise.resolve(delivered)),
    load: () => state,
    save: (next) => {
      state = structuredClone(next);
    },
    say: (line) => {
      lines.push(line);
    },
    sleep: vi.fn(() => Promise.resolve()),
    now: () => 0,
    ...over,
  };
  return { deps, lines, state: () => state };
}
const once = { once: true, intervalMs: 1000, fromBlock: { 'ethereum-sepolia': 50n, 'base-sepolia': 50n } };

describe('watch deposit addresses', () => {
  const sweeps = (balances: Record<string, bigint>, over: Partial<DepositSweeps> = {}) => {
    const sweep = vi.fn((id: bigint) => Promise.resolve(tx(Number(id % 10n))));
    const deposits: DepositSweeps = {
      chain: 'ethereum-sepolia',
      customerIds: [7n, 43n],
      balance: (id) => Promise.resolve(balances[String(id)] ?? 0n),
      sweep,
      ...over,
    };
    return { deposits, sweep };
  };

  it('sweeps an issued id at or above the minimum before it scans, so the burn is taken in the same pass', async () => {
    const { deposits, sweep } = sweeps({ '43': MIN_SWEEP });
    const order: string[] = [];
    const s = setup({
      deposits: [
        {
          ...deposits,
          sweep: (id) => {
            order.push('sweep');
            return sweep(id);
          },
        },
      ],
    });
    s.deps.readers['ethereum-sepolia'] = {
      head: () => {
        order.push('scan');
        return Promise.resolve(100n);
      },
      burns: () => Promise.resolve([]),
    };
    await expect(watch(s.deps, once)).resolves.toBe(0);
    expect(order.slice(0, 2)).toEqual(['sweep', 'scan']);
    expect(sweep).toHaveBeenCalledExactlyOnceWith(43n);
    expect(s.lines).toEqual([
      `ethereum-sepolia deposit address of customer 43: swept 1.001002 USDC, transaction ${tx(3)}`,
    ]);
  });

  it('sweeps the deposit addresses of each network in its own pass, with the same minimum', async () => {
    const eth = sweeps({ '7': MIN_SWEEP });
    const base = sweeps({ '43': MIN_SWEEP, '7': MIN_SWEEP - 1n }, { chain: 'base-sepolia' });
    const s = setup({ deposits: [eth.deposits, base.deposits] });
    await expect(watch(s.deps, once)).resolves.toBe(0);
    expect(eth.sweep).toHaveBeenCalledExactlyOnceWith(7n);
    expect(base.sweep).toHaveBeenCalledExactlyOnceWith(43n);
    expect(s.lines).toEqual([
      `ethereum-sepolia deposit address of customer 7: swept 1.001002 USDC, transaction ${tx(7)}`,
      `base-sepolia deposit address of customer 43: swept 1.001002 USDC, transaction ${tx(3)}`,
    ]);
  });

  it('leaves a balance below the minimum alone', async () => {
    const { deposits, sweep } = sweeps({ '7': MIN_SWEEP - 1n });
    await watch(setup({ deposits: [deposits] }).deps, once);
    expect(sweep).not.toHaveBeenCalled();
  });

  it('never sweeps an id that is not issued, however much it holds', async () => {
    const { deposits, sweep } = sweeps({ '999': 50_000_000n, '43': 2_000_000n });
    await watch(setup({ deposits: [deposits] }).deps, once);
    expect(sweep).toHaveBeenCalledExactlyOnceWith(43n);
  });

  it('counts a failed sweep as a problem and still sweeps the next id', async () => {
    const sweep = vi.fn((id: bigint) => (id === 7n ? Promise.reject(new Error('out of gas')) : Promise.resolve(tx(3))));
    const { deposits } = sweeps({ '7': MIN_SWEEP, '43': MIN_SWEEP }, { sweep });
    const s = setup({ deposits: [deposits] });
    await expect(watch(s.deps, once)).resolves.toBe(1);
    expect(s.lines[0]).toBe('ethereum-sepolia deposit address of customer 7: out of gas');
    expect(sweep).toHaveBeenCalledTimes(2);
  });
});

describe('watch limits for the cron', () => {
  it('skips a burn below the minimum and handles one at the minimum', async () => {
    const s = setup(
      {},
      {},
      {
        'ethereum-sepolia': [
          { ...burn(1, 60n), amount: 99n },
          { ...burn(2, 61n), amount: 100n },
        ],
      },
    );
    await watch(s.deps, { ...once, minAmount: 100n });
    expect(s.deps.attestOnce).toHaveBeenCalledExactlyOnceWith('ethereum-sepolia', tx(2));
  });

  it('handles only the newest burns of a chain when over the cap, and says so', async () => {
    const s = setup({}, {}, { 'ethereum-sepolia': [burn(1, 60n), burn(2, 80n), burn(3, 70n)] });
    await watch(s.deps, { ...once, maxBurns: 2 });
    const handled = vi.mocked(s.deps.attestOnce).mock.calls.map(([, hash]) => hash);
    expect(handled).toEqual([tx(2), tx(3)].sort((a, b) => handled.indexOf(a) - handled.indexOf(b)));
    expect(handled).not.toContain(tx(1));
    expect(s.lines.join('\n')).toContain('ethereum-sepolia: 3 new burns, handling the newest 2');
  });

  it('logs only the error name when asked', async () => {
    const s = setup(
      { attestOnce: () => Promise.reject(new TypeError('https://rpc.example/key123 failed')) },
      {},
      { 'ethereum-sepolia': [burn(1, 60n)] },
    );
    await watch(s.deps, { ...once, errorNamesOnly: true });
    expect(s.lines.join('\n')).toContain(`burn ${tx(1)}: TypeError`);
    expect(s.lines.join('\n')).not.toContain('key123');
  });

  it('keeps a failed delivery text out of the log when asked', async () => {
    const s = setup(
      { receive: () => Promise.resolve({ status: 'failed', error: 'https://rpc.example/key123' }) },
      {},
      { 'ethereum-sepolia': [burn(1, 60n)] },
    );
    await watch(s.deps, { ...once, errorNamesOnly: true });
    expect(s.lines.join('\n')).toContain('delivery failed, will retry');
    expect(s.lines.join('\n')).not.toContain('key123');
  });

  it('skips every sweep while the key is low on gas, and sweeps once it is not', async () => {
    const sweep = vi.fn(() => Promise.resolve(tx(3)));
    const make = (enough: boolean): DepositSweeps => ({
      chain: 'ethereum-sepolia',
      customerIds: [7n],
      balance: () => Promise.resolve(MIN_SWEEP),
      sweep,
      enoughGas: () => Promise.resolve(enough),
    });
    const low = setup({ deposits: [make(false)] });
    await watch(low.deps, once);
    expect(sweep).not.toHaveBeenCalled();
    expect(low.lines.join('\n')).toContain('low on gas, sweeps skipped');
    await watch(setup({ deposits: [make(true)] }).deps, once);
    expect(sweep).toHaveBeenCalledOnce();
  });

  it('says the gas balance could not be read, not that gas is low', async () => {
    const sweep = vi.fn(() => Promise.resolve(tx(3)));
    const down: DepositSweeps = {
      chain: 'ethereum-sepolia',
      customerIds: [7n],
      balance: () => Promise.resolve(MIN_SWEEP),
      sweep,
      enoughGas: () => Promise.reject(new Error('rpc down')),
    };
    const s = setup({ deposits: [down] });
    await watch(s.deps, once);
    expect(sweep).not.toHaveBeenCalled();
    expect(s.lines.join('\n')).toContain('could not read the gas balance, sweeps skipped');
  });
});

describe('watch', () => {
  it('gives up on a burn that stays unsettled for a day, says so once and drops it', async () => {
    const attestOnce = vi.fn(() => Promise.resolve(undefined));
    let clock = 0;
    const s = setup({ attestOnce, now: () => clock }, {}, { 'base-sepolia': [burn(1, 60n)] });
    await expect(watch(s.deps, once)).resolves.toBe(0);
    clock = GIVE_UP_MS;
    await expect(watch(s.deps, once)).resolves.toBe(0);
    expect(s.state()['base-sepolia']?.pending).toEqual([tx(1)]);
    clock = GIVE_UP_MS + 1;
    await expect(watch(s.deps, once)).resolves.toBe(1);
    expect(s.lines.at(-1)).toBe(
      `base-sepolia burn ${tx(1)}: not received after 24 hours, giving up. Try \`relay\` by hand.`,
    );
    expect(s.state()['base-sepolia']).toEqual({ next: '101', pending: [] });
    await expect(watch(s.deps, once)).resolves.toBe(0);
    expect(attestOnce).toHaveBeenCalledTimes(3);
  });

  it('says once that a message naming our receiver is not a USDC burn, and drops the transaction', async () => {
    const s = setup(
      { attestOnce: vi.fn(() => Promise.resolve({ attestations: [], refused: 1 })) },
      {},
      { 'base-sepolia': [burn(1, 60n)] },
    );
    await expect(watch(s.deps, once)).resolves.toBe(0);
    expect(s.lines).toContain(`base-sepolia burn ${tx(1)}: 1 message naming our receiver is not a USDC burn, ignored`);
    expect(s.deps.receive).not.toHaveBeenCalled();
    expect(s.state()['base-sepolia']?.pending).toEqual([]);
  });

  it('saves the block it reached after each chunk, so a failure late in a catch-up loses nothing', async () => {
    const s = setup({}, { 'base-sepolia': { next: '0', pending: [] } });
    const burns = vi.fn((from: bigint) =>
      from >= 200n ? Promise.reject(new Error('rpc down')) : Promise.resolve([burn(2, 10n)]),
    );
    s.deps.readers['base-sepolia'] = { head: () => Promise.resolve(799n), burns };
    await expect(watch(s.deps, once)).resolves.toBe(1);
    expect(s.state()['base-sepolia']).toEqual({ next: '200', pending: [tx(2)], since: { [tx(2)]: 0 } });
  });

  it('receives every message of a transaction that holds two burns to us', async () => {
    const other = { message: '0x03', attestation: '0x04' };
    const s = setup(
      { attestOnce: vi.fn(() => Promise.resolve(attested(ATTESTATION, other))) },
      {},
      { 'base-sepolia': [burn(1, 60n), { ...burn(1, 60n), amount: 5n }] },
    );
    await expect(watch(s.deps, once)).resolves.toBe(0);
    expect(vi.mocked(s.deps.receive).mock.calls.map(([a]) => a)).toEqual([ATTESTATION, other]);
    expect(s.state()['base-sepolia']?.pending).toEqual([]);
  });

  it('keeps a transaction pending when one of its messages fails', async () => {
    const receive = vi.fn().mockResolvedValueOnce(delivered).mockResolvedValueOnce({ status: 'failed', error: 'no' });
    const s = setup(
      { receive, attestOnce: vi.fn(() => Promise.resolve(attested(ATTESTATION, ATTESTATION))) },
      {},
      { 'base-sepolia': [burn(1, 60n)] },
    );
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
    const s = setup(
      { receive: () => Promise.resolve({ status: 'already-delivered' }) },
      {},
      { 'ethereum-sepolia': [burn(2, 70n, null)] },
    );
    await watch(s.deps, once);
    expect(s.lines).toEqual([
      `ethereum-sepolia burn ${tx(2)}: 1 USDC, no customer id, waiting for Circle`,
      `ethereum-sepolia burn ${tx(2)}: already received, nothing to do`,
    ]);
    expect(s.state()['ethereum-sepolia']?.pending).toEqual([]);
  });

  it('keeps a burn whose attestation is not ready and delivers it on a later pass', async () => {
    const attestOnce = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(attested(ATTESTATION));
    const s = setup({ attestOnce }, {}, { 'base-sepolia': [burn(3, 60n)] });
    await watch(s.deps, once);
    expect(s.deps.receive).not.toHaveBeenCalled();
    expect(s.state()['base-sepolia']).toEqual({ next: '101', pending: [tx(3)], since: { [tx(3)]: 0 } });
    await watch(s.deps, once);
    expect(s.deps.receive).toHaveBeenCalledTimes(1);
    expect(s.lines.filter((line) => line.includes('waiting for Circle'))).toHaveLength(1);
    expect(s.state()['base-sepolia']?.pending).toEqual([]);
  });

  it('restarts from the saved block and the saved waiting burns, reading nothing twice', async () => {
    const saved: WatchState = {
      'base-sepolia': { next: '90', pending: [tx(4)] },
      'ethereum-sepolia': { next: '101', pending: [] },
    };
    const s = setup({}, saved, { 'base-sepolia': [burn(4, 60n), burn(5, 95n)] });
    await watch(s.deps, { ...once, fromBlock: {} });
    expect(s.deps.readers['base-sepolia'].burns).toHaveBeenCalledWith(90n, 100n);
    expect(s.deps.readers['ethereum-sepolia'].burns).not.toHaveBeenCalled();
    expect(vi.mocked(s.deps.attestOnce).mock.calls.map(([, hash]) => hash)).toEqual([tx(4), tx(5)]);
    expect(s.lines.filter((line) => line.includes('waiting for Circle'))).toHaveLength(1);
  });

  it('starts a short way behind the head when a chain has no state and no start block, and says where', async () => {
    const s = setup({}, {}, { 'base-sepolia': [burn(6, 60n)] });
    s.deps.readers['base-sepolia'] = reader(6000n, [burn(6, 3100n)]);
    s.deps.readers['ethereum-sepolia'] = reader(5000n, []);
    await watch(s.deps, { once: true, intervalMs: 1000 });
    expect(s.deps.readers['base-sepolia'].burns).toHaveBeenNthCalledWith(1, 3000n, 3199n);
    expect(s.deps.readers['ethereum-sepolia'].burns).toHaveBeenNthCalledWith(1, 4950n, 5000n);
    expect(s.lines).toContain('base-sepolia: no saved state, starting at block 3000 (head 6000)');
    expect(s.lines).toContain('ethereum-sepolia: no saved state, starting at block 4950 (head 5000)');
    expect(s.lines.filter((line) => line.includes('waiting for Circle'))).toHaveLength(1);
  });

  it('starts at block 0 on a chain younger than the window', async () => {
    const s = setup();
    await watch(s.deps, { once: true, intervalMs: 1000 });
    expect(s.deps.readers['base-sepolia'].burns).toHaveBeenCalledWith(0n, 100n);
  });

  it('stays silent about the start for saved state and for an explicit start block', async () => {
    const s = setup({}, { 'base-sepolia': { next: '90', pending: [] } });
    await watch(s.deps, { ...once, fromBlock: { 'ethereum-sepolia': 50n } });
    expect(s.lines).toEqual([]);
    expect(s.deps.readers['ethereum-sepolia'].burns).toHaveBeenCalledWith(50n, 100n);
  });

  it("reads a long range in chunks the chain's public RPC accepts", async () => {
    const s = setup({}, { 'base-sepolia': { next: '0', pending: [] } });
    s.deps.readers['base-sepolia'] = reader(799n, []);
    await watch(s.deps, once);
    expect(vi.mocked(s.deps.readers['base-sepolia'].burns).mock.calls).toEqual([
      [0n, 199n],
      [200n, 399n],
      [400n, 599n],
      [600n, 799n],
    ]);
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
    s.deps.readers['ethereum-sepolia'] = {
      head: () => Promise.reject(new Error('RPC answered 429')),
      burns: () => Promise.resolve([]),
    };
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
    expect(parseState('{"base-sepolia":{"next":"5","pending":["0xab"]}}')).toEqual({
      'base-sepolia': { next: '5', pending: ['0xab'] },
    });
  });
  it('keeps the first-seen times and refuses damaged ones', () => {
    expect(
      parseState('{"base-sepolia":{"next":"5","pending":["0xab"],"since":{"0xab":7}}}')['base-sepolia']?.since,
    ).toEqual({ '0xab': 7 });
    expect(() => parseState('{"base-sepolia":{"next":"5","pending":["0xab"],"since":{"0xab":"x"}}}')).toThrow(
      'The state file is not a watch state.',
    );
  });
  it.each([
    'nope',
    '[1]',
    '{"mars":{"next":"1","pending":[]}}',
    '{"base-sepolia":{"next":"x","pending":[]}}',
    '{"base-sepolia":{"next":"1","pending":[1]}}',
  ])('refuses %s plainly', (text) => {
    expect(() => parseState(text)).toThrow('The state file is not a watch state.');
  });
});
