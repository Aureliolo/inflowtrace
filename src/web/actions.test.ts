import { describe, expect, it, vi, afterEach } from 'vitest';
import { depositAddress } from '../deposit/address.ts';
import { deskItems } from '../desk/items.ts';
import type { StrayItem } from '../desk/html.ts';
import type { Deposit } from '../recovery/types.ts';
import { readFileSync } from 'node:fs';
import {
  SENT_HOLD_SECONDS,
  actionsOf,
  holdSent,
  outcomeHtml,
  perform,
  reasonSentence,
  releaseSent,
  type Outcome,
} from './actions.ts';
import { FailedError, RejectedError } from '../relayer/stellar.ts';
import { NONCE, config, stray } from './testing.ts';

afterEach(() => {
  vi.useRealTimers();
});

describe('releaseSent', () => {
  it('lets go of a sent deposit only once its transaction can no longer land', () => {
    const sent = new Map([['a', 1000]]);
    expect(releaseSent(sent, 1000 + SENT_HOLD_SECONDS - 1)).toEqual([]);
    expect(sent.has('a')).toBe(true);
    expect(releaseSent(sent, 1000 + SENT_HOLD_SECONDS)).toEqual(['a']);
    expect(sent.has('a')).toBe(false);
  });
});

const said = (outcome: Outcome): string => (outcome.ok ? '' : outcomeHtml(outcome));

describe('holdSent', () => {
  it('marks the deposit as sent and reads again once the transaction can no longer land', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const sent = new Map<string, number>();
    const released: string[] = [];
    holdSent(sent, 'a', 1000, () => released.push(...releaseSent(sent, Math.floor(Date.now() / 1000))));
    expect(sent.has('a')).toBe(true);
    vi.advanceTimersByTime(SENT_HOLD_SECONDS * 1000);
    expect(released).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(released).toEqual(['a']);
    expect(sent.has('a')).toBe(false);
  });
});

describe('a transaction that failed', () => {
  it('says so once, with one full stop', () => {
    expect(reasonSentence(`Stellar transaction ${'ab'.repeat(32)} ended as FAILED`)).toBe(
      'Stellar ran it and it failed.',
    );
    const html = said({
      ok: false,
      kind: 'failed',
      message: 'The treasury refused: x.',
      signed: { hash: 'h', url: 'u' },
    });
    expect(html).toContain('The transaction did not go through. The treasury refused: x.</span>');
  });
});

describe('actionsOf', () => {
  it('offers a refund to the payer and a credit to each likely owner, the suggested decision first', () => {
    const item: StrayItem = {
      ...stray(),
      choice: { kind: 'credit', customerId: 258n },
      candidates: [
        { customerId: 7n, label: 'Seven' },
        { customerId: 258n, label: 'Two-fifty-eight' },
      ] as unknown as StrayItem['candidates'],
    };
    expect(actionsOf(item)).toEqual([
      { kind: 'credit', customerId: 258n },
      { kind: 'credit', customerId: 7n },
      { kind: 'refund' },
    ]);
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
  });

  it('says an approval was only recorded, not settled', async () => {
    const s = settler();
    s.settleRefund.mockResolvedValue({ hash: 'r'.repeat(64), settled: false });
    const outcome = await perform({ kind: 'refund' }, stray(), s);
    expect(outcome).toMatchObject({
      ok: false,
      kind: 'recorded',
      message: 'Approval recorded. A second approver must make the same choice.',
    });
  });

  it('keeps a failure in one element', () => {
    expect(
      said({ ok: false, kind: 'failed', message: 'm', signed: { hash: 'h', url: 'https://x.example/h' } }),
    ).toMatch(/^<span>.*<\/span>$/);
  });

  it('refunds the arrival and leaves the source chain leg to the card row', async () => {
    const s = settler();
    const outcome = await perform({ kind: 'refund' }, stray(), s);
    expect(s.settleRefund).toHaveBeenCalledExactlyOnceWith(0, NONCE, expect.any(Function));
    expect(outcome).toMatchObject({ ok: true });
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
    const html = said(outcome);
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
    const html = said(outcome);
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
      expect(said(outcome)).toContain('did not go through');
    },
  );

  it.each([
    ['disabled', new Error('Error(Auth, InvalidAction)')],
    ['disabled', new Error('Error(Contract, #1)')],
    ['refused', new RejectedError('Stellar rejected it')],
    ['failed', new Error('fetch failed')],
  ])('marks a send that never signed as %s', async (kind, error) => {
    const outcome = await perform({ kind: 'refund' }, stray(), {
      settleRefund: () => Promise.reject(error),
      settleCredit: vi.fn(),
    });
    expect(outcome).toMatchObject({ ok: false, kind });
  });

  it('reports the treasury refusal in words', async () => {
    const outcome = await perform({ kind: 'refund' }, stray(), {
      settleRefund: () => Promise.reject(new Error('Error(Contract, #3)')),
      settleCredit: vi.fn(),
    });
    expect(outcome).toEqual({
      ok: false,
      kind: 'failed',
      message: 'The treasury refused: the arrival was already settled.',
      plain: true,
    });
    expect(said(outcome)).toContain('Nothing was sent');
  });
});

describe('approval import', () => {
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
