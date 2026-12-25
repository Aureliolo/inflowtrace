import { describe, expect, it } from 'vitest';
import type { DeskView } from './desk-model.ts';
import type { ChainBalance } from './payments.ts';
import { backoff, owedRefresh, readAgreeing, rereadTurn, shownTime, type Reads, type Shown } from './reread.ts';
import type { Transit, TransitBurn } from './transit.ts';

const viewAt = (...times: number[]): DeskView =>
  ({ items: [], deposits: times.map((ledgerTime) => ({ ledgerTime })) }) as unknown as DeskView;
const balance = (amount: bigint): ChainBalance[] => [{ treasury: 'C', balance: amount }];
const burn = (tx: string): TransitBurn => ({ tx: tx as never, domain: 0, amount: 1n, time: 1 });
const burns: Transit = { burns: [burn('0xa'), burn('0xb')], failed: [], at: 1 };

function desk(over: Partial<Reads> = {}, transit: Transit | undefined = burns) {
  const shown: Shown = { view: viewAt(), chain: balance(5n), transit };
  const asked: string[] = [];
  const reads: Reads = {
    shown: () => shown,
    newer: (view) => Promise.resolve({ view: { ...view }, changed: false }),
    chain: () => Promise.resolve(balance(5n)),
    agrees: () => true,
    arrived: () => (_, tx) => {
      asked.push(tx);
      return Promise.resolve(tx === '0xa' ? undefined : false);
    },
    ...over,
  };
  return { shown, asked, reads };
}

describe('a re-read turn', () => {
  it('asks again for every burn in transit on each turn, also when nothing else changed', async () => {
    const { asked, reads } = desk();
    expect((await rereadTurn(reads))?.changed).toBe(false);
    await rereadTurn(reads);
    expect(asked).toEqual(['0xa', '0xb', '0xa', '0xb']);
  });

  it('takes an arrived burn off the list and keeps one whose lookup failed', async () => {
    const { reads } = desk({ arrived: () => (_, tx) => Promise.resolve(tx === '0xb' ? true : undefined) });
    const turn = await rereadTurn(reads);
    expect(turn?.transit).toEqual({ burns: [burn('0xa')], failed: [], at: 1 });
    expect(turn?.changed).toBe(true);
  });

  it('reads both again when the books and the chain disagree', async () => {
    let reads = 0;
    const pair = await readAgreeing(
      () => Promise.resolve((reads += 1)),
      () => Promise.resolve(balance(2n)),
      (read, chain) => BigInt(read) === chain[0]?.balance,
    );
    expect(pair).toEqual([2, balance(2n)]);
  });

  it('reads twice when a difference appears, then once while it lasts', async () => {
    let asked = 0;
    const { shown, reads } = desk({
      newer: (view) => {
        asked += 1;
        return Promise.resolve({ view: { ...view }, changed: false });
      },
      chain: () => Promise.resolve(balance(6n)),
      agrees: (_, chain) => chain[0]?.balance === 5n,
    });
    await rereadTurn(reads);
    expect(asked).toBe(2);
    shown.chain = balance(6n);
    expect(await rereadTurn(reads)).toMatchObject({ complete: true });
    expect(asked).toBe(3);
  });

  it('asks for a full refresh when the RPC no longer keeps everything since the last read', async () => {
    const { reads } = desk({
      newer: (view) => Promise.resolve({ view: { ...view, movedFrom: 80 }, changed: false }),
    });
    expect(await rereadTurn(reads)).toMatchObject({ behind: true });
  });

  it('never compares new books with the old balance, and says the turn was not whole', async () => {
    const failed = { chain: () => Promise.resolve(undefined) };
    const moved = desk({ ...failed, newer: (view) => Promise.resolve({ view: { ...view }, changed: true }) });
    expect(await rereadTurn(moved.reads)).toMatchObject({ chain: undefined, changed: true, complete: false });
    expect(await rereadTurn(desk(failed).reads)).toMatchObject({ chain: balance(5n), complete: false });
  });

  it('gives way to a view that arrived during the last wait', async () => {
    const { shown, reads } = desk({
      arrived: () => () => {
        shown.view = viewAt();
        return Promise.resolve(true);
      },
    });
    expect(await rereadTurn(reads)).toBeUndefined();
  });

  it('leaves a transit list that was replaced while it asked', async () => {
    const fresh: Transit = { burns: [burn('0xc')], failed: [] };
    const { shown, reads } = desk({
      arrived: () => () => {
        shown.transit = fresh;
        return Promise.resolve(true);
      },
    });
    expect((await rereadTurn(reads))?.transit).toBe(fresh);
  });
});

describe('after a failed turn', () => {
  it('waits 1, 2, 4 and then 8 minutes, and starts over after a success', () => {
    const waits = backoff();
    const gap = (): number => {
      waits.ran(false);
      let minutes = 1;
      while (waits.skips()) minutes += 1;
      return minutes;
    };
    expect([gap(), gap(), gap(), gap(), gap()]).toEqual([1, 2, 4, 8, 8]);
    waits.ran(true);
    expect(waits.skips()).toBe(false);
    expect(gap()).toBe(1);
  });
});

describe('a full refresh after falling behind', () => {
  it('stays owed while it fails and counts each failure, then is done', async () => {
    let failures = 0;
    const answers = [false, false, true];
    const full = owedRefresh(
      () => Promise.resolve(answers.shift() === true),
      () => (failures += 1),
    );
    expect(full.owed()).toBe(false);
    await full.run();
    await full.run();
    expect([full.owed(), failures]).toEqual([true, 2]);
    await full.run();
    expect([full.owed(), failures]).toEqual([false, 2]);
  });
});

describe('the time the desk counts from', () => {
  it('is never earlier than the newest ledger it shows', () => {
    expect(shownTime(100_500, viewAt(90, 160))).toBe(160);
    expect(shownTime(200_500, viewAt(160))).toBe(200);
  });
});
