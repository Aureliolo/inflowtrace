import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Live } from './live/live.ts';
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

/** The Stellar and viem SDKs take seconds to load, so each command imports only what it runs. */
async function realIo(needsLive: boolean, env: Record<string, string | undefined> = process.env): Promise<Io> {
  const read = (path: string): string => readFileSync(path, 'utf8');
  const realLive = needsLive ? (await import('./live/live.ts')).realLive : undefined;
  return {
    read,
    write: (path, text) => { writeFileSync(path, text); },
    env,
    exec: realExec,
    live: () => {
      if (realLive === undefined) throw new Error('This command needs no live access.');
      return realLive(env, read, root(DEPLOYMENTS));
    },
    now: () => new Date(),
    say: (line) => { console.log(line); },
  };
}

async function runDeploy(io: Io): Promise<CliResult> {
  try {
    const { deploy } = await import('./deploy/deploy.ts');
    const record = deploy(io.exec, io.env, root('contracts'), io.now());
    io.write(root(DEPLOYMENTS), JSON.stringify(record, null, 2) + '\n');
    return { code: 0, out: `receiver ${record.receiver.id}\ntreasury ${record.treasury.id}\nwritten to ${DEPLOYMENTS}` };
  } catch (error) {
    return { code: 1, out: `Deploy failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

interface Command {
  summary: string;
  options: string[];
  needsLive: boolean;
  usage: () => Promise<string>;
  run: (args: string[], io: Io) => CliResult | Promise<CliResult>;
}

const COMMANDS: Record<string, Command> = {
  guard: {
    summary: 'Check a planned cross-chain burn and refuse one that would strand the USDC.',
    options: ['check <plan.json>  The plan file. It names its route, inflowtrace or forwarder.', '--json              Print the result as JSON.'],
    needsLive: false,
    usage: async () => (await import('./guard/cli.ts')).GUARD_USAGE,
    run: async (args, io) => (await import('./guard/cli.ts')).runGuard(args, io.read),
  },
  recover: {
    summary: 'Explain deposits that cannot be attributed, with ranked likely owners.',
    options: ['<deposits.json>  The deposits to classify.', '<customers.json> The treasury and the customers, with integers as strings.', '--html <out.html>  Write a self-contained review page instead of text.'],
    needsLive: false,
    usage: async () => (await import('./recovery/cli.ts')).RECOVER_USAGE,
    run: async (args, io) =>
      args.includes('--html') ? (await import('./recovery/html.ts')).runRecoverHtml(args, io.read, io.write) : (await import('./recovery/cli.ts')).runRecover(args, io.read),
  },
  w: {
    summary: 'Print the deposit address (W address) of a customer on the treasury.',
    options: ['<customerId>  A whole number from 0 to 18446744073709551615.'],
    needsLive: false,
    usage: async () => (await import('./live/w.ts')).W_USAGE,
    run: async (args, io) => {
      const { parseDeployments } = await import('./deploy/record.ts');
      return (await import('./live/w.ts')).runW(args, () => parseDeployments(io.read(root(DEPLOYMENTS))));
    },
  },
  burn: {
    summary: 'Run the guard on a burn, then send it from the EVM chain.',
    options: ['--chain <name>     The source chain.', '--amount <usdc>    Whole USDC, for example 12.5.', '--customer <id>    The customer who is paid.', '--dry-run         Run the guard only and send nothing.'],
    needsLive: true,
    usage: async () => (await import('./live/commands.ts')).BURN_USAGE,
    run: async (args, io) => (await import('./live/commands.ts')).runBurn(args, io.live()),
  },
  relay: {
    summary: 'Wait for Circle to attest a burn, then deliver it to the receiver once.',
    options: ['--chain <name>  The chain the burn was sent on.', '<burnTxHash>   The hash that burn printed.'],
    needsLive: true,
    usage: async () => (await import('./live/commands.ts')).RELAY_USAGE,
    run: async (args, io) => (await import('./live/commands.ts')).runRelay(args, io.live()),
  },
  demo: {
    summary: 'Replay the recorded testnet run from fixtures, with no keys.',
    options: ['--live            Burn on Ethereum Sepolia for real. Needs keys and about 15 minutes.', '--record <file>  Save the live arrivals to a file.', '--html <out.html>  Also write the stray review page.'],
    needsLive: true,
    usage: async () => (await import('./demo/run.ts')).DEMO_USAGE,
    run: async (args, io) => (await import('./demo/run.ts')).runDemo(args, { ...io, fixtures: root('test/fixtures/demo') }),
  },
  deploy: {
    summary: 'Build and deploy the treasury and receiver contracts to testnet.',
    options: ['Reads STELLAR_BIN and STELLAR_IDENTITY, and rewrites docs/deployments.json.'],
    needsLive: false,
    usage: () => Promise.resolve(DEPLOY_USAGE),
    run: (_args, io) => runDeploy(io),
  },
};

const commandNames = Object.keys(COMMANDS);

function overview(): string {
  const width = Math.max(...commandNames.map((name) => name.length));
  const lines = Object.entries(COMMANDS).map(([name, { summary }]) => `  ${name.padEnd(width)}  ${summary}`);
  return ['Usage: inflowtrace <command> [options]', '', 'Commands:', ...lines, '', 'Run "inflowtrace <command> --help" for the usage of one command.'].join('\n');
}

async function commandHelp(command: Command): Promise<string> {
  return [`Usage: ${await command.usage()}`, '', command.summary, '', 'Options:', ...command.options.map((line) => `  ${line}`)].join('\n');
}

const HELP_FLAGS = new Set(['--help', '-h']);

export async function run(args: string[], io?: Io): Promise<CliResult> {
  const [name, ...rest] = args;
  if (name === undefined) return { code: 2, out: overview() };
  if (HELP_FLAGS.has(name) || name === 'help') return { code: 0, out: overview() };
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) return { code: 2, out: `Unknown command: ${name}\n\n${overview()}` };
  if (rest.some((arg) => HELP_FLAGS.has(arg))) return { code: 0, out: await commandHelp(command) };
  return command.run(rest, io ?? (await realIo(command.needsLive)));
}
