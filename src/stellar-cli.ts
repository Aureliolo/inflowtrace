import { spawnSync } from 'node:child_process';

interface ExecResult {
  stdout: string;
  stderr: string;
}
/** Runs a program without a shell and throws with its stderr when it exits non-zero. */
export type Exec = (command: string, args: string[], cwd?: string) => ExecResult;

export const realExec: Exec = (command, args, cwd) => {
  const done = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (done.error) throw done.error;
  if (done.status !== 0) throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed: ${done.stderr.trim()}`);
  return { stdout: done.stdout, stderr: done.stderr };
};

/** A setting that is unset or left empty in .env counts as absent. */
export function setting(env: Record<string, string | undefined>, name: string): string | undefined {
  const value = env[name];
  return value === '' ? undefined : value;
}

/** STELLAR_BIN when set, otherwise "stellar" from PATH. */
export function stellarBin(env: Record<string, string | undefined>): string {
  return setting(env, 'STELLAR_BIN') ?? 'stellar';
}

export const DEFAULT_IDENTITY = 'inflowtrace-testnet';

/** The secret stays in memory: it is read from the stellar CLI's own key store and never printed. */
export function identitySecret(exec: Exec, env: Record<string, string | undefined>): string {
  const identity = setting(env, 'STELLAR_IDENTITY') ?? DEFAULT_IDENTITY;
  return exec(stellarBin(env), ['keys', 'secret', identity]).stdout.trim();
}
