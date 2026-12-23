import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CHAINS } from '../burn/chains.ts';
import { ARRIVAL_HASH, DEPLOYMENTS, fakeLive } from '../live/fake.ts';
import { runWatch } from './cli.ts';
import type { Burn } from './reader.ts';

const TX = `0x${'a'.repeat(64)}` as const;
const burns: Burn[] = [{ tx: TX, block: 60n, amount: 1_000_000n, customerId: 43n }];
const live = () =>
  fakeLive({
    burnReader: (chain) => ({
      head: () => Promise.resolve(100n),
      burns: () => Promise.resolve(chain === 'base-sepolia' ? burns : []),
    }),
  });
const fresh = () => {
  const statePath = join(mkdtempSync(join(tmpdir(), 'watch-')), 'state.json');
  const io = {
    read: (path: string) => readFileSync(path, 'utf8'),
    write: (path: string, text: string) => {
      writeFileSync(path, text);
    },
    say: vi.fn(),
    sleep: () => Promise.resolve(),
  };
  return { statePath, io };
};

describe('inflowtrace watch --once', () => {
  it('delivers a burn, saves the state and prints one line per change', async () => {
    const { statePath, io } = fresh();
    const result = await runWatch(
      ['--once', '--state', statePath, ...Object.keys(CHAINS).flatMap((chain) => ['--from-block', `${chain}:50`])],
      io,
      live(),
    );
    expect(result.code).toBe(0);
    expect(result.out.split('\n')).toEqual([
      `base-sepolia burn ${TX}: 1 USDC, customer 43, waiting for Circle`,
      expect.stringContaining(`base-sepolia burn ${TX}: arrived on Stellar`) as string,
    ]);
    expect(result.out).toContain(ARRIVAL_HASH);
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(
      Object.fromEntries(Object.keys(CHAINS).map((chain) => [chain, { next: '101', pending: [] }])),
    );
  });

  it('checks the EVM key and hands the deposit addresses to the watch when a factory is recorded', async () => {
    const { statePath, io } = fresh();
    const preflight = vi.fn(() => 'G');
    const sweep = vi.fn(() => Promise.resolve(TX));
    const deposits = {
      chain: 'ethereum-sepolia' as const,
      customerIds: [43n],
      balance: () => Promise.resolve(3_000_000n),
      sweep,
    };
    const withFactory = fakeLive({
      preflight,
      depositSweeps: (chain) => (chain === 'ethereum-sepolia' ? deposits : undefined),
      deployments: () => ({
        ...DEPLOYMENTS,
        depositFactory: { address: `0x${'ab'.repeat(20)}`, initCodeHash: TX, deployTx: TX },
      }),
    });
    const result = await runWatch(['--once', '--state', statePath], io, withFactory);
    expect(preflight).toHaveBeenCalledWith({ evm: true });
    expect(sweep).toHaveBeenCalledWith(43n);
    expect(result.out).toContain('deposit address of customer 43: swept 3 USDC');
  });

  it('hands over the deposit addresses of both networks, and asks for the EVM key when only the Base Sepolia factory is recorded', async () => {
    const { statePath, io } = fresh();
    const preflight = vi.fn(() => 'G');
    const sweep = vi.fn(() => Promise.resolve(TX));
    const onBase = {
      chain: 'base-sepolia' as const,
      customerIds: [43n],
      balance: () => Promise.resolve(3_000_000n),
      sweep,
    };
    const baseOnly = fakeLive({
      preflight,
      depositSweeps: (chain) => (chain === 'base-sepolia' ? onBase : undefined),
      deployments: () => ({
        ...DEPLOYMENTS,
        baseDepositFactory: { address: `0x${'ab'.repeat(20)}`, initCodeHash: TX, deployTx: TX },
      }),
    });
    const result = await runWatch(['--once', '--state', statePath], io, baseOnly);
    expect(preflight).toHaveBeenCalledWith({ evm: true });
    expect(result.out).toContain('base-sepolia deposit address of customer 43: swept 3 USDC');
  });

  it('says so when a factory is recorded but no customer id is', async () => {
    const { statePath, io } = fresh();
    const none = {
      chain: 'ethereum-sepolia' as const,
      customerIds: [],
      balance: () => Promise.resolve(0n),
      sweep: vi.fn(),
    };
    const result = await runWatch(
      ['--once', '--state', statePath],
      io,
      fakeLive({ depositSweeps: (chain) => (chain === 'ethereum-sepolia' ? none : undefined) }),
    );
    expect(result.out).toContain('lists no issued customer ids');
  });

  it('asks for no EVM key without a factory', async () => {
    const preflight = vi.fn(() => 'G');
    await runWatch(['--once', '--state', fresh().statePath], fresh().io, fakeLive({ preflight }));
    expect(preflight).toHaveBeenCalledWith({ evm: false });
  });

  it('says plainly when nothing is waiting', async () => {
    const { statePath, io } = fresh();
    const result = await runWatch(['--once', '--state', statePath], io, fakeLive());
    expect(result.out).toContain('ethereum-sepolia: no saved state, starting at block');
    expect(result.out).toContain('No burns to our receiver are waiting.');
    expect(result.out).not.toContain('burn 0x');
    expect(result.code).toBe(0);
  });

  it('names the burns still waiting for Circle instead of saying nothing waits', async () => {
    const { statePath, io } = fresh();
    writeFileSync(
      statePath,
      JSON.stringify({
        ...Object.fromEntries(Object.keys(CHAINS).map((chain) => [chain, { next: '101', pending: [] }])),
        'base-sepolia': { next: '101', pending: [TX] },
      }),
    );
    const waiting = fakeLive({ attestOnce: () => Promise.resolve(undefined) });
    const result = await runWatch(['--once', '--state', statePath], io, waiting);
    expect(result).toEqual({ code: 0, out: `base-sepolia burn ${TX}: still waiting for Circle` });
  });

  it('names a waiting burn even when another chain prints its start line', async () => {
    const { statePath, io } = fresh();
    writeFileSync(statePath, JSON.stringify({ 'base-sepolia': { next: '101', pending: [TX] } }));
    const result = await runWatch(
      ['--once', '--state', statePath],
      io,
      fakeLive({ attestOnce: () => Promise.resolve(undefined) }),
    );
    expect(result.out).toContain('ethereum-sepolia: no saved state, starting at block');
    expect(result.out).toContain(`base-sepolia burn ${TX}: still waiting for Circle`);
  });

  it('refuses a state file that is not ours', async () => {
    const { statePath, io } = fresh();
    writeFileSync(statePath, '[]');
    const result = await runWatch(['--once', '--state', statePath], io, fakeLive());
    expect(result.code).toBe(1);
    expect(result.out).toContain('The state file is not a watch state.');
  });

  it.each([
    ['--interval', '1'],
    ['--interval', '3000000'],
    ['--interval', 'soon'],
    ['--from-block', 'mars:1'],
    ['--from-block', 'base-sepolia:x'],
    ['--chain', 'base-sepolia'],
  ])('rejects %s %s with the usage', async (...args) => {
    const result = await runWatch(args, fresh().io, fakeLive());
    expect(result.code).toBe(2);
    expect(result.out).toContain('Usage: inflowtrace watch');
  });
});
