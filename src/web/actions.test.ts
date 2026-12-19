import { describe, expect, it, vi } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { deskItems } from '../demo/demo.ts';
import { deskBody, type StrayItem } from '../demo/page.ts';
import type { Deposit } from '../recovery/types.ts';
import { actionBanner, actionPanel, actionsOf, outcomeHtml, perform, type StrayAction } from './actions.ts';
import { SANDBOX_HINT, type Wallet } from './freighter.ts';
import { NONCE, config, stray } from './testing.ts';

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

describe('actionsOf, from a deposit address', () => {
  it('offers no refund for a stray sent by the deposit contract, only the credits', () => {
    const factory = { address: '0xa8e08083d4b443aa9afa118f55bb88bf260d92c2', initCodeHash: `0x${'38'.repeat(32)}` } as const;
    const sender = depositAddress(factory, 43n);
    const deposit: Deposit = { ...stray().deposit, sender, hookCustomerId: 43n };
    const [item] = deskItems({ deposits: [deposit], records: [], customers: config.customers, treasury: config.treasury, depositFactories: [factory] });
    if (item?.status !== 'stray') throw new Error('expected a stray');
    expect(item.viaDepositAddress).toBe(true);
    expect(actionsOf(item).some((a) => a.kind === 'refund')).toBe(false);
  });
});

describe('actionsOf with candidates and an approval', () => {
  it('puts the approved credit first, once, and every candidate after it', () => {
    const base = stray();
    const candidates = [{ customerId: 7n, label: 'Seven' }, { customerId: 43n, label: 'Forty-three' }] as unknown as StrayItem['candidates'];
    const item: StrayItem = { ...base, choice: { kind: 'credit', customerId: 7n }, candidates, approval: { signature: 'valid', choice: { kind: 'credit', customerId: 258n } } as unknown as StrayItem['approval'] };
    expect(actionsOf(item)).toEqual([{ kind: 'credit', customerId: 258n }, { kind: 'credit', customerId: 7n }, { kind: 'credit', customerId: 43n }, { kind: 'refund' }]);
    const { html, registered } = render(item, approver);
    expect(registered).toHaveLength(4);
    expect(html).toContain('Credit customer (id 258) (suggested)');
    expect(html).toContain('Credit Seven (id 7)');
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

  it('draws no button for a non-approver, a missing wallet or no connection', () => {
    for (const wallet of [{ status: 'outsider', address: 'G' }, { status: 'missing' }, undefined] as const) {
      const { html, registered } = render(stray(), wallet);
      expect(registered).toEqual([]);
      expect(html).toBe('');
    }
  });
});

describe('actionBanner', () => {
  it.each([
    [undefined, 'Connect Freighter to settle.'],
    [{ status: 'refused', reason: 'no' }, 'Connect Freighter to settle.'],
    [{ status: 'missing' }, 'Install Freighter to settle.'],
    [{ status: 'outsider', address: 'G' }, 'This account is not a listed approver.'],
  ] as const)('says the right thing for the wallet %j', (wallet, text) => {
    const html = actionBanner(stray(), wallet);
    expect(html).toContain(text);
    expect(html).not.toContain('Sandbox');
    if (wallet?.status === 'outsider') expect(html).not.toContain('Connect Freighter');
  });

  it('points to the sandbox when there is one, and shows nothing for an approver or a settled stray', () => {
    expect(actionBanner(stray(), { status: 'outsider', address: 'G' }, true)).toContain(SANDBOX_HINT);
    expect(actionBanner(stray(), approver, true)).toBe('');
    expect(actionBanner(stray({}, { kind: 'refund', txHash: 'b'.repeat(64) }), undefined, true)).toBe('');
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

  it('keeps the result in one element and puts no full stop after the link', () => {
    const html = outcomeHtml({ ok: true, hash: 'c', url: 'https://x.example/c' }, 'Credited to Bob GmbH (id 7).');
    expect(html).toMatch(/^<span>Credited to Bob GmbH \(id 7\)\. <a [^>]*>[^<]*<\/a><\/span>$/);
    expect(outcomeHtml({ ok: false, message: 'm', signed: { hash: 'h', url: 'https://x.example/h' } })).toMatch(/^<span>.*<\/span>$/);
  });

  it('refunds the arrival and names the command that receives it on the source chain', async () => {
    const s = settler();
    const outcome = await perform({ kind: 'refund' }, stray(), s);
    expect(s.settleRefund).toHaveBeenCalledExactlyOnceWith(0, NONCE, expect.any(Function));
    expect(outcome).toMatchObject({ ok: true, next: `inflowtrace receive-refund --chain ethereum-sepolia ${'r'.repeat(64)}` });
    expect(outcomeHtml(outcome)).toContain('receive-refund --chain ethereum-sepolia');
  });

  it('says the result is unknown and names receive-refund when the refund failed after it was signed', async () => {
    const hash = 'h'.repeat(64);
    const outcome = await perform({ kind: 'refund' }, stray(), { settleRefund: (_d, _n, onSigned) => { onSigned?.(hash, 0); return Promise.reject(new Error(`Stellar transaction ${hash} ended as NOT_FOUND`)); }, settleCredit: vi.fn() });
    const html = outcomeHtml(outcome);
    expect(html).not.toContain('Nothing was sent');
    expect(html).toContain('result is unknown');
    expect(html).toContain(`receive-refund --chain ethereum-sepolia ${hash}`);
  });

  it('reports the treasury refusal in words', async () => {
    const outcome = await perform({ kind: 'refund' }, stray(), { settleRefund: () => Promise.reject(new Error('Error(Contract, #3)')), settleCredit: vi.fn() });
    expect(outcome).toEqual({ ok: false, message: 'The treasury refused: the arrival was already settled.' });
    expect(outcomeHtml(outcome)).toContain('Nothing was sent');
  });
});
