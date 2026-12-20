import { describe, expect, it } from 'vitest';
import { legWaiting, noteRefund, readRefundLeg, refundWatcher, sandboxPanel, shouldPoll, trackSettledRefunds, type PendingPayment, type RefundLeg } from './sandbox-model.ts';
import { config, stray } from './testing.ts';

const burn = 'f'.repeat(64);
const receive = `0x${'ab'.repeat(32)}`;
const leg: RefundLeg = { burn, sentAt: 1_797_333_000 };
const panel = (l: RefundLeg, now = l.sentAt + 60): string => sandboxPanel(stray(), config.treasury, () => '0', new Map([[stray().deposit.txHash, 'Refund sent.']]), true, false, l, now);
const pins = new Map([[stray().deposit.txHash, 'settled']]);
const answer = (status: number, body: unknown) => (): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('the refund legs on a settled sandbox card', () => {
  it('shows the Stellar burn and the receive once the route answers', async () => {
    const received = await readRefundLeg(answer(200, { chain: 'ethereum-sepolia', receiveTx: receive }), 'https://w.example/refund-leg', burn);
    expect(received).toEqual({ kind: 'received', tx: receive });
    const html = panel({ ...leg, ...(received && { answer: received }) });
    expect(html).toContain(`https://stellar.expert/explorer/testnet/tx/${burn}`);
    expect(html).toContain('Refund burned on Stellar');
    expect(html).toContain('Received on Ethereum Sepolia');
    expect(html).toContain(`https://sepolia.etherscan.io/tx/${receive}`);
    expect(html).not.toContain('Arriving');
  });

  it('keeps the arriving line when the route has no answer yet, fails or returns rubbish', async () => {
    const failing = (): Promise<Response> => Promise.reject(new Error('offline'));
    for (const fetchFn of [answer(404, 'Not found.'), failing, answer(200, { chain: 'nowhere' }), answer(200, { chain: 'constructor' }), answer(200, null), answer(200, { receiveTx: '<script>' })]) {
      expect(await readRefundLeg(fetchFn, 'https://w.example/refund-leg', burn)).toBeUndefined();
    }
    expect(panel(leg)).toContain('Arriving on Ethereum Sepolia, usually within 5 minutes');
  });

  it('says it is taking longer than usual after 30 minutes', () => {
    expect(panel(leg, leg.sentAt + 1800)).toContain('Taking longer than usual');
  });

  it('says a refund received outside the relayer is received, without a link', async () => {
    const answered = await readRefundLeg(answer(200, { chain: 'ethereum-sepolia' }), 'https://w.example/refund-leg', burn);
    expect(answered).toEqual({ kind: 'received' });
    const html = panel({ ...leg, answer: { kind: 'received' } }, leg.sentAt + 3000);
    expect(html).toContain('Received on Ethereum Sepolia');
    expect(html).not.toContain('Taking longer');
    expect(html).not.toContain('sepolia.etherscan.io');
  });

  it('says a refund refused as foreign in plain words and stops waiting for it', async () => {
    const answered = await readRefundLeg(answer(200, { foreign: true }), 'https://w.example/refund-leg', burn);
    expect(answered).toEqual({ kind: 'foreign' });
    expect(panel({ ...leg, answer: { kind: 'foreign' } })).toContain('The relayer did not complete it');
    expect(legWaiting({ ...leg, answer: { kind: 'foreign' } }, leg.sentAt)).toBe(false);
  });
});

