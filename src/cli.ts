import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deploy } from './deploy/deploy.ts';
import { DEMO_USAGE, runDemo, type DemoIo } from './demo/run.ts';
import { GUARD_USAGE, runGuard } from './guard/cli.ts';
import { BURN_USAGE, RELAY_USAGE, W_USAGE, runBurn, runRelay, runW } from './live/commands.ts';
import { realLive, type Live } from './live/live.ts';
import { RECOVER_USAGE, runRecover } from './recovery/cli.ts';
import type { CliResult } from './result.ts';
import { realExec, type Exec } from './stellar-cli.ts';

const root = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));
const DEPLOYMENTS = 'docs/deployments.json';
const DEPLOY_USAGE = 'inflowtrace deploy';

export interface Io {
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  env: Record<string, string | undefined>;
  exec: Exec;
  live: () => Live;
  now: () => Date;
  say: (line: string) => void;
}

function realIo(env: Record<string, string | undefined> = process.env): Io {
  const read = (path: string): string => readFileSync(path, 'utf8');
  return {
    read,
    write: (path, text) => { writeFileSync(path, text); },
    env,
    exec: realExec,
    live: () => realLive(env, read, root(DEPLOYMENTS)),
    now: () => new Date(),
    say: (line) => { console.log(line); },
  };
}

function runDeploy(io: Io): CliResult {
  try {
    const record = deploy(io.exec, io.env, root('contracts'), io.now());
    io.write(root(DEPLOYMENTS), JSON.stringify(record, null, 2) + '\n');
    return { code: 0, out: `receiver ${record.receiver.id}\ntreasury ${record.treasury.id}\nwritten to ${DEPLOYMENTS}` };
  } catch (error) {
    return { code: 1, out: `deploy failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export async function run(args: string[], io: Io = realIo()): Promise<CliResult> {
  const [command, ...rest] = args;
  const demo: DemoIo = { ...io, fixtures: root('test/fixtures/demo') };
  switch (command) {
    case 'guard': return runGuard(rest, io.read);
    case 'recover': return runRecover(rest, io.read);
    case 'w': return runW(rest, io.live());
    case 'burn': return runBurn(rest, io.live());
    case 'relay': return runRelay(rest, io.live());
    case 'demo': return runDemo(rest, demo);
    case 'deploy': return runDeploy(io);
    default: return { code: 2, out: `usage:\n  ${[GUARD_USAGE, RECOVER_USAGE, W_USAGE, BURN_USAGE, RELAY_USAGE, DEMO_USAGE, DEPLOY_USAGE].join('\n  ')}` };
  }
}
