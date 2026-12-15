import { describe, expect, it, vi } from 'vitest';
import { CHAINS } from '../burn/chains.ts';
import { ARRIVAL_HASH, fakeLive } from './fake.ts';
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
  it('exits 2 on a missing or non-numeric customer id', () => {
    expect(runW([], fakeLive().deployments).code).toBe(2);
    expect(runW(['abc'], fakeLive().deployments).code).toBe(2);
  });
  it.each([['-1'], ['99999999999999999999999'], ['18446744073709551616']])('says plainly that %s is not a customer id', (id) => {
    const result = runW([id], fakeLive().deployments);
    expect(result.code).toBe(2);
    expect(result.out).toBe('The customer id must be a whole number from 0 to 18446744073709551615.\nUsage: inflowtrace w <customerId>');
  });
  it('accepts the largest customer id', () => {
    expect(runW(['18446744073709551615'], fakeLive().deployments).code).toBe(0);
  });
});

const issued = JSON.stringify({
  treasury: { assets: [], minAmount: '0' },
  customers: [{ id: '43', label: 'Alice Ltd', knownSenders: [], usualAmounts: [], openInvoices: [] }],
});
const burn = (args: string[], live: Live) => run(args.includes('--any-customer') ? args : [...args, '--customers', 'customers.json'], live, () => issued);

describe('inflowtrace burn', () => {
  const args = ['--chain', 'eth-sepolia', '--amount', '1', '--customer', '43'];

  it('runs the guard, then sends the planned call and prints the hash', async () => {
    const live = fakeLive();
    const result = await burn(args, live);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Burn sent: 0x${'1'.repeat(64)}`);
    expect(live.sendBurn).toHaveBeenCalledWith(
      expect.objectContaining({ chain: 'ethereum-sepolia', amount: 1_000_000n, burnToken: CHAINS['ethereum-sepolia'].usdc, hookData: '0x000000000000002b' }),
    );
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
    expect(unknown.out).toMatch(/^The options are not valid/);
    expect(unknown.out).not.toMatch(/ERR_|ambiguous|Unknown option/);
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
    const result = await runRelay(['--chain', 'base-sepolia', '0xabc'], live);
    expect(live.attest).toHaveBeenCalledWith('base-sepolia', '0xabc');
    expect(result.code).toBe(0);
    expect(result.out).toContain('Arrived: 1.0000000 USDC to W');
    expect(result.out).toContain('(customer 43)');
    expect(result.out).toContain(ARRIVAL_HASH);
  });

  it('says so when the burn was delivered before', async () => {
    const live = fakeLive({ receiveClient: () => ({ receive: () => Promise.reject(new Error('Error(Contract, #6908)')) }) });
    const result = await runRelay(['--chain', 'base-sepolia', '0xabc'], live);
    expect(result).toMatchObject({ code: 0 });
    expect(result.out).toContain('Already delivered');
  });

  it('exits 1 when delivery fails or the attestation never comes', async () => {
    const failing = fakeLive({ receiveClient: () => ({ receive: () => Promise.reject(new Error('boom')) }) });
    expect(await runRelay(['--chain', 'base-sepolia', '0xabc'], failing)).toEqual({ code: 1, out: 'Delivery failed: boom' });
    const late = fakeLive({ attest: () => Promise.reject(new Error('No attestation')) });
    expect(await runRelay(['--chain', 'base-sepolia', '0xabc'], late)).toEqual({ code: 1, out: 'No attestation' });
  });

  it('exits 2 without a hash or chain', async () => {
    expect((await runRelay(['--chain', 'base-sepolia'], fakeLive())).code).toBe(2);
    expect((await runRelay(['0xabc'], fakeLive())).code).toBe(2);
  });
});
