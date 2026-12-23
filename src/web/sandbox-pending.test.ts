import { describe, expect, it } from 'vitest';
import {
  uncheckedPicks,
  isLate,
  pendingHtml,
  pollWhile,
  sentNoteHtml,
  stillPending,
  type PendingPayment,
} from './sandbox-model.ts';
import { stray } from './testing.ts';

const sent: PendingPayment = {
  txHash: `0x${'ab'.repeat(32)}`,
  customerId: '7',
  outcome: 'paid',
  amount: '1',
  sentAt: 1_797_333_000,
};
const landed = (overrides: Parameters<typeof stray>[0] = {}) =>
  stray({ hookCustomerId: 7n, ledgerTime: sent.sentAt + 300, ...overrides }).deposit;

describe('the pending test payment', () => {
  it('clears when a deposit for its customer arrives from Ethereum Sepolia after it was sent', () => {
    expect(stillPending([sent], [landed()])).toEqual([]);
  });

  it('stays while nothing matches', () => {
    expect(stillPending([sent], [])).toEqual([sent]);
    expect(stillPending([sent], [landed({ hookCustomerId: 8n })])).toEqual([sent]);
    expect(stillPending([sent], [landed({ ledgerTime: sent.sentAt - 3600 })])).toEqual([sent]);
    expect(stillPending([sent], [landed({ sourceChain: 6 })])).toEqual([sent]);
  });

  it('lets one deposit clear one pending payment only', () => {
    const second = { ...sent, txHash: `0x${'cd'.repeat(32)}` };
    expect(stillPending([sent, second], [landed()])).toEqual([second]);
  });

  it('names the customer like the desk, never from the payment', () => {
    expect(pendingHtml(sent, false, [{ id: 7n, name: 'Bob' }] as never)).toContain(
      '<div class="muted">Customer 7</div>',
    );
    expect(pendingHtml({ ...sent, customerId: '888' })).toContain('<div class="muted">Unknown customer ID 888</div>');
    expect(pendingHtml(sent)).not.toContain('from the payment');
    expect(pendingHtml(sent)).toContain('1.00<small>USDC');
    expect(pendingHtml({ ...sent, amount: '1.35' })).toContain('1.35<small>USDC');
  });

  it('says it is taking longer than usual after 30 minutes, with the burn link', () => {
    expect(isLate(sent, sent.sentAt + 1799)).toBe(false);
    expect(isLate(sent, sent.sentAt + 1800)).toBe(true);
    expect(pendingHtml(sent)).toContain('In transit');
    const late = pendingHtml(sent, true);
    expect(late).toContain('Taking longer than usual');
    expect(late).toContain(`https://sepolia.etherscan.io/tx/${sent.txHash}`);
  });
});

describe('the sent note', () => {
  it('keeps the link and text in one inline flow', () => {
    expect(sentNoteHtml('Sent <a href="x">Burn</a>.', [sent], sent.sentAt)).toBe(
      '<div class="res" role="status" aria-live="polite"><span>Sent <a href="x">Burn</a>.</span></div>',
    );
  });

  it('is gone once every pending payment is taking longer than usual, or none is pending', () => {
    expect(sentNoteHtml('about 5 minutes', [sent], sent.sentAt + 1800)).toBe('');
    expect(sentNoteHtml('about 5 minutes', [], sent.sentAt)).toBe('');
  });
});

describe('uncheckedPicks', () => {
  const open = { ...stray({ txHash: 'a'.repeat(64) }), choice: { kind: 'refund' as const } };
  const none = new Map<string, string>();

  it('picks the suggested decision of an open card that has no check yet', () => {
    const picks = uncheckedPicks([open], new Map(), none, none, []);
    expect(picks.map((p) => p.item)).toEqual([open]);
  });

  it('skips cards already checked, pinned or settled', () => {
    const tx = open.deposit.txHash;
    expect(uncheckedPicks([open], new Map(), new Map([[tx, 'x']]), none, [])).toEqual([]);
    expect(uncheckedPicks([open], new Map([[tx, 'settled']]), none, none, [])).toEqual([]);
    const done = stray({ txHash: 'b'.repeat(64) }, { kind: 'credit', customerId: '7', txHash: 'c'.repeat(64) });
    expect(uncheckedPicks([done], new Map(), none, none, [])).toEqual([]);
  });
});

describe('pollWhile', () => {
  const never = (): Promise<void> => Promise.resolve();

  it('runs one loop however often it is started, and stops once nothing is active', async () => {
    let left = 3;
    let ticks = 0;
    let stops = 0;
    const start = pollWhile(
      () => left-- > 0,
      () => {
        ticks += 1;
        return Promise.resolve();
      },
      never,
      () => {
        stops += 1;
      },
    );
    start();
    start();
    start();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(ticks).toBe(3);
    expect(stops).toBe(1);
  });

  it('can start again after it stopped', async () => {
    let ticks = 0;
    let active = true;
    const start = pollWhile(
      () => active,
      () => {
        ticks += 1;
        active = false;
        return Promise.resolve();
      },
      never,
      () => undefined,
    );
    start();
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    active = true;
    start();
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(ticks).toBe(2);
  });

  it('says a test payment arrives in about 2 minutes, as the dialog does', () => {
    const html = pendingHtml(sent);
    expect(html).toContain('It arrives in about 2 minutes.');
    expect(html).not.toContain('5 minutes');
  });
});
