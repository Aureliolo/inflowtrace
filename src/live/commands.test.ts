import { describe, expect, it, vi } from 'vitest';
import { CHAINS } from '../burn/chains.ts';
import { ARRIVAL_HASH, DEPLOYMENTS, fakeLive } from './fake.ts';
import { runBurn as run, runRelay } from './commands.ts';
import type { Live } from './live.ts';
import { runW } from './w.ts';

describe('inflowtrace w', () => {
  it('prints the W address of the customer on the treasury', () => {
    expect(runW(['43'], fakeLive().deployments)).toEqual({
      code: 0,
      out: 'WDHYX4EQACINBOFBWWHE723RY6XKXGTRNIOQGQZQKR4I4FFRKOG2IAAAAAAAAAAAFNY2O',
    });
  });
  it('rejects a flag and extra arguments', () => {
    expect(runW(['43', '--x'], fakeLive().deployments).out).toBe(
      '--x is not an option of this command.\nUsage: inflowtrace w <customerId> [--deployments <file>]',
    );
    expect(runW(['43', '44'], fakeLive().deployments).code).toBe(2);
  });
  it('exits 2 on a missing or non-numeric customer id', () => {
    expect(runW([], fakeLive().deployments).code).toBe(2);
    expect(runW(['abc'], fakeLive().deployments).code).toBe(2);
  });
  it.each([['-1'], ['99999999999999999999999'], ['18446744073709551616']])(
    'says plainly that %s is not a customer id',
    (id) => {
      const result = runW([id], fakeLive().deployments);
      expect(result.code).toBe(2);
      expect(result.out).toBe(
        'The customer id must be a whole number from 0 to 18446744073709551615.\nUsage: inflowtrace w <customerId> [--deployments <file>]',
      );
    },
  );
  it('accepts the largest customer id', () => {
    expect(runW(['18446744073709551615'], fakeLive().deployments).code).toBe(0);
  });
});

const BURN_TX = `0x${'ab'.repeat(32)}`;
const issued = JSON.stringify({
  treasury: { assets: [] },
  customers: [{ id: '43', label: 'Alice Ltd', knownSenders: [], usualAmounts: [], openInvoices: [] }],
});
const burn = (args: string[], live: Live) =>
  run(args.includes('--any-customer') ? args : [...args, '--customers', 'customers.json'], live, () => issued);

