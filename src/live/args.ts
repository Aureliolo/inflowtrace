import { parseArgs, type ParseArgsConfig } from 'node:util';
import type { CliResult } from '../result.ts';

const U64_MAX = 2n ** 64n - 1n;

export function customerOf(text: string | undefined): bigint {
  if (text === undefined) throw new Error('The customer id is missing.');
  const id = /^[0-9]+$/.test(text) ? BigInt(text) : -1n;
  if (id < 0n || id > U64_MAX) throw new Error(`The customer id must be a whole number from 0 to ${String(U64_MAX)}.`);
  return id;
}

/** A value such as -1 would be read as an option, so it is attached to its option and left for the command to word. */
function negativeValuesJoined({ args = [], options = {} }: ParseArgsConfig): string[] {
  const out: string[] = [];
  for (const arg of args) {
    const previous = out.at(-1);
    const name = previous?.startsWith('--') ? options[previous.slice(2)] : undefined;
    if (name?.type === 'string' && /^-[\d.]/.test(arg)) out[out.length - 1] = `${previous ?? ''}=${arg}`;
    else out.push(arg);
  }
  return out;
}

export const unknownOption = (option: string): string => `${option} is not an option of this command.`;

const OPTION = /'(--?[^\s'<]+)/;

function parseMessage(error: TypeError): string {
  const option = OPTION.exec(error.message)?.[1];
  const code = String((error as { code?: unknown }).code);
  if (option !== undefined && code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') return unknownOption(option);
  if (option !== undefined && code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') return `${option} needs a value.`;
  if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') return 'Unexpected argument.';
  return 'The options are not valid.';
}

/** Node's own parse errors name its internals, so they are replaced with one plain message. */
export function parse<const T extends ParseArgsConfig>(config: T): ReturnType<typeof parseArgs<T>> {
  try {
    return parseArgs({ ...config, args: negativeValuesJoined(config) }) as ReturnType<typeof parseArgs<T>>;
  } catch (error) {
    throw error instanceof TypeError ? new Error(parseMessage(error), { cause: error }) : error;
  }
}

export const usageError = (error: unknown, usage: string): CliResult => ({
  code: 2,
  out: `${error instanceof Error ? error.message : String(error)}\nUsage: ${usage}`,
});
