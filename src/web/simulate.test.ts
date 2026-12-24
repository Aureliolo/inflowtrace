import { Account, Networks, nativeToScVal, type rpc, type Transaction } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { forgetChanged, simulationHtml, trialRuns, trySettlement } from './simulate.ts';
import { config, stray } from './testing.ts';

const SOURCE = config.deployments.deployer;
const TREASURY = config.deployments.treasury.id;

const event = (name: string, data: Record<string, bigint>) => ({
  event: { body: { v0: { topics: [nativeToScVal(name, { type: 'symbol' })], data: nativeToScVal(data) } } },
});

function fake(reply: unknown) {
  const simulateTransaction = vi.fn<(tx: Transaction) => Promise<rpc.Api.SimulateTransactionResponse>>(() =>
    Promise.resolve(reply as rpc.Api.SimulateTransactionResponse),
  );
  const getAccount = vi.fn((address: string) => Promise.resolve(new Account(address, '1')));
  return { server: { simulateTransaction, getAccount }, simulateTransaction, getAccount };
}

const run = (
  action: Parameters<typeof trySettlement>[0],
  server: Parameters<typeof trySettlement>[2],
  item = stray(),
) => trySettlement(action, item, server, TREASURY, SOURCE, Networks.TESTNET);

describe('trySettlement', () => {
  it('simulates settle_credit from the public account and reads the events', async () => {
    const { server, simulateTransaction, getAccount } = fake({
      transactionData: {},
      minResourceFee: '3910208',
      events: [event('fn_call', {}), event('credited', { amount: 1_100_022n, customer_id: 43n })],
    });
    const result = await run({ kind: 'credit', customerId: 43n }, server);
    expect(result).toEqual({
      ok: true,
      events: ['Credit: <span title="0.1100022">0.11</span> USDC would be booked to Customer 43.'],
    });
    expect(getAccount).toHaveBeenCalledExactlyOnceWith(SOURCE);
    expect(simulateTransaction).toHaveBeenCalledOnce();
    const sent = simulateTransaction.mock.calls[0]?.[0];
    expect(atob(sent?.toXdr() ?? '')).toContain('settle_credit');
  });

  it('simulates settle_refund and says the payer gets the burn', async () => {
    const { server, simulateTransaction } = fake({
      transactionData: {},
      minResourceFee: '100',
      events: [event('refunded', { amount: 15_000_000n })],
    });
    const result = await run({ kind: 'refund' }, server);
    expect(result).toEqual({
      ok: true,
      events: ['Refund: <span title="1.50">1.50</span> USDC would go back to the sender.'],
    });
    expect(atob(simulateTransaction.mock.calls[0]?.[0].toXdr() ?? '')).toContain('settle_refund');
  });

  it('puts the contract refusal in words', async () => {
    const result = await run({ kind: 'refund' }, fake({ error: 'HostError: Error(Contract, #3)', events: [] }).server);
    expect(result).toEqual({ ok: false, message: 'The treasury refused: the arrival was already settled.' });
  });

  it('reports a network fault as no result, not as a refusal', async () => {
    const { server } = fake({});
    server.simulateTransaction.mockRejectedValueOnce(new Error('fetch failed'));
    const result = await run({ kind: 'refund' }, server);
    expect(result).toEqual({ ok: false, unavailable: true, message: 'The testnet could not be reached.' });
    expect(simulationHtml(result)).toMatch(/check could not run\. The testnet could not be reached\./);
    expect(simulationHtml(result)).not.toMatch(/would refuse/);
  });

  it('blames the testnet, not the account, when the account read fails', async () => {
    const { server } = fake({});
    server.getAccount.mockRejectedValueOnce(new Error('Account not found: GBP5'));
    expect(await run({ kind: 'refund' }, server)).toEqual({
      ok: false,
      unavailable: true,
      message: 'The testnet could not be reached.',
    });
  });

  it('simulates nothing for a stray with no arrival on chain', async () => {
    const item = stray();
    const { server, simulateTransaction } = fake({});
    const result = await run({ kind: 'refund' }, server, {
      ...item,
      deposit: { ...item.deposit, chain: { network: 'testnet', ledger: 1, eventId: 'e' } },
    });
    expect(result).toEqual({ ok: false, message: 'The deposit has no arrival on chain.' });
    expect(simulateTransaction).not.toHaveBeenCalled();
  });
});

describe('simulationHtml', () => {
  it('says in one or two plain lines what the decision would do and that nothing was sent', () => {
    const html = simulationHtml({ ok: true, events: ['Refund: 1.00 USDC would go back to the sender.'] });
    expect(html).toBe(
      '<div>Refund: 1.00 USDC would go back to the sender.</div><div>This was only a check. Nothing was sent.</div>',
    );
    expect(html).not.toMatch(/approver|simulat|XLM|fee/i);
    expect(simulationHtml({ ok: true, events: [] })).toBe(
      '<div>The treasury would accept this.</div><div>This was only a check. Nothing was sent.</div>',
    );
  });

  it('says a refusal or an unreachable testnet once, with nothing sent', () => {
    expect(simulationHtml({ ok: false, message: 'The treasury refused: x.' })).toMatch(
      /would refuse: The treasury refused: x\..*Nothing was sent\.$/s,
    );
    expect(simulationHtml({ ok: false, unavailable: true, message: 'The testnet could not be reached.' })).toMatch(
      /The check could not run\. The testnet could not be reached\..*Nothing was sent\.$/s,
    );
  });
});

describe('trialRuns', () => {
  it('drops an answer that arrives after a newer press, a Refresh or a state change', () => {
    const runs = trialRuns();
    const first = runs.start('a');
    const second = runs.start('a');
    expect([first(), second()]).toEqual([false, true]);
    runs.clear();
    expect(second()).toBe(false);
    const third = runs.start('a');
    runs.keepOnly(new Map());
    expect(third()).toBe(false);
    const kept = runs.start('b');
    runs.keepOnly(new Map([['b', 'x']]));
    expect(kept()).toBe(true);
  });
});

describe('forgetChanged', () => {
  it('drops a stored result when the stray changes state and keeps it otherwise', () => {
    const open = stray();
    const settled = stray({}, { kind: 'refund', txHash: 'b'.repeat(64) });
    const results = new Map([[open.deposit.txHash, 'result']]);
    const seen = new Map<string, string>();
    forgetChanged(results, seen, [open]);
    forgetChanged(results, seen, [open]);
    expect(results.get(open.deposit.txHash)).toBe('result');
    forgetChanged(results, seen, [settled]);
    expect(results.has(open.deposit.txHash)).toBe(false);
  });
});
