import { describe, expect, it } from 'vitest';
import { isLate, pendingHtml, pollWhile, stillPending, type PendingPayment } from './sandbox-model.ts';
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
    expect(pendingHtml(sent, sent.sentAt, [{ id: 7n, name: 'Bob' }] as never)).toContain(
      '<div class="muted">Customer 7</div>',
    );
    expect(pendingHtml({ ...sent, customerId: '888' }, sent.sentAt)).toContain(
      '<div class="muted">Unknown customer ID 888</div>',
    );
    expect(pendingHtml(sent, sent.sentAt)).not.toContain('from the payment');
    expect(pendingHtml(sent, sent.sentAt)).toContain('1.00<small>USDC');
    expect(pendingHtml({ ...sent, amount: '1.35' }, sent.sentAt)).toContain('1.35<small>USDC');
  });

  it('says it is taking longer than usual after 30 minutes, with the burn link', () => {
    expect(isLate(sent, sent.sentAt + 1799)).toBe(false);
    expect(isLate(sent, sent.sentAt + 1800)).toBe(true);
    expect(pendingHtml(sent, sent.sentAt)).toContain('In transit');
    const late = pendingHtml(sent, sent.sentAt + 1800);
    expect(late).toContain('Taking longer than usual');
    expect(late).toContain(`https://sepolia.etherscan.io/tx/${sent.txHash}`);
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

  it('shows three steps with the running time and says when it takes longer than usual', () => {
    const html = pendingHtml(sent, sent.sentAt + 42);
    expect([...html.matchAll(/<b>(\w+)<\/b>/g)].map((m) => m[1])).toEqual(['Sent', 'Confirming', 'Arrived']);
    expect(html).toContain('<span data-clock>0:42 of about 2 min</span>');
    expect(pendingHtml(sent, sent.sentAt + 121)).toContain('<span data-clock>Taking longer than usual, 2:01</span>');
  });
});
