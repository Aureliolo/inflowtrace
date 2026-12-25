import type { CliResult } from './result.ts';

import { readFileSync } from 'node:fs';

export interface Command<Io> {
  summary: string;
  options: string[];
  needsLive: boolean;
  usage: () => Promise<string>;
  run: (args: string[], io: Io) => CliResult | Promise<CliResult>;
}

const HELP_FLAGS = new Set(['--help', '-h']);

export const CLONE_ONLY = new Set(
  (
    'guard recover approve w deposit-address burn relay watch refund receive-refund credit release ' +
    'payout pay scan attack demo deploy-factory deploy'
  ).split(' '),
);

export const netIo = {
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  now: () => new Date(),
  say: (line: string) => {
    console.log(line);
  },
};

function overview(commands: Record<string, { summary: string }>): string {
  const width = Math.max(...Object.keys(commands).map((name) => name.length));
  const lines = Object.entries(commands).map(([name, { summary }]) => `  ${name.padEnd(width)}  ${summary}`);
  return [
    'Usage: inflowtrace <command> [options]',
    '       inflowtrace --version',
    '',
    'Commands:',
    ...lines,
    '',
    'Run "inflowtrace <command> --help" for the usage of one command.',
  ].join('\n');
}

async function commandHelp<Io>(command: Command<Io>): Promise<string> {
  return [
    `Usage: ${await command.usage()}`,
    '',
    command.summary,
    '',
    'Options:',
    ...command.options.map((line) => `  ${line}`),
  ].join('\n');
}

export async function dispatch<Io>(
  [name, ...rest]: string[],
  commands: Record<string, Command<Io>>,
  manifest: string | URL,
  io: (command: Command<Io>) => Promise<Io> | Io,
): Promise<CliResult> {
  if (name === undefined) return { code: 2, out: overview(commands) };
  if (HELP_FLAGS.has(name) || name === 'help') return { code: 0, out: overview(commands) };
  if (name === '--version')
    return { code: 0, out: (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version };
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (command === undefined) return { code: 2, out: `Unknown command: ${name}\n\n${overview(commands)}` };
  if (rest.some((arg) => HELP_FLAGS.has(arg))) return { code: 0, out: await commandHelp(command) };
  return command.run(rest, await io(command));
}
