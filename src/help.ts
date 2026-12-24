import type { CliResult } from './result.ts';

export interface Command<Io> {
  summary: string;
  options: string[];
  needsLive: boolean;
  usage: () => Promise<string>;
  run: (args: string[], io: Io) => CliResult | Promise<CliResult>;
}

export const HELP_FLAGS = new Set(['--help', '-h']);

export function overview(commands: Record<string, { summary: string }>): string {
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

export async function commandHelp<Io>(command: Command<Io>): Promise<string> {
  return [
    `Usage: ${await command.usage()}`,
    '',
    command.summary,
    '',
    'Options:',
    ...command.options.map((line) => `  ${line}`),
  ].join('\n');
}
