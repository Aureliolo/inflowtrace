import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import {
  legMemory,
  legWaiting,
  noteRefund,
  readAndTrack,
  readRefundLeg,
  refundWatcher,
  historyHtml,
  legNote,
  shouldPoll,
  trackSettledRefunds,
  type PendingPayment,
  type RefundLeg,
} from './sandbox-model.ts';
import { config, stray } from './testing.ts';
import { refundState } from './badges.ts';

const burn = 'f'.repeat(64);
const receive = `0x${'ab'.repeat(32)}`;
const leg: RefundLeg = { burn, sentAt: 1_797_333_000 };
const done = (l: RefundLeg) => stray({}, { kind: 'refund', txHash: burn, at: l.sentAt });
const panel = (l: RefundLeg, now = l.sentAt + 60): string => {
  const item = done(l);
  const { txHash } = item.deposit;
  return historyHtml([item], {
    treasury: config.treasury,
    legs: new Map([[txHash, l]]),
    expanded: new Set([txHash]),
    now,
  });
};
const pins = new Map([[stray().deposit.txHash, 'settled']]);
const answer = (status: number, body: unknown) => (): Promise<Response> =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

afterEach(() => {
  vi.useRealTimers();
});

describe('the refund legs on a settled sandbox card', () => {
  it('shows the Stellar burn and the receive once the route answers', async () => {
    const received = await readRefundLeg(
      answer(200, { chain: 'ethereum-sepolia', receiveTx: receive }),
      'https://w.example/refund-leg',
      burn,
    );
    expect(received).toEqual({ kind: 'received', tx: receive });
    const html = panel({ ...leg, ...(received?.kind === 'received' && { answer: received }) });
    expect(html).toContain(`https://stellar.expert/explorer/testnet/tx/${burn}`);
    expect(html).toContain('Arrived on Ethereum Sepolia');
    expect(html).toContain('Refunded</span>');
    expect(html).not.toContain('>Arrived</span>');
    expect(panel(leg)).toContain('Refund sent</span>');
    expect(panel(leg)).not.toContain('Refunded');
    expect(panel({ ...leg, unavailable: true })).toContain('Refund sent</span>');
    expect(panel(leg, leg.sentAt + 1801)).not.toContain('Refunded');
    expect(html).toContain(`https://sepolia.etherscan.io/tx/${receive}`);
    expect(html).not.toContain('Arriving');
  });

  it('keeps the arriving line when the route has no answer yet, fails or returns rubbish', async () => {
    for (const fetchFn of [
      answer(404, 'Not found.'),
      answer(200, { chain: 'nowhere' }),
      answer(200, { chain: 'constructor' }),
      answer(200, null),
      answer(200, { receiveTx: '<script>' }),
    ]) {
      expect(await readRefundLeg(fetchFn, 'https://w.example/refund-leg', burn)).toBeUndefined();
    }
    expect(panel(leg)).toContain('Arriving on Ethereum Sepolia, usually 1 to 5 minutes');
  });

  it('reports an unreachable or failing route as unavailable, and shows it on the card', async () => {
    const failing = (): Promise<Response> => Promise.reject(new Error('offline'));
    for (const fetchFn of [failing, answer(500, 'x')]) {
      expect(await readRefundLeg(fetchFn, 'https://w.example/refund-leg', burn)).toEqual({ kind: 'unavailable' });
    }
    const unread = panel({ ...leg, unavailable: true });
    expect(unread).not.toContain('unavailable');
    expect(unread).toContain('Arrival could not be read just now. The refund was sent.');
    expect(unread).toMatch(
      /href="https:\/\/sepolia\.etherscan\.io\/token\/0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238\?a=0x9eF2513068b57e791e193D9bB176216cA7182Fc6"[^>]*>Etherscan<\/a>/,
    );
    expect(panel({ ...leg, checked: true }, leg.sentAt + 1801)).toMatch(
      /sepolia\.etherscan\.io\/token\/0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238\?a=0x/,
    );
    expect(panel({ ...leg, answer: { kind: 'received' } })).toMatch(
      /Arrived\.[^<]*<a href="https:\/\/sepolia\.etherscan\.io\/token\/0x/,
    );
    expect(panel({ ...leg, unavailable: true, answer: { kind: 'received' } })).not.toContain('unavailable');
  });

  it('says it is later than usual, with a next step, once the expected time has passed and the route has been asked', () => {
    const html = panel({ ...leg, checked: true }, leg.sentAt + 1801);
    expect(panel({ ...leg, checked: true }, leg.sentAt + 1800)).toContain('Arriving on Ethereum Sepolia');
    expect(html).toContain(
      'Later than the usual 5 minutes. We retry every minute, so check back shortly. ' +
        'The Stellar transaction shows the refund was sent.',
    );
    expect(html).not.toContain('>Delayed</span>');
    expect(html).not.toContain('Arriving');
    expect(panel({ ...leg, checked: true }, leg.sentAt + 300)).toContain('Arriving on Ethereum Sepolia');
  });

  it('says there is no arrival record, not Delayed, once the relayer has stopped looking', () => {
    const html = panel({ ...leg, checked: true, unarrived: false }, leg.sentAt + 30_000);
    expect(html).toContain('No arrival record. Check the refunded USDC on');
    expect(html).toContain('Refunded</span>');
    expect(html).not.toContain('Delayed');
  });

  it('says it is checking, not arriving or delayed, for an old refund the route has not been asked about yet', () => {
    const html = panel(leg, leg.sentAt + 7200);
    expect(html).toContain('Checking arrival');
    expect(html).not.toContain('Arriving');
    expect(html).not.toContain('>Delayed</span>');
  });

  it('keeps the arrival inside the opened History row', () => {
    const item = done(leg);
    const closed = historyHtml([item], { treasury: config.treasury, legs: new Map([[item.deposit.txHash, leg]]) });
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain(`stellar.expert/explorer/testnet/tx/${burn}`);
    expect(closed).not.toContain('Arriv');
    expect(closed).not.toContain('class="res');
  });

  it('notes a foreign or unreadable arrival beside the card, and nothing while it is on its way', () => {
    const item = done(leg);
    expect(legNote(item, { ...leg, answer: { kind: 'foreign' } }, leg.sentAt)).toContain('did not complete it');
    expect(legNote(item, { ...leg, unavailable: true }, leg.sentAt)).toContain('could not be read');
    expect(legNote(item, leg, leg.sentAt)).toBe('');
    expect(legNote(item, { ...leg, answer: { kind: 'received' } }, leg.sentAt)).toBe('');
  });

  it('says a refund received outside the relayer is received, linking the refunded address', async () => {
    const answered = await readRefundLeg(
      answer(200, { chain: 'ethereum-sepolia' }),
      'https://w.example/refund-leg',
      burn,
    );
    expect(answered).toEqual({ kind: 'received' });
    const html = panel({ ...leg, answer: { kind: 'received' } }, leg.sentAt + 3000);
    expect(html).toContain('Arrived on Ethereum Sepolia');
    expect(html).not.toContain('Delayed');
    expect(html).not.toContain('sepolia.etherscan.io/tx/');
    expect(html).toContain('sepolia.etherscan.io/token/0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238?a=0x');
  });

  it('opens the arrival from the History row and says when the page saw it', () => {
    const answered: RefundLeg = { ...leg, answer: { kind: 'received', tx: receive } };
    const item = done(answered);
    const { txHash } = item.deposit;
    const html = historyHtml([item], {
      treasury: config.treasury,
      legs: new Map([[txHash, answered]]),
      approved: new Map([
        [txHash, { choice: { kind: 'refund' }, at: leg.sentAt, postQuantum: false, tx: burn, doneAt: leg.sentAt + 60 }],
      ]),
      expanded: new Set([txHash]),
    });
    expect(html).toMatch(new RegExp(`sepolia\\.etherscan\\.io/tx/${receive}"[^>]*>View</a>`));
    expect(html).toContain(`stellar.expert/explorer/testnet/tx/${burn}`);
    expect(html).toContain(`Seen here at ${new Date((leg.sentAt + 60) * 1000).toISOString().slice(11, 16)} UTC.`);
  });

  it('says a refund refused as foreign in plain words and stops waiting for it', async () => {
    const answered = await readRefundLeg(answer(200, { foreign: true }), 'https://w.example/refund-leg', burn);
    expect(answered).toEqual({ kind: 'foreign' });
    expect(panel({ ...leg, answer: { kind: 'foreign' } })).toContain(
      'The refund left Stellar but was not delivered, because its details do not match this deposit. Open the Stellar transaction to check it.',
    );
    expect(legWaiting({ ...leg, answer: { kind: 'foreign' } }, leg.sentAt)).toBe(false);
  });
});

