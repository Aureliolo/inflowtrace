import { existsSync } from 'node:fs';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { depositFactoryOn } from '../deploy/record.ts';
import { parse, usageError } from '../live/args.ts';
import { receiveAttested } from '../live/commands.ts';
import type { Live } from '../live/live.ts';
import { notStarted, type CliResult } from '../result.ts';
import { parseState, watch, type WatchDeps, type WatchOptions, type WatchState } from './watch.ts';

const CHAIN_LIST = Object.keys(CHAINS) as ChainName[];
const CHAIN_NAMES = CHAIN_LIST.join('|');
export const WATCH_USAGE = `inflowtrace watch [--deployments <file>] [--once] [--interval <seconds>] [--state <file>] [--from-block <${CHAIN_NAMES}>:<block>]...`;
const START_MARKER = ': no saved state, starting at block';
const DEFAULT_STATE = 'watch-state.json';
const DEFAULT_INTERVAL_S = 30;
const MIN_INTERVAL_S = 5;
// A day, far below the 2^31 ms a timer can wait.
const MAX_INTERVAL_S = 86_400;

export interface WatchIo {
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  say: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
}

function fromBlocks(values: string[] | undefined): NonNullable<WatchOptions['fromBlock']> {
  const blocks: NonNullable<WatchOptions['fromBlock']> = {};
  for (const value of values ?? []) {
    const [name, block, ...extra] = value.split(':');
    if (name === undefined || !(name in CHAINS) || block === undefined || !/^\d+$/.test(block) || extra.length > 0) {
      throw new Error(`--from-block must look like <${CHAIN_NAMES}>:<block>.`);
    }
    blocks[name as ChainName] = BigInt(block);
  }
  return blocks;
}

export async function runWatch(args: string[], io: WatchIo, live: Live): Promise<CliResult> {
  let options: WatchOptions;
  let statePath: string;
  try {
    const { values } = parse({
      args,
      options: {
        once: { type: 'boolean' },
        interval: { type: 'string' },
        state: { type: 'string' },
        'from-block': { type: 'string', multiple: true },
      },
    });
    const seconds = values.interval === undefined ? DEFAULT_INTERVAL_S : Number(values.interval);
    if (!Number.isInteger(seconds) || seconds < MIN_INTERVAL_S || seconds > MAX_INTERVAL_S) {
      throw new Error(
        `--interval must be a whole number of seconds from ${String(MIN_INTERVAL_S)} to ${String(MAX_INTERVAL_S)}.`,
      );
    }
    options = { once: values.once === true, intervalMs: seconds * 1000, fromBlock: fromBlocks(values['from-block']) };
    statePath = values.state ?? DEFAULT_STATE;
  } catch (error) {
    return usageError(error, WATCH_USAGE);
  }
  try {
    live.preflight({ evm: CHAIN_LIST.some((chain) => depositFactoryOn(live.deployments(), chain) !== undefined) });
  } catch (error) {
    return notStarted(error);
  }
  const lines: string[] = [];
  let latest: WatchState = {};
  const say = (line: string): void => {
    if (options.once) lines.push(line);
    else io.say(line);
  };
  try {
    const client = live.receiveClient();
    const deposits = CHAIN_LIST.flatMap((chain) => live.depositSweeps(chain) ?? []);
    if (deposits.some((sweeps) => sweeps.customerIds.length === 0))
      say('The deployments file lists no issued customer ids, so no deposit address is swept.');
    const problems = await watch(
      {
        readers: Object.fromEntries(CHAIN_LIST.map((chain) => [chain, live.burnReader(chain)])) as WatchDeps['readers'],
        attestOnce: live.attestOnce,
        receive: (attestation) => receiveAttested(client, attestation),
        load: () => (existsSync(statePath) ? parseState(io.read(statePath)) : {}),
        save: (state) => {
          latest = state;
          io.write(statePath, JSON.stringify(state, null, 2) + '\n');
        },
        say,
        deposits,
        sleep: io.sleep,
        now: () => Date.now(),
      },
      options,
    );
    const waiting = Object.entries(latest).flatMap(([chain, saved]) =>
      saved.pending.map((tx) => `${chain} burn ${tx}: still waiting for Circle`),
    );
    const unreported = waiting.filter((line) => !lines.some((seen) => seen.includes(line.split(' ')[2] ?? line)));
    const summary =
      unreported.length === 0 && lines.every((line) => line.includes(START_MARKER))
        ? ['No burns to our receiver are waiting.']
        : unreported;
    return { code: problems === 0 ? 0 : 1, out: [...lines, ...summary].join('\n') };
  } catch (error) {
    return { code: 1, out: error instanceof Error ? error.message : String(error) };
  }
}