describe('the refund watcher', () => {
  const sent: PendingPayment = { txHash: receive, customerId: '7', outcome: 'paid', sentAt: leg.sentAt };

  it('polls while a payment or a leg waits and stops when both are done or late', () => {
    expect(shouldPoll([], [], leg.sentAt)).toBe(false);
    expect(shouldPoll([sent], [], leg.sentAt + 60)).toBe(true);
    expect(shouldPoll([], [leg], leg.sentAt + 60)).toBe(true);
    expect(shouldPoll([], [{ ...leg, answer: { kind: 'received' } }], leg.sentAt + 60)).toBe(false);
    expect(shouldPoll([sent], [leg], leg.sentAt + 1800)).toBe(false);
  });

  function build(reply: () => Promise<Response>, clock: () => number = () => leg.sentAt + 60) {
    const calls = { fetched: [] as string[], renders: 0, refreshes: 0, waits: 0 };
    const now = (): number => (calls.waits > 50 ? leg.sentAt + 1800 : clock());
    const watcher = refundWatcher({
      pending: () => [],
      refresh: () => { calls.refreshes += 1; return Promise.resolve(); },
      fetchFn: (url) => { calls.fetched.push(url); return reply(); },
      endpoint: 'https://w.example/refund-leg',
      now,
      wait: () => { calls.waits += 1; return new Promise((resolve) => { setTimeout(resolve, 0); }); },
      render: () => { calls.renders += 1; },
    });
    return { calls, watcher };
  }
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 200); });

  it('starts on track, asks the route for the burn, records the answer, redraws and stops', async () => {
    const { calls, watcher } = build(answer(200, { chain: 'ethereum-sepolia', receiveTx: receive }));
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(calls.fetched).toEqual([`https://w.example/refund-leg?tx=${burn}`]);
    expect(watcher.legs.get('card')?.answer).toEqual({ kind: 'received', tx: receive });
    expect(calls.renders).toBeGreaterThanOrEqual(2);
    expect(calls.refreshes).toBe(0);
  });

  it('keeps asking while the route has no answer and survives a failing route', async () => {
    let asked = 0;
    const { calls, watcher } = build(() => { asked += 1; return asked < 3 ? Promise.reject(new Error('offline')) : answer(404, 'x')(); }, () => leg.sentAt + (asked >= 3 ? 1800 : 60));
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(calls.fetched).toHaveLength(3);
    expect(watcher.legs.get('card')?.answer).toBeUndefined();
  });
});

describe('the refund glue in the sandbox page', () => {
  const settled = (): ReturnType<typeof stray> => stray({}, { kind: 'refund', txHash: burn });
  const card = stray().deposit.txHash;
  const tracked = (): { track: (c: string, b: string, s: number) => void; seen: [string, string, number][] } => {
    const seen: [string, string, number][] = [];
    return { seen, track: (c, b, s) => { seen.push([c, b, s]); } };
  };

  it('tracks the burn of a refund that has just settled, timed from now', () => {
    const { seen, track } = tracked();
    noteRefund(card, { ok: true, hash: burn, url: 'u' }, new Map(), track, 500);
    expect(seen).toEqual([[card, burn, 500]]);
  });

  it('remembers when a refund of unknown result was signed and tracks nothing yet', () => {
    const { seen, track } = tracked();
    const signedAt = new Map<string, number>();
    noteRefund(card, { ok: false, message: 'late', signed: { hash: burn, url: 'u' } }, signedAt, track, 500);
    expect(seen).toEqual([]);
    expect(signedAt.get(card)).toBe(500);
  });

  it('tracks a leg found on refresh from the time it was signed, else from now', () => {
    const first = tracked();
    trackSettledRefunds([settled()], new Map(), new Map([[card, 300]]), first.track, 500, pins);
    expect(first.seen).toEqual([[card, burn, 300]]);
    const second = tracked();
    trackSettledRefunds([settled()], new Map(), new Map(), second.track, 500, pins);
    expect(second.seen).toEqual([[card, burn, 500]]);
  });

  it('skips a leg already tracked, an unsettled card and a credit', () => {
    const { seen, track } = tracked();
    trackSettledRefunds([settled()], new Map([[card, leg]]), new Map(), track, 500, pins);
    trackSettledRefunds([stray()], new Map(), new Map(), track, 500, pins);
    trackSettledRefunds([stray({}, { kind: 'credit', txHash: burn })], new Map(), new Map(), track, 500, pins);
    expect(seen).toEqual([]);
  });

  it('does not track a refund settled in an earlier visit', () => {
    const { seen, track } = tracked();
    trackSettledRefunds([settled()], new Map(), new Map(), track, 500, new Map());
    expect(seen).toEqual([]);
  });
});