describe('inflowtrace burn', () => {
  const args = ['--chain', 'eth-sepolia', '--amount', '1', '--customer', '43'];

  it('runs the guard, then sends the planned call and prints the hash', async () => {
    const live = fakeLive();
    const result = await burn(args, live);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Burn sent: 0x${'1'.repeat(64)}`);
    expect(live.sendBurn).toHaveBeenCalledWith(
      expect.objectContaining({
        chain: 'ethereum-sepolia',
        amount: 1_000_000n,
        burnToken: CHAINS['ethereum-sepolia'].usdc,
        hookData: '0x000000000000002b',
      }),
    );
  });

  it('with --fast grosses the amount up, caps the fee and mints at the fast threshold', async () => {
    const live = fakeLive();
    const result = await burn([...args, '--fast'], live);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      'Fast transfer: burning 1.000156 USDC with a fee limit of 0.000156 so at least 1 arrives.',
    );
    expect(live.fastFeeBps).toHaveBeenCalledWith('ethereum-sepolia');
    expect(live.sendBurn).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 1_000_156n, maxFee: 156n, minFinalityThreshold: 1000 }),
    );
  });

  it('refuses a sub-unit amount with --fast just as without it', async () => {
    const live = fakeLive();
    const typed = [
      '--chain',
      'eth-sepolia',
      '--amount',
      '1.0000004',
      '--customer',
      '43',
      '--any-customer',
      '--dry-run',
    ];
    const plain = await burn(typed, live);
    const fast = await burn([...typed, '--fast'], live);
    expect(plain.code).toBe(1);
    expect(fast).toEqual(plain);
    expect(live.fastFeeBps).not.toHaveBeenCalled();
  });

  it('without --fast stays on the finalized path and never asks for a fee', async () => {
    const live = fakeLive();
    await burn(args, live);
    expect(live.fastFeeBps).not.toHaveBeenCalled();
    expect(live.sendBurn).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 1_000_000n, maxFee: 0n, minFinalityThreshold: 2000 }),
    );
  });

  it("sends nothing when Circle's fee is refused", async () => {
    const live = fakeLive({ fastFeeBps: () => Promise.reject(new Error('Refused: Circle asks 50 basis points.')) });
    const result = await burn([...args, '--fast'], live);
    expect(result).toEqual({ code: 1, out: 'Refused: Circle asks 50 basis points.' });
    expect(live.sendBurn).not.toHaveBeenCalled();
  });

  it('refuses a customer id that was never issued, and sends nothing', async () => {
    const live = fakeLive();
    const result = await burn(['--chain', 'eth-sepolia', '--amount', '1', '--customer', '44'], live);
    expect(result.code).toBe(1);
    expect(result.out).toContain('UNKNOWN_CUSTOMER_ID');
    expect(live.sendBurn).not.toHaveBeenCalled();
  });

  it('refuses to send without a customers file or --any-customer, and says why', async () => {
    const live = fakeLive();
    const result = await run(args, live, () => issued);
    expect(result.code).toBe(1);
    expect(result.out).toContain('--customers');
    expect(result.out).toContain('--any-customer');
    expect(live.sendBurn).not.toHaveBeenCalled();
  });

  it('uses the customers recorded with the deployment when no file is given', async () => {
    const recorded = (): Live => fakeLive({ deployments: () => ({ ...DEPLOYMENTS, customerIds: ['43'] }) });
    const dry = await run([...args, '--dry-run'], recorded(), () => '');
    expect(dry).toMatchObject({ code: 0 });
    expect(dry.out).not.toContain('UNSAFE');
    const unissued = await run(
      ['--chain', 'eth-sepolia', '--amount', '1', '--customer', '44', '--dry-run'],
      recorded(),
      () => '',
    );
    expect(unissued.out).toContain('UNKNOWN_CUSTOMER_ID');
    const any = await run(
      ['--chain', 'eth-sepolia', '--amount', '1', '--customer', '44', '--any-customer', '--dry-run'],
      recorded(),
      () => '',
    );
    expect(any.code).toBe(0);
  });

  it('reports a bad chain, amount or customer for what it is, before the customer-list refusal', async () => {
    const bare = (rest: string[]) => run(rest, fakeLive(), () => issued);
    expect((await bare(['--chain', 'solana', '--amount', '1', '--customer', '43'])).out).toMatch(
      /^The chain must be one of/,
    );
    expect((await bare(['--chain', 'base-sepolia', '--customer', '43'])).out).toMatch(/^The amount is required/);
    expect((await bare(['--chain', 'base-sepolia', '--amount', '1', '--customer', 'x'])).out).toMatch(
      /^The customer id must be/,
    );
    const zero = await bare(['--chain', 'base-sepolia', '--amount', '0', '--customer', '43']);
    expect(zero.out).toContain('AMOUNT_ZERO');
    expect(zero.out).not.toContain('cannot tell');
  });

  it('refuses a burn below the minimum the desk attributes', async () => {
    const live = fakeLive();
    const result = await burn(['--chain', 'base-sepolia', '--amount', '0.1', '--customer', '43'], live);
    expect(result.code).toBe(1);
    expect(result.out).toContain('AMOUNT_BELOW_MINIMUM');
    expect(live.sendBurn).not.toHaveBeenCalled();
  });

  it('sends a dust burn only with --allow-dust and says it is unsafe', async () => {
    const live = fakeLive();
    const result = await burn(
      ['--chain', 'eth-sepolia', '--amount', '0.5', '--customer', '43', '--allow-dust', '--fast'],
      live,
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain('--allow-dust');
    expect(live.sendBurn).toHaveBeenCalledWith(expect.objectContaining({ amount: 500_078n }));
  });

  it('keeps every other refusal when --allow-dust is given', async () => {
    const live = fakeLive();
    const result = await burn(['--chain', 'eth-sepolia', '--amount', '0.5', '--customer', '44', '--allow-dust'], live);
    expect(result.code).toBe(1);
    expect(result.out).toContain('UNKNOWN_CUSTOMER_ID');
    expect(result.out).not.toContain('AMOUNT_BELOW_MINIMUM');
    expect(live.sendBurn).not.toHaveBeenCalled();
  });

  it('sends for an unissued id with --any-customer and says it is unsafe', async () => {
    const live = fakeLive();
    const result = await burn(['--chain', 'eth-sepolia', '--amount', '1', '--customer', '44', '--any-customer'], live);
    expect(result.code).toBe(0);
    expect(result.out).toContain('UNSAFE');
    expect(live.sendBurn).toHaveBeenCalledOnce();
  });

  it('sends nothing on a dry run', async () => {
    const live = fakeLive();
    const result = await burn([...args, '--dry-run'], live);
    expect(result).toMatchObject({ code: 0 });
    expect(result.out).toContain('Dry run');
    expect(live.sendBurn).not.toHaveBeenCalled();
  });

  it('refuses without sending when the guard refuses', async () => {
    const live = fakeLive();
    const result = await burn(['--chain', 'base-sepolia', '--amount', '0', '--customer', '43'], live);
    expect(result.code).toBe(1);
    expect(result.out).toContain('AMOUNT_ZERO');
    expect(live.sendBurn).not.toHaveBeenCalled();
  });

  it('exits 2 on an unknown chain, a missing amount or a bad customer', async () => {
    expect((await burn(['--chain', 'solana', '--amount', '1', '--customer', '43'], fakeLive())).code).toBe(2);
    expect((await burn(['--chain', 'base-sepolia', '--customer', '43'], fakeLive())).code).toBe(2);
    expect((await burn(['--chain', 'base-sepolia', '--amount', '1', '--customer', '-1'], fakeLive())).code).toBe(2);
  });

  it('words option errors itself and never shows the parser text', async () => {
    const base = ['--chain', 'base-sepolia'];
    const unknown = await burn([...base, '--amount', '1', '--customer', '43', '--nope'], fakeLive());
    expect(unknown).toMatchObject({ code: 2 });
    expect(unknown.out).toMatch(/^--nope is not an option of this command\.\nUsage: inflowtrace burn/);
    expect(unknown.out).not.toMatch(/ERR_|ambiguous/);
    const noValue = await burn(['--chain'], fakeLive());
    expect(noValue.out).toMatch(/^--chain needs a value\.\nUsage: inflowtrace burn/);
    const customer = await burn([...base, '--amount', '1', '--customer', '-1'], fakeLive());
    expect(customer.code).toBe(2);
    expect(customer.out).toMatch(/^The customer id must be a whole number/);
    const spaced = await burn([...base, '--amount', '-1', '--customer', '43'], fakeLive());
    const joined = await burn([...base, '--amount=-1', '--customer', '43'], fakeLive());
    expect(spaced).toEqual(joined);
    expect(spaced.out).not.toMatch(/options are not valid/);
    const chain = await burn(['--chain', 'solana', '--amount', '1', '--customer', '43'], fakeLive());
    expect(chain.out).toMatch(/^The chain must be one of/);
  });

  it('exits 1 with the reason when the send fails', async () => {
    const live = fakeLive({ sendBurn: vi.fn(() => Promise.reject(new Error('insufficient funds'))) });
    expect(await burn(args, live)).toEqual({ code: 1, out: 'insufficient funds' });
  });
});

describe('inflowtrace relay', () => {
  it('waits for the attestation, delivers once and prints the arrival', async () => {
    const live = fakeLive();
    const result = await runRelay(['--chain', 'base-sepolia', BURN_TX], live);
    expect(live.attest).toHaveBeenCalledWith('base-sepolia', BURN_TX);
    expect(result.code).toBe(0);
    expect(result.out).toContain('Arrived: 1.0000000 USDC to W');
    expect(result.out).toContain('(customer 43)');
    expect(result.out).toContain(ARRIVAL_HASH);
  });

  it('says so when the burn was delivered before', async () => {
    const live = fakeLive({
      receiveClient: () => ({ receive: () => Promise.reject(new Error('Error(Contract, #6908)')) }),
    });
    const result = await runRelay(['--chain', 'base-sepolia', BURN_TX], live);
    expect(result).toMatchObject({ code: 0 });
    expect(result.out).toContain('Already delivered');
  });

  it('exits 1 when delivery fails or the attestation never comes', async () => {
    const failing = fakeLive({ receiveClient: () => ({ receive: () => Promise.reject(new Error('boom')) }) });
    expect(await runRelay(['--chain', 'base-sepolia', BURN_TX], failing)).toEqual({
      code: 1,
      out: 'Delivery failed: boom',
    });
    const late = fakeLive({ attest: () => Promise.reject(new Error('No attestation')) });
    expect(await runRelay(['--chain', 'base-sepolia', BURN_TX], late)).toEqual({ code: 1, out: 'No attestation' });
  });

  it('refuses a burn hash that is not 0x and 64 hex digits, before any lookup', async () => {
    const live = fakeLive();
    const result = await runRelay(['--chain', 'base-sepolia', '0xdead'], live);
    expect(result.code).toBe(2);
    expect(result.out).toContain('0x followed by 64 hex digits');
    expect(live.attest).not.toHaveBeenCalled();
  });

  it('stops before any step when a key or the stellar CLI is missing', async () => {
    const live = fakeLive({
      preflight: () => {
        throw new Error('The program "stellar" was not found.');
      },
    });
    expect(await runRelay(['--chain', 'base-sepolia', BURN_TX], live)).toEqual({
      code: 1,
      out: 'Cannot start: The program "stellar" was not found.\nNothing was run.',
    });
    expect(live.attest).not.toHaveBeenCalled();
  });

  it('exits 2 without a hash or chain', async () => {
    expect((await runRelay(['--chain', 'base-sepolia'], fakeLive())).code).toBe(2);
    expect((await runRelay([BURN_TX], fakeLive())).code).toBe(2);
  });
});
