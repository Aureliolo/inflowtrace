import { Account, Networks, nativeToScVal, type rpc, type Transaction } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { forgetChanged, simulationHtml, trialPanel, trialRuns, trySettlement } from './simulate.ts';
import { config, stray } from './testing.ts';

const SOURCE = config.deployments.deployer;
const TREASURY = config.deployments.treasury.id;

const event = (name: string, data: Record<string, bigint>) => ({ event: { body: { v0: { topics: [nativeToScVal(name, { type: 'symbol' })], data: nativeToScVal(data) } } } });

function fake(reply: unknown) {
  const simulateTransaction = vi.fn<(tx: Transaction) => Promise<rpc.Api.SimulateTransactionResponse>>(() => Promise.resolve(reply as rpc.Api.SimulateTransactionResponse));
  const getAccount = vi.fn((address: string) => Promise.resolve(new Account(address, '1')));
  return { server: { simulateTransaction, getAccount }, simulateTransaction, getAccount };
}

const run = (action: Parameters<typeof trySettlement>[0], server: Parameters<typeof trySettlement>[2], item = stray()) => trySettlement(action, item, server, TREASURY, SOURCE, Networks.TESTNET);

describe('trySettlement', () => {
  it('simulates settle_credit from the public account and reads the events and fee', async () => {
    const { server, simulateTransaction, getAccount } = fake({ transactionData: {}, minResourceFee: '3910208', events: [event('fn_call', {}), event('credited', { amount: 1_100_022n, customer_id: 43n })] });
    const result = await run({ kind: 'credit', customerId: 43n }, server);
    expect(result).toEqual({ ok: true, events: ['Credited: <span title="0.1100022">0.11</span> USDC would be booked to customer 43.'], fee: '0.3910208' });
    expect(getAccount).toHaveBeenCalledExactlyOnceWith(SOURCE);
    expect(simulateTransaction).toHaveBeenCalledOnce();
    const sent = simulateTransaction.mock.calls[0]?.[0];
    expect(atob(sent?.toXdr() ?? '')).toContain('settle_credit');
  });

  it('simulates settle_refund and says the payer gets the burn', async () => {
    const { server, simulateTransaction } = fake({ transactionData: {}, minResourceFee: '100', events: [event('refunded', { amount: 15_000_000n })] });
    const result = await run({ kind: 'refund' }, server);
    expect(result).toEqual({ ok: true, events: ['Refunded: <span title="1.50">1.50</span> USDC would be burned back to the payer.'], fee: '0.0000100' });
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
    expect(simulationHtml(result)).toMatch(/could not run\. The testnet could not be reached\./);
    expect(simulationHtml(result)).not.toMatch(/would refuse/);
  });

  it('blames the testnet, not the account, when the account read fails', async () => {
    const { server } = fake({});
    server.getAccount.mockRejectedValueOnce(new Error('Account not found: GBP5'));
    expect(await run({ kind: 'refund' }, server)).toEqual({ ok: false, unavailable: true, message: 'The testnet could not be reached.' });
  });

  it('simulates nothing for a stray with no arrival on chain', async () => {
    const item = stray();
    const { server, simulateTransaction } = fake({});
    const result = await run({ kind: 'refund' }, server, { ...item, deposit: { ...item.deposit, chain: { network: 'testnet', ledger: 1, eventId: 'e' } } });
    expect(result).toEqual({ ok: false, message: 'The deposit has no arrival on chain.' });
    expect(simulateTransaction).not.toHaveBeenCalled();
  });
});

describe('simulationHtml', () => {
  it('says plainly that nothing was sent, for success and for a refusal', () => {
    expect(simulationHtml({ ok: true, events: ['Refunded: 1.00 USDC.'], fee: '0.1' })).toMatch(/would accept.*approver signs.*<span title="0\.1">0\.1<\/span> XLM.*Refunded: 1\.00 USDC.*simulation on the live testnet contract\. Nothing was sent/s);
    expect(simulationHtml({ ok: false, message: 'The treasury refused: x.' })).toMatch(/would refuse: The treasury refused: x\..*Nothing was sent/s);
  });
});

describe('simulation figures', () => {
  const fee = (value: string): string => simulationHtml({ ok: true, events: [], fee: value });

  it('shows the fee with up to four decimals and the exact fee in a title', () => {
    expect(fee('1.1442693')).toContain('<span title="1.1442693">1.1443</span> XLM');
    expect(fee('0.3910208')).toContain('<span title="0.3910208">0.391</span> XLM');
    expect(fee('2.0000000')).toContain('<span title="2.0000000">2.0</span> XLM');
  });

  it('shows a tiny fee exactly, without trailing zeros', () => {
    expect(fee('0.0000100')).toContain('<span title="0.0000100">0.00001</span> XLM');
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

describe('trialPanel', () => {
  it('keeps a stored result in the panel, so a re-render does not drop it', () => {
    const item = stray();
    const html = trialPanel(item, () => '0', new Map([[item.deposit.txHash, 'The treasury would accept this settlement.']]));
    expect(html).toContain(`data-tx="${item.deposit.txHash}" aria-live="polite">The treasury would accept this settlement.</div>`);
    expect(trialPanel(item, () => '0')).toContain('aria-live="polite"></div>');
  });

  it('keeps the whole result, lists included, in one box that a paragraph cannot close', () => {
    const item = stray();
    const result = simulationHtml({ ok: true, events: ['Refunded: 1.50 USDC would be burned.'], fee: '0.1' });
    const html = trialPanel(item, () => '0', new Map([[item.deposit.txHash, result]]));
    expect(html).not.toContain('<p class="trial"');
    expect(html).toMatch(/<div class="trial"[^>]*>[^]*<ul>[^]*<\/ul>[^]*<\/div>$/);
  });

  it('draws a try button for each settlement of an open stray, with no wallet', () => {
    const registered: unknown[] = [];
    const html = trialPanel(stray(), (a) => String(registered.push(a) - 1));
    expect(registered.length).toBeGreaterThan(0);
    expect(html.match(/data-try=/g)).toHaveLength(registered.length);
    expect(html).toContain('class="trial"');
  });

  it('does not call the first button suggested when the decision is review or hold', () => {
    for (const kind of ['review', 'hold'] as const) {
      const html = trialPanel({ ...stray(), choice: { kind } }, () => '0');
      expect(html).toContain('data-try=');
      expect(html).not.toContain('(suggested)');
    }
  });

  it('calls the first button suggested when the decision is a refund', () => {
    expect(trialPanel({ ...stray(), choice: { kind: 'refund' } }, () => '0')).toContain('Refund to the payer (suggested)');
  });

  it('draws nothing for a settled stray', () => {
    expect(trialPanel(stray({}, { kind: 'refund', txHash: 'b'.repeat(64) }), () => '0')).toBe('');
  });
});
