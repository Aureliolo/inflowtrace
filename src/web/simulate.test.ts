import { Account, Networks, nativeToScVal, type rpc, type Transaction } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { deskItems } from '../demo/demo.ts';
import type { StrayItem } from '../demo/page.ts';
import { USDC_ASSET } from '../burn/chains.ts';
import type { Deposit } from '../recovery/types.ts';
import { simulationHtml, trialPanel, trySettlement } from './simulate.ts';
import { config } from './testing.ts';

const SENDER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
const SOURCE = config.deployments.deployer;
const TREASURY = config.deployments.treasury.id;

function stray(settled = false): StrayItem {
  const deposit: Deposit = {
    txHash: 'a'.repeat(64),
    ledgerTime: 1797333998,
    sourceChain: 0,
    sender: SENDER,
    amount: 1_000_000n,
    asset: USDC_ASSET,
    destination: TREASURY,
    memo: null,
    hookCustomerId: null,
    chain: { network: 'testnet', ledger: 1, eventId: 'e', cctp: { sourceDomain: 0, nonce: `0x${'12'.repeat(32)}`, sender: SENDER }, ...(settled ? { settled: { kind: 'refund' as const, txHash: 'b'.repeat(64) } } : {}) },
  };
  const [item] = deskItems({ deposits: [deposit], records: [], customers: config.customers, treasury: config.treasury });
  if (item?.status !== 'stray') throw new Error('expected a stray');
  return item;
}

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
    expect(result).toEqual({ ok: true, events: ['Credited: 0.1100022 USDC would be booked to customer 43.'], fee: '0.3910208' });
    expect(getAccount).toHaveBeenCalledExactlyOnceWith(SOURCE);
    expect(simulateTransaction).toHaveBeenCalledOnce();
    const sent = simulateTransaction.mock.calls[0]?.[0];
    expect(atob(sent?.toXdr() ?? '')).toContain('settle_credit');
  });

  it('simulates settle_refund and says the payer gets the burn', async () => {
    const { server, simulateTransaction } = fake({ transactionData: {}, minResourceFee: '100', events: [event('refunded', { amount: 15_000_000n })] });
    const result = await run({ kind: 'refund' }, server);
    expect(result).toEqual({ ok: true, events: ['Refunded: 1.50 USDC would be burned back to the payer.'], fee: '0.0000100' });
    expect(atob(simulateTransaction.mock.calls[0]?.[0].toXdr() ?? '')).toContain('settle_refund');
  });

  it('puts the contract refusal in words', async () => {
    const result = await run({ kind: 'refund' }, fake({ error: 'HostError: Error(Contract, #3)', events: [] }).server);
    expect(result).toEqual({ ok: false, message: 'The treasury refused: the arrival was already settled.' });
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
    expect(simulationHtml({ ok: true, events: ['Refunded: 1.00 USDC.'], fee: '0.1' })).toMatch(/would accept.*0\.1 XLM.*Refunded: 1\.00 USDC.*simulation on the live testnet contract\. Nothing was sent/s);
    expect(simulationHtml({ ok: false, message: 'The treasury refused: x.' })).toMatch(/would refuse: The treasury refused: x\..*Nothing was sent/s);
  });
});

describe('trialPanel', () => {
  it('draws a try button for each settlement of an open stray, with no wallet', () => {
    const registered: unknown[] = [];
    const html = trialPanel(stray(), (a) => String(registered.push(a) - 1));
    expect(registered.length).toBeGreaterThan(0);
    expect(html.match(/data-try=/g)).toHaveLength(registered.length);
    expect(html).toContain('class="trial"');
  });

  it('draws nothing for a settled stray', () => {
    expect(trialPanel(stray(true), () => '0')).toBe('');
  });
});
