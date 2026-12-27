import type { DeskItem } from '../desk/items.ts';
import { recordedAt, type DeskView } from './desk-model.ts';
import type { ChainBalance } from './payments.ts';
import type { Arrived, Transit } from './transit.ts';

export interface Shown {
  view: DeskView;
  chain: readonly ChainBalance[] | undefined;
  transit: Transit | undefined;
}

export interface Reads {
  shown: () => Shown | undefined;
  newer: (view: DeskView) => Promise<{ view: DeskView; changed: boolean }>;
  chain: () => Promise<ChainBalance[] | undefined>;
  agrees: (view: DeskView, chain: readonly ChainBalance[]) => boolean;
  arrived: (items: readonly DeskItem[]) => Arrived;
}

export interface Turn extends Shown {
  changed: boolean;
  complete: boolean;
  behind: boolean;
}

export async function readAgreeing<R>(
  read: () => Promise<R>,
  chain: () => Promise<ChainBalance[] | undefined>,
  agrees: (read: R, balances: readonly ChainBalance[]) => boolean,
): Promise<[R, ChainBalance[] | undefined]> {
  const both = (): Promise<[R, ChainBalance[] | undefined]> => Promise.all([read(), chain()]);
  const pair = await both();
  return pair[1] !== undefined && !agrees(pair[0], pair[1]) ? both() : pair;
}

const balancesOf = (chain: readonly ChainBalance[] | undefined): string =>
  (chain ?? []).map(({ treasury, balance }) => `${treasury} ${String(balance)}`).join();

export async function keepBurns(before: Transit | undefined, read: Transit, arrived: Arrived): Promise<Transit> {
  const missed = (before?.burns ?? []).filter((burn) => read.failed.includes(burn.domain));
  const gone = await Promise.all(missed.map(({ domain, tx }) => arrived(domain, tx)));
  return { ...read, burns: [...read.burns, ...missed.filter((_, i) => gone[i] !== true)] };
}

export async function rereadTurn(reads: Reads): Promise<Turn | undefined> {
  const before = reads.shown();
  if (!before) return undefined;
  const from = before.view;
  const differed = before.chain !== undefined && !reads.agrees(from, before.chain);
  const [{ view, changed }, chain] = await readAgreeing(
    () => reads.newer(from),
    reads.chain,
    (read, balances) => differed || reads.agrees(read.view, balances),
  );
  const asked = reads.shown()?.transit;
  const arrived = reads.arrived(view.items);
  const gone = await Promise.all((asked?.burns ?? []).map(({ domain, tx }) => arrived(domain, tx)));
  const after = reads.shown();
  if (after?.view !== from) return undefined;
  const dropped = after.transit === asked && gone.includes(true);
  const transit =
    dropped && asked ? { ...asked, burns: asked.burns.filter((_, i) => gone[i] !== true) } : after.transit;
  const balances = chain ?? (changed ? undefined : after.chain);
  return {
    view,
    chain: balances,
    transit,
    changed: changed || dropped || balancesOf(balances) !== balancesOf(after.chain),
    complete: chain !== undefined,
    behind: view.movedFrom !== undefined,
  };
}

export function backoff(): { skips: () => boolean; waiting: () => boolean; ran: (worked: boolean) => void } {
  let failures = 0;
  let skip = 0;
  return {
    waiting: () => skip > 0,
    skips: () => {
      if (skip === 0) return false;
      skip -= 1;
      return true;
    },
    ran: (worked) => {
      failures = worked ? 0 : failures + 1;
      skip = worked ? 0 : 2 ** Math.min(failures - 1, 3) - 1;
    },
  };
}

export const shownTime = (clockMs: number, view: DeskView): number =>
  Math.max(Math.floor(clockMs / 1000), recordedAt(view));