describe('the refund watcher', () => {
  const sent: PendingPayment = { txHash: receive, customerId: '7', outcome: 'paid', amount: '1', sentAt: leg.sentAt };

  it('polls while a payment or a leg waits and stops when both are done or late', () => {
    expect(shouldPoll([], [], leg.sentAt)).toBe(false);
    expect(shouldPoll([sent], [], leg.sentAt + 60)).toBe(true);
    expect(shouldPoll([], [leg], leg.sentAt + 60)).toBe(true);
    expect(shouldPoll([], [{ ...leg, answer: { kind: 'received' } }], leg.sentAt + 60)).toBe(false);
    expect(shouldPoll([sent], [leg], leg.sentAt + 1800)).toBe(true);
    expect(shouldPoll([sent], [{ ...leg, checked: true }], leg.sentAt + 1800)).toBe(false);
  });

  function build(reply: () => Promise<Response>, clock: () => number = () => leg.sentAt + 60) {
    const calls = { fetched: [] as string[], renders: 0, refreshes: 0, waits: 0 };
    const now = (): number => (calls.waits > 50 ? leg.sentAt + 1800 : clock());
    const watcher = refundWatcher({
      pending: () => [],
      refresh: () => {
        calls.refreshes += 1;
        return Promise.resolve();
      },
      fetchFn: (url) => {
        calls.fetched.push(url);
        return reply();
      },
      endpoint: 'https://w.example/refund-leg',
      now,
      wait: () => {
        calls.waits += 1;
        return new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      },
      render: () => {
        calls.renders += 1;
      },
    });
    return { calls, watcher };
  }
  beforeEach(() => {
    vi.useFakeTimers();
  });
  const settle = () => vi.advanceTimersByTimeAsync(200);

  it('starts on track, asks the route for the burn, records the answer, redraws and stops', async () => {
    const { calls, watcher } = build(answer(200, { chain: 'ethereum-sepolia', receiveTx: receive }));
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(calls.fetched).toEqual([`https://w.example/refund-leg?tx=${burn}`]);
    expect(watcher.legs.get('card')?.answer).toEqual({ kind: 'received', tx: receive });
    expect(calls.renders).toBeGreaterThanOrEqual(2);
    expect(calls.refreshes).toBe(0);
  });

  it('asks the route about a tracked refund at once, before the first poll wait ends', async () => {
    const fetched: string[] = [];
    const watcher = refundWatcher({
      pending: () => [],
      refresh: () => Promise.resolve(),
      fetchFn: (url) => {
        fetched.push(url);
        return answer(200, { chain: 'ethereum-sepolia', receiveTx: receive })();
      },
      endpoint: 'https://w.example/refund-leg',
      now: () => leg.sentAt + 86_400,
      wait: () => new Promise(() => undefined),
      render: () => undefined,
    });
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(fetched).toEqual([`https://w.example/refund-leg?tx=${burn}`]);
    expect(watcher.legs.get('card')?.answer).toEqual({ kind: 'received', tx: receive });
  });

  it('asks once per tracked refund when several are tracked in one go', async () => {
    const { calls, watcher } = build(answer(200, { chain: 'ethereum-sepolia', receiveTx: receive }));
    for (const c of ['a', 'b', 'c']) watcher.track(c, c.repeat(64), leg.sentAt);
    await settle();
    expect(calls.fetched).toHaveLength(3);
    expect([...watcher.legs.values()].every((l) => l.checked === true)).toBe(true);
  });

  it('marks the leg unavailable while the route fails and clears it once it answers', async () => {
    const down = build(() => Promise.reject(new Error('offline')));
    down.watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(down.watcher.legs.get('card')?.unavailable).toBe(true);
    let asked = 0;
    const { watcher } = build(() => {
      asked += 1;
      return asked < 2 ? Promise.reject(new Error('offline')) : answer(200, { chain: 'ethereum-sepolia' })();
    });
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(watcher.legs.get('card')?.unavailable).toBe(false);
    expect(watcher.legs.get('card')?.answer).toEqual({ kind: 'received' });
  });

  it('marks a leg checked after the first answer, even an empty one, and stops asking once it is late', async () => {
    const { calls, watcher } = build(answer(404, 'x'), () => leg.sentAt + 1800);
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(watcher.legs.get('card')?.checked).toBe(true);
    expect(calls.fetched).toHaveLength(1);
  });

  it.each([
    [4000, 'Refund sent'],
    [30_000, 'Refunded'],
  ])('reads no record %i s after sending as %s', async (age, words) => {
    const now = () => leg.sentAt + age;
    const { watcher } = build(answer(404, 'x'), now);
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(refundState(watcher.legs.get('card'), leg.sentAt, now())).toBe(words);
  });

  it('reports a rate-limited answer as limited, not as no answer', async () => {
    expect(await readRefundLeg(answer(429, 'Too many requests.'), 'https://w.example/refund-leg', burn)).toEqual({
      kind: 'limited',
    });
  });

  it('does not mark a late leg checked on a rate-limited answer, and asks again', async () => {
    let asked = 0;
    const { calls, watcher } = build(
      () => {
        asked += 1;
        return asked < 3 ? answer(429, 'x')() : answer(200, { chain: 'ethereum-sepolia', receiveTx: receive })();
      },
      () => leg.sentAt + 1800,
    );
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(calls.fetched).toHaveLength(3);
    expect(watcher.legs.get('card')?.answer).toEqual({ kind: 'received', tx: receive });
  });

  it('keeps asking while the route has no answer and survives a failing route', async () => {
    let asked = 0;
    const { calls, watcher } = build(
      () => {
        asked += 1;
        return asked < 3 ? Promise.reject(new Error('offline')) : answer(404, 'x')();
      },
      () => leg.sentAt + (asked >= 3 ? 1800 : 60),
    );
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(calls.fetched).toHaveLength(3);
    expect(watcher.legs.get('card')?.answer).toBeUndefined();
  });
  it('shows a rate-limited read as unavailable, never as in transit, and keeps asking with a growing pause', async () => {
    let asked = 0;
    const { watcher } = build(
      () => {
        asked += 1;
        return answer(429, 'x')();
      },
      () => leg.sentAt + 7200,
    );
    watcher.track('card', burn, leg.sentAt);
    await settle();
    const read = watcher.legs.get('card');
    expect(read?.unavailable).toBe(true);
    expect(read?.answer).toBeUndefined();
    expect(asked).toBeGreaterThan(2);
    expect(asked).toBeLessThan(12);
    const html = panel(read ?? leg, leg.sentAt + 7200);
    expect(html).toContain('Arrival could not be read just now.');
    expect(html).toContain('Refunded</span>');
    expect(html).not.toContain('In transit');
    expect(html).not.toContain('Checking arrival');
  });

  it('spaces rate-limited reads further apart each time', async () => {
    const reads: number[] = [];
    let ticks = 0;
    const watcher = refundWatcher({
      pending: () => [],
      refresh: () => Promise.resolve(),
      fetchFn: () => {
        reads.push(ticks);
        return answer(429, 'x')();
      },
      endpoint: 'https://w.example/refund-leg',
      now: () => (ticks > 24 ? leg.sentAt + 1800 : leg.sentAt + 7200),
      wait: () => {
        ticks += 1;
        return Promise.resolve();
      },
      render: () => undefined,
    });
    watcher.track('card', burn, leg.sentAt);
    await settle();
    expect(reads).toEqual([0, 2, 3, 6, 13, 20, 27, 34, 41, 48]);
  });

  it('stops asking after ten failed reads', () => {
    expect(legWaiting({ ...leg, unavailable: true, failures: 9 }, leg.sentAt + 7200)).toBe(true);
    expect(legWaiting({ ...leg, unavailable: true, failures: 10 }, leg.sentAt + 7200)).toBe(false);
  });

  it('says only that it is checking, not in transit, for an old refund whose read is still out', () => {
    const html = panel(leg, leg.sentAt + 7200);
    expect(html).toContain('Checking arrival');
    expect(html).not.toContain('In transit');
  });

  it('remembers an arrival, so a later load that is rate-limited still shows it arrived', async () => {
    const store = new Map<string, string>();
    const memory = legMemory({
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    });
    const deps = {
      pending: () => [],
      refresh: () => Promise.resolve(),
      endpoint: 'https://w.example/refund-leg',
      now: () => leg.sentAt + 7200,
      wait: () => new Promise<void>(() => undefined),
      render: () => undefined,
      memory,
    };
    const first = refundWatcher({ ...deps, fetchFn: answer(200, { chain: 'ethereum-sepolia', receiveTx: receive }) });
    first.track('card', burn, leg.sentAt);
    await settle();
    const fetched: string[] = [];
    const second = refundWatcher({
      ...deps,
      fetchFn: (url) => {
        fetched.push(url);
        return answer(429, 'x')();
      },
    });
    second.track('card', burn, leg.sentAt);
    await settle();
    expect(fetched).toEqual([]);
    expect(second.legs.get('card')?.answer).toEqual({ kind: 'received', tx: receive });
  });

  it('ignores a remembered value it cannot read and a store that throws', () => {
    const junk = legMemory({ getItem: () => '{not json', setItem: () => undefined });
    expect(junk.load(burn)).toBeUndefined();
    const broken = legMemory({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(broken.load(burn)).toBeUndefined();
    expect(() => {
      broken.save(burn, { kind: 'foreign' });
    }).not.toThrow();
    expect(legMemory({ getItem: () => '{"kind":"received","tx":"<x>"}', setItem: () => undefined }).load(burn)).toEqual(
      { kind: 'received' },
    );
  });
});

describe('the refund glue in the sandbox page', () => {
  const settled = (): ReturnType<typeof stray> => stray({}, { kind: 'refund', txHash: burn });
  const card = stray().deposit.txHash;
  const tracked = (): { track: (c: string, b: string, s: number) => void; seen: [string, string, number][] } => {
    const seen: [string, string, number][] = [];
    return {
      seen,
      track: (c, b, s) => {
        seen.push([c, b, s]);
      },
    };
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

  it('follows a refund settled long ago in an earlier visit from its own settle time, so it is checked once and shown late', () => {
    const { seen, track } = tracked();
    trackSettledRefunds(
      [stray({}, { kind: 'refund', txHash: burn, at: 100 })],
      new Map(),
      new Map(),
      track,
      100 + 7200,
      new Map(),
    );
    expect(seen).toEqual([[card, burn, 100]]);
  });

  it('times a refund with no settle time on chain from the epoch, so it never reads as fresh', () => {
    const { seen, track } = tracked();
    trackSettledRefunds([settled()], new Map(), new Map(), track, 500, new Map());
    expect(seen).toEqual([[card, burn, 0]]);
  });

  it('follows the second leg of every settled refund shown after a reload', () => {
    const { seen, track } = tracked();
    const recent = (c: string, at: number) =>
      stray({ txHash: c.repeat(64) }, { kind: 'refund', txHash: c.repeat(64), at });
    trackSettledRefunds(
      [recent('1', 900), recent('2', 800), recent('3', 700)],
      new Map(),
      new Map(),
      track,
      1000,
      new Map(),
    );
    expect(seen.map((s) => s[0][0])).toEqual(['1', '2', '3']);
    expect(seen[0]?.[2]).toBe(900);
  });

  it('follows a refund first read as open and later settled, through the page read', () => {
    const { seen, track } = tracked();
    const pinned = new Map<string, 'settled' | 'failed'>();
    const signedAt = new Map([[card, 300]]);
    readAndTrack([], [stray()], pinned, signedAt, new Map(), track, 500);
    expect(seen).toEqual([]);
    readAndTrack([], [settled()], pinned, signedAt, new Map(), track, 500);
    expect(seen).toEqual([[card, burn, 300]]);
  });

  it('passes a refund settled in this visit from the page read into tracking', () => {
    const { seen, track } = tracked();
    const pinned = new Map<string, 'settled' | 'failed'>([[card, 'settled']]);
    const cards = readAndTrack([], [settled()], pinned, new Map(), new Map(), track, 500);
    expect(cards).toHaveLength(1);
    expect(seen).toEqual([[card, burn, 500]]);
  });
});
