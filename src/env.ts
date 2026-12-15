import { existsSync } from 'node:fs';

/** Loads a .env file when present. Variables already set in the shell win. */
export function loadDotEnv(path = '.env'): boolean {
  if (!existsSync(path)) return false;
  process.loadEnvFile(path);
  return true;
}
