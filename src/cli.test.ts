import { readFileSync } from 'node:fs';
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
  it('lists every command and exits 2 on bad usage', async () => {
    const r = await run(['nothing'], io());
    expect(r.code).toBe(2);
    for (const word of ['guard check', 'recover', 'w <customerId>', 'burn --chain', 'relay --chain', 'demo', 'deploy']) expect(r.out).toContain(word);
    expect((await run(['guard'], io())).code).toBe(2);
    expect((await run(['recover'], io())).code).toBe(2);
  });

  it('routes w, burn and relay to the live commands', async () => {
    expect((await run(['w', '43'], io())).out).toMatch(/^W/);
    expect((await run(['burn', '--chain', 'base-sepolia', '--amount', '1', '--customer', '43', '--dry-run'], io())).out).toContain('Dry run');
    expect((await run(['relay', '--chain', 'base-sepolia', '0xabc'], io())).out).toContain('arrived');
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
    expect(r).toEqual({ code: 1, out: 'deploy failed: no cli' });
  });
});
