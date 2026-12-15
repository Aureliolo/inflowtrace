import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ARRIVAL_EVENTS, fakeLive } from '../live/fake.ts';
import { runDemo, type DemoIo } from './run.ts';

const fixtures = fileURLToPath(new URL('../../test/fixtures/demo', import.meta.url));

function io(overrides: Partial<DemoIo> = {}): DemoIo {
  return {
    read: (path) => readFileSync(path, 'utf8'),
    write: vi.fn(),
    live: () => fakeLive(),
    fixtures,
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
    ...overrides,
  };
}

describe('demo replay', () => {
  it('tells who paid and which customer it reached from the recorded arrival', async () => {
    const { code, out } = await runDemo([], io());
    expect(code).toBe(0);
    expect(out).toContain('PAID  0x9ef25130...182fc6 on Ethereum Sepolia sent 1.0000000 USDC.');
    expect(out).toContain('It reached Alice Ltd (customer 43)');
  });

  it('gives every stray a reason, ranked likely owners and a signed decision', async () => {
    const { out } = await runDemo([], io());
    expect(out).toMatch(/STRAY[^\n]*\n {2}Reason PLAIN_TREASURY_ADDRESS/);
    expect(out).toContain('Reason HOOK_RECIPIENT_INVALID');
    expect(out).toContain('1. Dana BV (id 258), score 50');
    expect(out).toContain('Decision: credit customer 258 (Dana BV).');
    expect(out).toContain('Reason NO_MEMO');
    expect(out).toContain('No likely owner.');
    expect(out).toMatch(/Decision: refund to GDKUEB62DF\.\.\.UNUPKW on stellar\./);
    expect(out).not.toContain('signature INVALID');
    expect(out.match(/signature valid/g)?.length).toBe(out.match(/STRAY/g)?.length);
  });

  it('exits 2 on an unknown flag', async () => {
    expect((await runDemo(['--nope'], io())).code).toBe(2);
  });

  it('exits 1 with the reason when a fixture cannot be read', async () => {
    const result = await runDemo([], io({ read: () => { throw new Error('missing'); } }));
    expect(result).toEqual({ code: 1, out: 'demo failed: missing' });
  });
});

describe('demo --live', () => {
  it('burns a guarded payment and a bypassed stray, relays both and saves the record', async () => {
    const live = fakeLive();
    const write = vi.fn();
    const say = vi.fn();
    const { code, out } = await runDemo(['--live', '--record', 'run.json'], io({ live: () => live, write, say }));
    expect(code).toBe(0);
    const burns = vi.mocked(live.sendBurn).mock.calls.map(([call]) => call.hookData);
    expect(burns).toEqual(['0x000000000000002b', '0xdeadbeef']);
    expect(say.mock.calls.flat().join('\n')).toContain('GUARD BYPASSED');
    expect(say.mock.calls.flat().join('\n')).toContain('HOOK_NOT_CUSTOMER_ID');
    expect(live.attest).toHaveBeenCalledTimes(2);
    const saved = JSON.parse(write.mock.calls[0]?.[1] as string) as { burnTx: string; events: string[] }[];
    expect(saved.map((a) => a.burnTx)).toEqual(['0x' + '1'.repeat(64), '0x' + '2'.repeat(64)]);
    expect(saved[0]?.events).toEqual(ARRIVAL_EVENTS);
    expect(out).toContain('Live testnet run.');
  });

  it('stops with the reason when a delivery does not complete', async () => {
    const live = fakeLive({ receiveClient: () => ({ receive: () => Promise.reject(new Error('Error(Contract, #6908)')) }) });
    const result = await runDemo(['--live'], io({ live: () => live }));
    expect(result.code).toBe(1);
    expect(result.out).toContain('did not complete');
  });
});
