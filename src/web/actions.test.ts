import { describe, expect, it, vi } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { deskItems } from '../demo/demo.ts';
import type { StrayItem } from '../demo/page.ts';
import type { Deposit } from '../recovery/types.ts';
import { readFileSync } from 'node:fs';
import { SENT_HOLD_SECONDS, actionsOf, approvalImportHtml, outcomeHtml, perform, releaseSent } from './actions.ts';
import { FailedError, RejectedError } from '../relayer/stellar.ts';
import { NONCE, config, stray } from './testing.ts';

describe('releaseSent', () => {
  it('lets go of a sent deposit only once its transaction can no longer land', () => {
    const sent = new Map([['a', 1000]]);
    expect(releaseSent(sent, 1000 + SENT_HOLD_SECONDS - 1)).toEqual([]);
    expect(sent.has('a')).toBe(true);
    expect(releaseSent(sent, 1000 + SENT_HOLD_SECONDS)).toEqual(['a']);
    expect(sent.has('a')).toBe(false);
  });
});

describe('actionsOf', () => {
  it('offers a refund to the payer and a credit to each likely owner, the suggested decision first', () => {
    const item = stray();
    const actions = actionsOf(item);
    expect(actions[0]).toEqual(
      item.choice.kind === 'refund'
        ? { kind: 'refund' }
        : item.choice.kind === 'credit'
          ? { kind: 'credit', customerId: item.choice.customerId }
          : actions[0],
    );
    expect(actions.filter((a) => a.kind === 'refund')).toHaveLength(1);
    expect(actions.length).toBe(1 + item.candidates.length);
  });

  it('offers no refund for a Stellar sender, since a Stellar transfer has no burner to refund', () => {
    expect(
      actionsOf(
        stray({ sourceChain: 'stellar', sender: 'GBP5TNABPM56T6YJ4JMH4VDNC4GYE2PUGPWDOVQS4GIFFFNZVWD4ACPY' }),
      ).some((a) => a.kind === 'refund'),
    ).toBe(false);
  });

  it('offers nothing for a stray with no arrival on chain or one that is settled', () => {
    expect(actionsOf(stray({ chain: { network: 'testnet', ledger: 1, eventId: 'e' } }))).toEqual([]);
    expect(actionsOf(stray({}, { kind: 'refund', txHash: 'b'.repeat(64) }))).toEqual([]);
  });
});

describe('actionsOf, from a deposit address', () => {
  it('offers no refund for a stray sent by the deposit contract, only the credits', () => {
    const factory = {
      address: '0xa8e08083d4b443aa9afa118f55bb88bf260d92c2',
      initCodeHash: `0x${'38'.repeat(32)}`,
    } as const;
    const sender = depositAddress(factory, 43n);
    const deposit: Deposit = { ...stray().deposit, sender, hookCustomerId: 43n };
    const [item] = deskItems({
      deposits: [deposit],
      records: [],
      customers: config.customers,
      treasury: config.treasury,
      depositFactories: [factory],
    });
    if (item?.status !== 'stray') throw new Error('expected a stray');
    expect(item.viaDepositAddress).toBe(true);
    expect(actionsOf(item).some((a) => a.kind === 'refund')).toBe(false);
  });
});

describe('actionsOf with candidates and an approval', () => {
  it('puts the approved credit first, once, and every other candidate after it', () => {
    const base = stray();
    const candidates = [
      { customerId: 7n, label: 'Seven' },
      { customerId: 258n, label: 'Two-fifty-eight' },
      { customerId: 43n, label: 'Forty-three' },
    ] as unknown as StrayItem['candidates'];
    const item: StrayItem = {
      ...base,
      choice: { kind: 'credit', customerId: 7n },
      candidates,
      approval: {
        signature: 'valid',
        choice: { kind: 'credit', customerId: 258n },
      } as unknown as StrayItem['approval'],
    };
    expect(actionsOf(item)).toEqual([
      { kind: 'credit', customerId: 258n },
      { kind: 'credit', customerId: 7n },
      { kind: 'credit', customerId: 43n },
      { kind: 'refund' },
    ]);
  });
});

describe('actionsOf with a valid approval for an unlisted customer', () => {
  it('offers the approved credit first', () => {
    const base = stray();
    const candidates = [{ customerId: 7n, label: 'Seven' }] as unknown as StrayItem['candidates'];
    const item: StrayItem = {
      ...base,
      state: 'approved',
      candidates,
      approval: {
        signature: 'valid',
        choice: { kind: 'credit', customerId: 999n },
      } as unknown as StrayItem['approval'],
    };
    expect(actionsOf(item)[0]).toEqual({ kind: 'credit', customerId: 999n });
  });
});

