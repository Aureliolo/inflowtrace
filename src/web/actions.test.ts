import { describe, expect, it, vi } from 'vitest';
import { deskItems } from '../demo/demo.ts';
import { deskBody, type StrayItem } from '../demo/page.ts';
import { USDC_ASSET } from '../burn/chains.ts';
import type { Deposit } from '../recovery/types.ts';
import { actionPanel, actionsOf, outcomeHtml, perform, type StrayAction } from './actions.ts';
import type { Wallet } from './freighter.ts';
import { config } from './testing.ts';

const SENDER = '0x9eF2513068b57e791e193D9bB176216cA7182Fc6';
const NONCE = `0x${'12'.repeat(32)}`;

function stray(overrides: Partial<Deposit> = {}, settled?: NonNullable<Deposit['chain']>['settled']): StrayItem {
  const deposit: Deposit = {
    txHash: 'a'.repeat(64),
    ledgerTime: 1797333998,
    sourceChain: 0,
    sender: SENDER,
    amount: 1_000_000n,
    asset: USDC_ASSET,
    destination: config.deployments.treasury.id,
    memo: null,
    hookCustomerId: null,
    chain: { network: 'testnet', ledger: 1, eventId: 'e', cctp: { sourceDomain: 0, nonce: NONCE, sender: SENDER }, ...(settled ? { settled } : {}) },
    ...overrides,
  };
  const [item] = deskItems({ deposits: [deposit], records: [], customers: config.customers, treasury: config.treasury });
  if (item?.status !== 'stray') throw new Error('expected a stray');
  return item;
}

const approver: Wallet = { status: 'approver', address: 'G', name: 'Test', signer: { publicKey: () => 'G', signTransaction: () => Promise.reject(new Error('unused')) } };
const render = (item: StrayItem, wallet: Wallet | undefined): { html: string; registered: StrayAction[] } => {
  const registered: StrayAction[] = [];
  return { html: actionPanel(item, wallet, (a) => String(registered.push(a) - 1)), registered };
};

describe('actionsOf', () => {
  it('offers a refund to the payer and a credit to each likely owner, the suggested decision first', () => {
    const item = stray();
    const actions = actionsOf(item);
    expect(actions[0]).toEqual(item.choice.kind === 'refund' ? { kind: 'refund' } : item.choice.kind === 'credit' ? { kind: 'credit', customerId: item.choice.customerId } : actions[0]);
    expect(actions.filter((a) => a.kind === 'refund')).toHaveLength(1);
    expect(actions.length).toBe(1 + item.candidates.length);
  });

  it('offers no refund for a Stellar sender, since a Stellar transfer has no burner to refund', () => {
    expect(actionsOf(stray({ sourceChain: 'stellar', sender: 'GBP5TNABPM56T6YJ4JMH4VDNC4GYE2PUGPWDOVQS4GIFFFNZVWD4ACPY' })).some((a) => a.kind === 'refund')).toBe(false);
  });

  it('offers nothing for a stray with no arrival on chain or one that is settled', () => {
    expect(actionsOf(stray({ chain: { network: 'testnet', ledger: 1, eventId: 'e' } }))).toEqual([]);
    expect(actionsOf(stray({}, { kind: 'refund', txHash: 'b'.repeat(64) }))).toEqual([]);
  });
});

describe('actionPanel', () => {
  it('draws one button per action for a connected approver', () => {
    const item = stray();
    const { html, registered } = render(item, approver);
    expect(registered).toEqual(actionsOf(item));
    expect(html.match(/<button/g)).toHaveLength(registered.length);
    expect(html).toContain('Refund to the payer');
  });

  it('sits inside the stray card of the desk page', () => {
    const item = stray();
    expect(deskBody([item], config.treasury, [], (i) => actionPanel(i, approver, () => '0'))).toContain('<p class="actions"><button');
  });

  it('draws nothing for a non-approver, a missing wallet or no connection', () => {
    for (const wallet of [{ status: 'outsider', address: 'G' }, { status: 'missing' }, undefined] as const) {
      expect(render(stray(), wallet)).toEqual({ html: '', registered: [] });
    }
  });
});

describe('perform', () => {
  const settler = () => ({ settleRefund: vi.fn(() => Promise.resolve('r'.repeat(64))), settleCredit: vi.fn(() => Promise.resolve('c'.repeat(64))) });

  it('credits the arrival to the customer and links the transaction', async () => {
    const s = settler();
    const outcome = await perform({ kind: 'credit', customerId: 43n }, stray(), s);
    expect(s.settleCredit).toHaveBeenCalledExactlyOnceWith(0, NONCE, 43n);
    expect(outcome).toEqual({ ok: true, hash: 'c'.repeat(64), url: `https://stellar.expert/explorer/testnet/tx/${'c'.repeat(64)}` });
    expect(outcomeHtml(outcome)).toContain('stellar.expert');
  });

  it('refunds the arrival and names the command that receives it on the source chain', async () => {
    const s = settler();
    const outcome = await perform({ kind: 'refund' }, stray(), s);
    expect(s.settleRefund).toHaveBeenCalledExactlyOnceWith(0, NONCE);
    expect(outcome).toMatchObject({ ok: true, next: `inflowtrace receive-refund --chain ethereum-sepolia ${'r'.repeat(64)}` });
    expect(outcomeHtml(outcome)).toContain('receive-refund --chain ethereum-sepolia');
  });

  it('reports the treasury refusal in words', async () => {
    const outcome = await perform({ kind: 'refund' }, stray(), { settleRefund: () => Promise.reject(new Error('Error(Contract, #3)')), settleCredit: vi.fn() });
    expect(outcome).toEqual({ ok: false, message: 'The treasury refused: the arrival was already settled.' });
    expect(outcomeHtml(outcome)).toContain('Nothing was sent');
  });
});
