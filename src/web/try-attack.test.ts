import { describe, expect, it, vi } from 'vitest';
import { mainAttacks, type Call, type Simulate } from '../attack/attack.ts';
import pinned from '../../data/attack-deposits.json' with { type: 'json' };
import { config } from './testing.ts';
import { TRIES, tryAttack, verdictView } from './try-attack.ts';

const EXPECTED = ['#1', '#3', '#10', '#6002'];

const answering =
  (error: string | undefined, calls: Call[] = []): Simulate =>
  (call) => {
    calls.push(call);
    return Promise.resolve(call.method === 'balance' ? { error: undefined, value: 5_000_000n } : { error });
  };

describe('tryAttack', () => {
  it('names four attacks that the attack check defines', () => {
    const { treasury, receiver, deployer } = config.deployments;
    const names = mainAttacks({
      ...pinned,
      balance: 1n,
      treasury: treasury.id,
      receiver: receiver.id,
      admin: deployer,
      approver: deployer,
    });
    expect(TRIES.map(({ attack }) => names.some(({ name }) => name === attack))).toEqual([true, true, true, true]);
  });

  it.each(EXPECTED.map((code, i) => [i, code] as const))('shows attack %i refused with error %s', async (i, code) => {
    const calls: Call[] = [];
    const verdict = await tryAttack(i, config, answering(`HostError: Error(Contract, ${code})`, calls));
    const view = verdictView(verdict);
    expect(view.tone).toBe('ok');
    expect(view.html).toContain('Refused by the contract.');
    expect(view.html).toContain(`Error ${code}.`);
    expect(view.html).toContain(`stellar.expert/explorer/testnet/contract/${calls[1]?.contract ?? ''}`);
  });

  it('never says refused when the network fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const view = verdictView(await tryAttack(0, config, () => Promise.reject(new Error('fetch failed'))));
    expect(view.tone).toBe('warn');
    expect(view.html).toContain('could not run');
    expect(view.html).not.toMatch(/refused/i);
  });

  it('says Accepted in red when the contract accepts', async () => {
    const view = verdictView(await tryAttack(2, config, answering(undefined)));
    expect(view.tone).toBe('bad');
    expect(view.html).toContain('<b>Accepted.</b>');
  });

  it('does not call another error a refusal', async () => {
    const view = verdictView(await tryAttack(1, config, answering('HostError: Error(Contract, #1)')));
    expect(view.tone).toBe('warn');
    expect(view.html).not.toContain('Refused by the contract');
  });
});
