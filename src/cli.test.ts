import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { run, type Io } from './cli.ts';
import { DEPLOYMENTS, fakeLive } from './live/fake.ts';

function io(overrides: Partial<Io> = {}): Io {
  return {
    read: () => '',
    write: vi.fn(),
    env: {},
    exec: () => ({ stdout: '', stderr: '' }),
    live: () => fakeLive(),
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
    ...overrides,
  };
}

describe('inflowtrace CLI', () => {
  it.each([['--help'], ['-h'], ['help']])('prints one line per command for %s and exits 0', async (flag) => {
    const r = await run([flag], io());
    expect(r.code).toBe(0);
    const lines = r.out.split('\n').filter((line) => /^ {2}\w+ {2,}\S/.test(line));
    expect(lines.map((line) => line.trim().split(' ')[0])).toEqual(['guard', 'recover', 'w', 'burn', 'relay', 'demo', 'deploy']);
    expect(lines.every((line) => line.endsWith('.'))).toBe(true);
  });

  it('starts under plain node, which strips the types itself', () => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/inflowtrace.js', import.meta.url)), '--help'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Commands:');
  }, 30_000);

  it('prints the help and exits 2 with no arguments', async () => {
    const r = await run([], io());
    expect(r.code).toBe(2);
    expect(r.out).toContain('Commands:');
  });

  it('names an unknown command first, then lists the commands', async () => {
    const r = await run(['frobnicate'], io());
    expect(r.code).toBe(2);
    expect(r.out.startsWith('Unknown command: frobnicate\n')).toBe(true);
    expect(r.out).toContain('Commands:');
    expect((await run(['toString'], io())).out).toContain('Unknown command: toString');
  });

  it.each([
    ['guard', 'inflowtrace guard check <plan.json> [--json]', '--json'],
    ['recover', 'inflowtrace recover <deposits.json> <customers.json>', '<deposits.json>'],
    ['w', 'inflowtrace w <customerId>', '<customerId>'],
    ['burn', 'inflowtrace burn --chain <ethereum-sepolia|base-sepolia>', '--dry-run'],
    ['relay', 'inflowtrace relay --chain <ethereum-sepolia|base-sepolia> <burnTxHash>', '<burnTxHash>'],
    ['demo', 'inflowtrace demo [--live]', '--record <file>'],
    ['deploy', 'inflowtrace deploy', 'STELLAR_IDENTITY'],
  ])('prints the usage and options of %s for --help', async (command, usage, option) => {
    for (const flag of ['--help', '-h']) {
      const r = await run([command, flag], io());
      expect(r.code).toBe(0);
      expect(r.out).toContain(`Usage: ${usage}`);
      expect(r.out).toContain('Options:');
      expect(r.out).toContain(option);
    }
  }, 30_000);

  it('still exits 2 when a command lacks its arguments', async () => {
    expect((await run(['guard'], io())).code).toBe(2);
    expect((await run(['recover'], io())).code).toBe(2);
  });

  it('routes w, burn and relay to the live commands', async () => {
    const noLive = io({ read: () => JSON.stringify(DEPLOYMENTS), live: () => { throw new Error('w needs no live access'); } });
    expect((await run(['w', '43'], noLive)).out).toMatch(/^W/);
    expect((await run(['burn', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--dry-run'], io())).out).toContain('Dry run');
    expect((await run(['relay', '--chain', 'base-sepolia', '0xabc'], io())).out).toContain('Arrived');
  });

  it('runs the replay demo from the recorded fixtures', async () => {
    const r = await run(['demo'], io({ read: (path) => readFileSync(path, 'utf8') }));
    expect(r.code).toBe(0);
    expect(r.out).toContain('STRAY');
  });

  it('deploys and writes the record to docs/deployments.json', async () => {
    const write = vi.fn();
    const exec = vi.fn((_: string, args: string[]) =>
      args[1] === 'upload' ? { stdout: 'aa\n', stderr: `/tx/${'a'.repeat(64)}` } : args[1] === 'deploy' ? { stdout: `${DEPLOYMENTS.receiver.id}\n`, stderr: `/tx/${'b'.repeat(64)}` } : { stdout: 'GX\n', stderr: '' },
    );
    const r = await run(['deploy'], io({ write, exec }));
    expect(r.code).toBe(0);
    expect(write.mock.calls[0]?.[0]).toMatch(/docs[\\/]deployments\.json$/);
    expect(r.out).toContain(DEPLOYMENTS.receiver.id);
  });

  it('reports a failed deploy', async () => {
    const r = await run(['deploy'], io({ exec: () => { throw new Error('no cli'); } }));
    expect(r).toEqual({ code: 1, out: 'Deploy failed: no cli' });
  });
});
