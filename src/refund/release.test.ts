import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { fakeLive } from '../live/fake.ts';
import { PAYOUT_USAGE, RELEASE_USAGE, runPayout, runRelease } from './release.ts';
import { NONCE, STRAY, deskFiles, signedApproval } from './testing.ts';

const TO = Keypair.random().publicKey();
const DEPOSIT = 'ab'.repeat(32);
const missingKey = { preflight: () => { throw new Error('The program "stellar" was not found.'); } };

function releasing(overrides: Parameters<typeof fakeLive>[0] = {}, releasePaid = vi.fn(() => Promise.resolve('d'.repeat(64)))) {
  const files = deskFiles(signedApproval('credit'));
  const live = fakeLive({ releaseClient: () => ({ releasePaid, releaseUnrecorded: vi.fn() }), ...overrides });
  const run = (args = ['--stray', STRAY, '--deposits', 'deposits.json', '--to', TO]) => runRelease(args, (p) => files.get(p) ?? '', live);
  return { run, releasePaid };
}

function paying(overrides: Parameters<typeof fakeLive>[0] = {}, releaseUnrecorded = vi.fn(() => Promise.resolve('e'.repeat(64)))) {
  const live = fakeLive({ releaseClient: () => ({ releasePaid: vi.fn(), releaseUnrecorded }), ...overrides });
  const run = (args = ['--deposit', DEPOSIT, '--amount', '0.5', '--to', TO]) => runPayout(args, live);
  return { run, releaseUnrecorded };
}

describe('inflowtrace release', () => {
  it('releases the arrival of the deposit to the address named', async () => {
    const { run, releasePaid } = releasing();
    const result = await run();
    expect(result.code).toBe(0);
    expect(releasePaid).toHaveBeenCalledExactlyOnceWith(0, NONCE, TO);
    expect(result.out).toContain(`Released 0.1000000 USDC of deposit ${STRAY} to ${TO}.`);
    expect(result.out).toContain('d'.repeat(64));
  });

  it('shows a refusal of the contract as a plain sentence', async () => {
    const { run } = releasing({}, vi.fn(() => Promise.reject(new Error('Error(Contract, #8)'))));
    expect(await run()).toEqual({ code: 1, out: 'Release failed: The treasury refused: the arrival is neither a paid arrival nor a credited stray.\nNothing else was sent.' });
  });

  it('stops with a plain message when the stellar CLI or key is missing', async () => {
    const { run, releasePaid } = releasing(missingKey);
    expect(await run()).toEqual({ code: 1, out: 'Cannot start: The program "stellar" was not found.\nNothing was run.' });
    expect(releasePaid).not.toHaveBeenCalled();
  });

  it('refuses a deposit that is not in the file and an address that is not one', async () => {
    const { run, releasePaid } = releasing();
    expect((await run(['--stray', 'f'.repeat(64), '--deposits', 'deposits.json', '--to', TO])).out).toBe(`Refused: no deposit ${'f'.repeat(64)} in deposits.json.`);
    expect((await run(['--stray', STRAY, '--deposits', 'deposits.json', '--to', 'nowhere'])).out).toBe('Refused: nowhere is not a Stellar address.');
    expect(releasePaid).not.toHaveBeenCalled();
  });

  it('exits 2 with the usage when an option is missing', async () => {
    expect(await releasing().run(['--stray', STRAY])).toEqual({ code: 2, out: `Usage: ${RELEASE_USAGE}` });
  });
});

describe('inflowtrace payout', () => {
  it('pays out the amount for the deposit to the address named', async () => {
    const { run, releaseUnrecorded } = paying();
    const result = await run();
    expect(result.code).toBe(0);
    expect(releaseUnrecorded).toHaveBeenCalledExactlyOnceWith(5_000_000n, TO, DEPOSIT);
    expect(result.out).toContain(`Paid out 0.5 USDC for deposit ${DEPOSIT} to ${TO}.`);
    expect(result.out).toContain('e'.repeat(64));
  });

  it('shows a deposit that was already paid out as a plain sentence', async () => {
    const { run } = paying({}, vi.fn(() => Promise.reject(new Error('Error(Contract, #11)'))));
    expect(await run()).toEqual({ code: 1, out: 'Payout failed: The treasury refused: that deposit was already paid out.\nNothing else was sent.' });
  });

  it('stops with a plain message when the stellar CLI or key is missing', async () => {
    const { run, releaseUnrecorded } = paying(missingKey);
    expect(await run()).toEqual({ code: 1, out: 'Cannot start: The program "stellar" was not found.\nNothing was run.' });
    expect(releaseUnrecorded).not.toHaveBeenCalled();
  });

  it.each([
    [['--deposit', 'abc', '--amount', '1', '--to', TO], 'Refused: the deposit must be a transaction hash of 64 hex digits.'],
    [['--deposit', DEPOSIT, '--amount', '0', '--to', TO], 'Refused: the amount must be more than zero, in whole USDC with up to 7 decimals.'],
    [['--deposit', DEPOSIT, '--amount', '-1', '--to', TO], 'Refused: the amount must be more than zero, in whole USDC with up to 7 decimals.'],
    [['--deposit', DEPOSIT, '--amount', '1', '--to', 'nowhere'], 'Refused: nowhere is not a Stellar address.'],
  ])('refuses %j before sending anything', async (args, out) => {
    const { run, releaseUnrecorded } = paying();
    expect(await run(args)).toEqual({ code: 1, out });
    expect(releaseUnrecorded).not.toHaveBeenCalled();
  });

  it('exits 2 with the usage when an option is missing', async () => {
    expect(await paying().run(['--deposit', DEPOSIT])).toEqual({ code: 2, out: `Usage: ${PAYOUT_USAGE}` });
  });
});