describe('perform', () => {
  it('carries the rejection code of a refused send', async () => {
    const outcome = await perform({ kind: 'refund' }, stray(), {
      settleRefund: () =>
        Promise.reject(new RejectedError('Stellar rejected the transaction ab (txBadSeq)', 'txBadSeq')),
      settleCredit: vi.fn(),
    });
    expect(outcome).toMatchObject({ ok: false, code: 'txBadSeq' });
  });

  const settler = () => ({
    settleRefund: vi.fn(() => Promise.resolve({ hash: 'r'.repeat(64), settled: true })),
    settleCredit: vi.fn(() => Promise.resolve({ hash: 'c'.repeat(64), settled: true })),
  });

  it('credits the arrival to the customer and links the transaction', async () => {
    const s = settler();
    const outcome = await perform({ kind: 'credit', customerId: 43n }, stray(), s);
    expect(s.settleCredit).toHaveBeenCalledExactlyOnceWith(0, NONCE, 43n, expect.any(Function));
    expect(outcome).toEqual({
      ok: true,
      hash: 'c'.repeat(64),
      url: `https://stellar.expert/explorer/testnet/tx/${'c'.repeat(64)}`,
    });
    expect(outcomeHtml(outcome)).toContain('stellar.expert');
  });

  it('says an approval was only recorded, not settled', async () => {
    const s = settler();
    s.settleRefund.mockResolvedValue({ hash: 'r'.repeat(64), settled: false });
    const outcome = await perform({ kind: 'refund' }, stray(), s);
    expect(outcome.ok).toBe(false);
    const html = outcomeHtml(outcome, 'Refund sent.');
    expect(html).toContain('Approval recorded. A second approver must make the same choice.');
    expect(html).not.toMatch(/Refund sent|did not go through/);
  });

  it('keeps the result in one element and puts no full stop after the link', () => {
    const html = outcomeHtml({ ok: true, hash: 'c', url: 'https://x.example/c' }, 'Credited to Bob GmbH (id 7).');
    expect(html).toMatch(/^<span>Credited to Bob GmbH \(id 7\)\. <a [^>]*>[^<]*<\/a><\/span>$/);
    expect(outcomeHtml({ ok: false, message: 'm', signed: { hash: 'h', url: 'https://x.example/h' } })).toMatch(
      /^<span>.*<\/span>$/,
    );
  });

  it('refunds the arrival and leaves the source chain leg to the card row', async () => {
    const s = settler();
    const outcome = await perform({ kind: 'refund' }, stray(), s);
    expect(s.settleRefund).toHaveBeenCalledExactlyOnceWith(0, NONCE, expect.any(Function));
    expect(outcome).toMatchObject({ ok: true });
    expect(outcomeHtml(outcome)).not.toMatch(/completing|ethereum-sepolia|5 minutes/);
    expect(outcomeHtml(outcome)).not.toContain('receive-refund');
  });

  it('says the result is unknown, without the relayer wait, when the refund failed after it was signed', async () => {
    const hash = 'h'.repeat(64);
    const outcome = await perform({ kind: 'refund' }, stray(), {
      settleRefund: (_d, _n, onSigned) => {
        onSigned?.(hash, 0);
        return Promise.reject(new Error(`Stellar transaction ${hash} ended as NOT_FOUND`));
      },
      settleCredit: vi.fn(),
    });
    const html = outcomeHtml(outcome);
    expect(html).not.toContain('Nothing was sent');
    expect(html).toContain('result is unknown');
    expect(html).not.toMatch(/completes it|ethereum-sepolia|5 minutes/);
    expect(html).not.toContain('receive-refund');
  });

  it('says a credit was sent, with its link, when the wait ends without an answer', async () => {
    const hash = 'h'.repeat(64);
    const outcome = await perform({ kind: 'credit', customerId: 43n }, stray(), {
      settleRefund: vi.fn(),
      settleCredit: (_d, _n, _c, onSigned) => {
        onSigned?.(hash, 0);
        return Promise.reject(new Error(`Stellar transaction ${hash} ended as NOT_FOUND`));
      },
    });
    expect(outcome).toMatchObject({ ok: false, unanswered: true, signed: { hash } });
    const html = outcomeHtml(outcome);
    expect(html).toContain('was sent');
    expect(html).toContain(`href="https://stellar.expert/explorer/testnet/tx/${hash}"`);
    expect(html).not.toMatch(/Nothing was sent|try(ing)? again/);
  });

  it.each([new FailedError('ended as FAILED'), new RejectedError('Stellar rejected it')])(
    'does not call a signed transaction Stellar answered unknown: %s',
    async (error) => {
      const outcome = await perform({ kind: 'credit', customerId: 43n }, stray(), {
        settleRefund: vi.fn(),
        settleCredit: (_d, _n, _c, onSigned) => {
          onSigned?.('h', 0);
          return Promise.reject(error);
        },
      });
      expect(outcome).not.toHaveProperty('unanswered');
      expect(outcomeHtml(outcome)).toContain('did not go through');
    },
  );

  it('reports the treasury refusal in words', async () => {
    const outcome = await perform({ kind: 'refund' }, stray(), {
      settleRefund: () => Promise.reject(new Error('Error(Contract, #3)')),
      settleCredit: vi.fn(),
    });
    expect(outcome).toEqual({ ok: false, message: 'The treasury refused: the arrival was already settled.' });
    expect(outcomeHtml(outcome)).toContain('Nothing was sent');
  });
});

describe('approval import', () => {
  it('sits in a menu, described in plain words with no developer terms', () => {
    const html = approvalImportHtml();
    expect(html).toMatch(/^<details class="menu-pop"><summary class="btn">Import approval file<\/summary>/);
    expect(html).toContain('Choose approval file');
    expect(html).toContain('never uploaded');
    expect(html).not.toMatch(/command|deployer|\bkey\b/i);
  });

  it('names the treasury approver by role', () => {
    const names = (
      JSON.parse(readFileSync(new URL('../../data/approvers.json', import.meta.url), 'utf8')) as {
        approvers: { name: string }[];
      }
    ).approvers.map((a) => a.name);
    expect(names).toContain('Treasury approver');
    expect(names.join(' ')).not.toContain('deployer');
  });
});
