import { existsSync } from 'node:fs';
import { CHAINS, type ChainName } from '../burn/chains.ts';
import { parse, usageError } from '../live/args.ts';
import { receiveAttested } from '../live/commands.ts';
import type { Live } from '../live/live.ts';
import { notStarted, type CliResult } from '../result.ts';
import { parseState, watch, type WatchOptions } from './watch.ts';

const CHAIN_NAMES = Object.keys(CHAINS).join('|');
export const WATCH_USAGE = `inflowtrace watch [--deployments <file>] [--once] [--interval <seconds>] [--state <file>] [--from-block <${CHAIN_NAMES}>:<block>]...`;
const DEFAULT_STATE = 'watch-state.json';
const DEFAULT_INTERVAL_S = 30;
const MIN_INTERVAL_S = 5;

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
      options: { once: { type: 'boolean' }, interval: { type: 'string' }, state: { type: 'string' }, 'from-block': { type: 'string', multiple: true } },
    });
    const seconds = values.interval === undefined ? DEFAULT_INTERVAL_S : Number(values.interval);
    if (!Number.isInteger(seconds) || seconds < MIN_INTERVAL_S) throw new Error(`--interval must be a whole number of seconds, ${String(MIN_INTERVAL_S)} or more.`);
    options = { once: values.once === true, intervalMs: seconds * 1000, fromBlock: fromBlocks(values['from-block']) };
    statePath = values.state ?? DEFAULT_STATE;
  } catch (error) {
    return usageError(error, WATCH_USAGE);
  }
  try {
    live.preflight({ evm: false });
  } catch (error) {
    return notStarted(error);
  }
  const lines: string[] = [];
  const say = (line: string): void => {
    if (options.once) lines.push(line);
    else io.say(line);
  };
  try {
    const client = live.receiveClient();
    const problems = await watch(
      {
        readers: { 'ethereum-sepolia': live.burnReader('ethereum-sepolia'), 'base-sepolia': live.burnReader('base-sepolia') },
        attestOnce: live.attestOnce,
        receive: (attestation) => receiveAttested(client, attestation),
        load: () => (existsSync(statePath) ? parseState(io.read(statePath)) : {}),
        save: (state) => { io.write(statePath, JSON.stringify(state, null, 2) + '\n'); },
        say,
        sleep: io.sleep,
      },
      options,
    );
    const done = lines.length === 0 ? ['No burns to our receiver are waiting.'] : lines;
    return { code: problems === 0 ? 0 : 1, out: done.join('\n') };
  } catch (error) {
    return { code: 1, out: error instanceof Error ? error.message : String(error) };
  }
}
