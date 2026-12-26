import { describe, expect, it } from 'vitest';
import {
  isLate,
  loadFacts,
  loadMine,
  loadPending,
  matchPending,
  pendingHtml,
  pollWhile,
  saveFacts,
  saveMine,
  savePending,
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

  it('keeps the payments in transit and the marks of those that arrived apart', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    };
    savePending(storage, [sent], sent.sentAt);
    saveMine(storage, new Set(['arrived']));
    expect(loadPending(storage, sent.sentAt, ['7'])).toEqual([sent]);
    savePending(storage, [], sent.sentAt);
    expect(loadMine(storage)).toEqual(new Set(['arrived']));
  });

  it('keeps the facts of a sent refund over a reload, a few at most, and ignores what it cannot read', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    };
    const hash = 'ab'.repeat(32);
    const approval = { choice: { kind: 'refund' as const }, at: 1, postQuantum: true, tx: hash, doneAt: 2 };
    const facts = {
      paidTxs: new Map([['one', `0x${hash}`]]),
      voteTxs: new Map([['one', hash]]),
      approved: new Map([['one', approval]]),
    };
    saveFacts(storage, facts);
    expect(loadFacts(storage)).toEqual(facts);
    saveFacts(storage, { ...facts, voteTxs: new Map(Array.from({ length: 30 }, (_, i) => [String(i), hash])) });
    expect(loadFacts(storage).voteTxs.size).toBe(10);
    const empty = { paidTxs: new Map(), voteTxs: new Map(), approved: new Map() };
    for (const unreadable of ['{', '{}', '[null,7]', '[{"deposit":"one","paid":"<a>","vote":1,"tx":"x","at":1}]']) {
      store.set('inflowtrace.test-facts', unreadable);
      expect(loadFacts(storage)).toEqual(empty);
    }
  });

  it('names the customer like the desk, never from the payment', () => {
    expect(pendingHtml(sent, sent.sentAt, [{ id: 7n, name: 'Bob' }] as never)).toContain(
      '<div class="muted">Customer 7</div>',
    );
    expect(pendingHtml({ ...sent, customerId: '888' }, sent.sentAt)).toContain(
      '<div class="muted">Unknown customer ID 888</div>',
    );
    expect(pendingHtml(sent, sent.sentAt)).toContain('It will be credited to ');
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

describe('a sent payment kept for the tab', () => {
  const tab = (value?: string) => {
    let kept = value;
    return { getItem: () => kept ?? null, setItem: (_key: string, next: string) => void (kept = next) };
  };

  it('keeps five facts and reads them back', () => {
    const storage = tab();
    savePending(storage, [sent], sent.sentAt);
    expect(Object.keys((JSON.parse(storage.getItem() ?? '') as object[])[0] ?? {})).toEqual([
      'hash',
      'chain',
      'id',
      'amount',
      'sentAt',
    ]);
    expect(loadPending(storage, sent.sentAt + 60, ['7'])).toEqual([sent]);
    expect(loadPending(storage, sent.sentAt + 60)).toEqual([{ ...sent, outcome: 'stray' }]);
    expect(loadPending(storage, sent.sentAt + 1800, ['7'])).toEqual([]);
  });

  it.each(['{', '{}', '[null]', '[{"hash":"<img>","chain":"ethereum-sepolia","id":"7","amount":"1","sentAt":1}]'])(
    'ignores the broken value %s',
    (value) => {
      expect(loadPending(tab(value), sent.sentAt)).toEqual([]);
    },
  );

  it('matches by the source transaction, whatever the clock of the visitor says', () => {
    const item = (value: string) => {
      const found = stray({ hookCustomerId: 7n, ledgerTime: sent.sentAt - 3600 });
      return { ...found, links: [{ label: 'Sent from Ethereum Sepolia', value }] };
    };
    const matched = (value: string) =>
      matchPending([sent], [item(value).deposit], [item(value)])[0]?.deposit !== undefined;
    expect(matched(sent.txHash)).toBe(true);
    expect(matched(`0x${'ee'.repeat(32)}`)).toBe(false);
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
    expect(pendingHtml(sent, sent.sentAt + 300)).toContain('<span data-clock>5:00 of about 2 min</span>');
    expect(pendingHtml(sent, sent.sentAt + 300)).toContain('In transit');
    const longer = pendingHtml(sent, sent.sentAt + 301);
    expect(longer).toContain('<span data-clock>Taking longer than usual, 5:01</span>');
    expect(longer).not.toContain('In transit');
    expect(longer).not.toContain('Check the transfer');
  });
});
