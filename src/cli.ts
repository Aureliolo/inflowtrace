import { readFileSync } from 'node:fs';
import { GUARD_USAGE, runGuard } from './guard/cli.ts';
import { RECOVER_USAGE, runRecover } from './recovery/cli.ts';
import type { CliResult } from './result.ts';

const read = (path: string): string => readFileSync(path, 'utf8');

export function run(args: string[]): CliResult {
  const [command, ...rest] = args;
  if (command === 'guard') return runGuard(rest, read);
  if (command === 'recover') return runRecover(rest, read);
  return { code: 2, out: `usage:\n  ${GUARD_USAGE}\n  ${RECOVER_USAGE}` };
}
