import { parseArgs, type ParseArgsConfig } from 'node:util';
import type { CliResult } from '../result.ts';

const U64_MAX = 2n ** 64n - 1n;

export function customerOf(text: string | undefined): bigint {
  const id = text !== undefined && /^[0-9]+$/.test(text) ? BigInt(text) : -1n;
  if (id < 0n || id > U64_MAX) throw new Error(`The customer id must be a whole number from 0 to ${String(U64_MAX)}.`);
  return id;
}

/** Node's own parse errors name its internals, so they are replaced with one plain message. */
export function parse<const T extends ParseArgsConfig>(config: T): ReturnType<typeof parseArgs<T>> {
  try {
    return parseArgs(config);
  } catch (error) {
    if (error instanceof TypeError && String((error as { code?: unknown }).code).startsWith('ERR_PARSE_ARGS')) throw new Error('The options are not valid.', { cause: error });
    throw error;
  }
}

export const usageError = (error: unknown, usage: string): CliResult => ({
  code: 2,
  out: `${error instanceof Error ? error.message : String(error)}\nUsage: ${usage}`,
});
