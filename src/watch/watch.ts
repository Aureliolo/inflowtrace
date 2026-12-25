import { formatUnits } from 'viem';
import { CHAINS, USDC_DECIMALS, type ChainName } from '../burn/chains.ts';
import { formatExact } from '../recovery/format.ts';
import type { Attestation, Attested } from '../relayer/attestation.ts';
import type { DeliverResult } from '../relayer/deliver.ts';
import { MIN_SWEEP, type DepositSweeps } from '../deposit/sweep.ts';
import { messageOf } from '../result.ts';
import type { Burn, ChainReader } from './reader.ts';

interface ChainState {
  next: string;
  pending: string[];
  since?: Record<string, number>;
}
export type WatchState = Partial<Record<ChainName, ChainState>>;

export interface WatchDeps {
  readers: Record<ChainName, ChainReader>;
  attestOnce: (chain: ChainName, burnTx: string) => Promise<Attested | undefined>;
  receive: (attestation: Attestation) => Promise<DeliverResult>;
  load: () => WatchState;
  save: (state: WatchState) => void;
  say: (line: string) => void;
  deposits?: readonly DepositSweeps[];
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export const GIVE_UP_MS = 24 * 60 * 60 * 1000;

export interface WatchOptions {
  once: boolean;
  intervalMs: number;
  fromBlock?: Partial<Record<ChainName, bigint>>;
  logRange?: Partial<Record<ChainName, bigint>>;
  minAmount?: bigint;
  maxBurns?: number;
  errorNamesOnly?: boolean;
}

export function parseState(text: string): WatchState {
  const bad = new Error('The state file is not a watch state. Delete it to start again.');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (error) {
    throw new Error(bad.message, { cause: error });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw bad;
  const state: WatchState = {};
  for (const [name, value] of Object.entries(body)) {
    const { next, pending, since } = (value ?? {}) as { next?: unknown; pending?: unknown; since?: unknown };
    if (
      !(name in CHAINS) ||
      typeof next !== 'string' ||
      !/^\d+$/.test(next) ||
      !Array.isArray(pending) ||
      !pending.every((tx) => typeof tx === 'string')
    )
      throw bad;
    if (
      since !== undefined &&
      (typeof since !== 'object' ||
        since === null ||
        Array.isArray(since) ||
        !Object.values(since).every((time) => typeof time === 'number' && Number.isFinite(time)))
    )
      throw bad;
    state[name as ChainName] = {
      next,
      pending: pending,
      ...(since !== undefined && { since: since as Record<string, number> }),
    };
  }
  return state;
}

export async function watch(deps: WatchDeps, options: WatchOptions): Promise<number> {
  const state = deps.load();
  let problems = 0;
  const why = (error: unknown): string =>
    options.errorNamesOnly ? (error instanceof Error ? error.name : 'Error') : messageOf(error);
  const problem = (line: string): void => {
    problems += 1;
    deps.say(line);
  };

  async function scan(chain: ChainName, saved: ChainState | undefined): Promise<ChainState> {
    const reader = deps.readers[chain];
    const head = await reader.head();
    const known = new Set(saved?.pending);
    const since: Record<string, number> = {};
    for (const tx of known) since[tx] = saved?.since?.[tx] ?? deps.now();
    const snapshot = (next: bigint): ChainState => ({
      next: String(next),
      pending: [...known],
      ...(known.size > 0 && { since: { ...since } }),
    });
    const explicit = options.fromBlock?.[chain];
    let from = saved
      ? BigInt(saved.next)
      : (explicit ?? (head > CHAINS[chain].recentBlocks ? head - CHAINS[chain].recentBlocks : 0n));
    if (!saved && explicit === undefined)
      deps.say(`${chain}: no saved state, starting at block ${String(from)} (head ${String(head)})`);
    const span = options.logRange?.[chain] ?? CHAINS[chain].logRange;
    const added: Burn[] = [];
    while (from <= head) {
      const to = from + span - 1n < head ? from + span - 1n : head;
      for (const burn of await reader.burns(from, to)) {
        if (known.has(burn.tx) || burn.amount < (options.minAmount ?? 0n)) continue;
        known.add(burn.tx);
        added.push(burn);
        since[burn.tx] = deps.now();
        const customer = burn.customerId === undefined ? 'no customer id' : `customer ${String(burn.customerId)}`;
        deps.say(
          `${chain} burn ${burn.tx}: ${formatUnits(burn.amount, USDC_DECIMALS)} USDC, ${customer}, waiting for Circle`,
        );
      }
      from = to + 1n;
      state[chain] = snapshot(from);
      deps.save(state);
    }
    if (options.maxBurns !== undefined) {
      const newest = added.sort((a, b) => (a.block < b.block ? 1 : a.block > b.block ? -1 : 0));
      for (const dropped of newest.slice(options.maxBurns)) {
        known.delete(dropped.tx);
        Reflect.deleteProperty(since, dropped.tx);
      }
      if (newest.length > options.maxBurns)
        deps.say(`${chain}: ${String(newest.length)} new burns, handling the newest ${String(options.maxBurns)}`);
    }
    return snapshot(from);
  }

  async function sweepDeposits(deposits: DepositSweeps): Promise<void> {
    const gas = deposits.enoughGas ? await deposits.enoughGas().catch(() => undefined) : true;
    if (gas !== true) {
      const reason = gas === false ? 'the relayer key is low on gas' : 'could not read the gas balance';
      deps.say(`${deposits.chain} deposit addresses: ${reason}, sweeps skipped`);
      return;
    }
    for (const id of deposits.customerIds) {
      try {
        const balance = await deposits.balance(id);
        if (balance < MIN_SWEEP) continue;
        const hash = await deposits.sweep(id);
        deps.say(
          `${deposits.chain} deposit address of customer ${String(id)}: swept ${formatUnits(balance, USDC_DECIMALS)} USDC, transaction ${hash}`,
        );
      } catch (error) {
        if (deposits.postponed?.(error)) {
          deps.say(`${deposits.chain} deposit addresses: another send holds the relayer key, sweeps postponed`);
          return;
        }
        problem(`${deposits.chain} deposit address of customer ${String(id)}: ${why(error)}`);
      }
    }
  }

  async function settle(chain: ChainName, tx: string): Promise<boolean> {
    const attested = await deps.attestOnce(chain, tx);
    if (!attested) return false;
    const { attestations, refused } = attested;
    if (options.maxBurns !== undefined && attestations.length > 1) {
      deps.say(`${chain} burn ${tx}: ${String(attestations.length)} messages in one transaction, skipped`);
      return true;
    }
    if (refused > 0)
      deps.say(
        `${chain} burn ${tx}: ${String(refused)} message${refused === 1 ? '' : 's'} naming our receiver ${refused === 1 ? 'is' : 'are'} not a USDC burn, ignored`,
      );
    let all = true;
    for (const attestation of attestations) {
      const delivery = await deps.receive(attestation);
      if (delivery.status === 'failed') {
        problem(
          `${chain} burn ${tx}: delivery failed, will retry${options.errorNamesOnly ? '' : `: ${delivery.error}`}`,
        );
        all = false;
      } else if (delivery.status === 'already-delivered') {
        deps.say(`${chain} burn ${tx}: already received, nothing to do`);
      } else {
        const { arrival } = delivery;
        const who = arrival?.toMuxedId === undefined ? '' : ` for customer ${String(arrival.toMuxedId)}`;
        deps.say(
          `${chain} burn ${tx}: arrived on Stellar${arrival ? `, ${formatExact(arrival.amount)} USDC${who}` : ''}, transaction ${delivery.hash}`,
        );
      }
    }
    return all;
  }

  for (;;) {
    for (const chain of Object.keys(CHAINS) as ChainName[]) {
      for (const deposits of deps.deposits ?? []) if (deposits.chain === chain) await sweepDeposits(deposits);
      try {
        const scanned = await scan(chain, state[chain]);
        state[chain] = scanned;
        deps.save(state);
        for (const tx of scanned.pending) {
          const settled = await settle(chain, tx).catch((error: unknown) => {
            problem(`${chain} burn ${tx}: ${why(error)}`);
            return false;
          });
          const expired = !settled && deps.now() - (scanned.since?.[tx] ?? deps.now()) > GIVE_UP_MS;
          if (expired) problem(`${chain} burn ${tx}: not received after 24 hours, giving up. Try \`relay\` by hand.`);
          if (settled || expired) {
            scanned.pending = scanned.pending.filter((other) => other !== tx);
            if (scanned.since) {
              const kept = Object.entries(scanned.since).filter(([other]) => other !== tx);
              if (kept.length > 0) scanned.since = Object.fromEntries(kept);
              else delete scanned.since;
            }
            deps.save(state);
          }
        }
      } catch (error) {
        problem(`${chain}: ${why(error)}`);
      }
    }
    if (options.once) return problems;
    await deps.sleep(options.intervalMs);
  }
}
